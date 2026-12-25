#include "Ble.h"
#include <NimBLEDevice.h>
#include <NimBLEHIDDevice.h>
#include "config.h"
#include "Irk.h"
#include "Log.h"
#include "Presence.h"
#include "Store.h"
#include <atomic>
#include <time.h>
#include "mbedtls/md.h"

namespace Ble {

// ---------------------------------------------------------------- IRK 테이블 / 캐시

struct IrkEnt {
  uint8_t slot;
  uint8_t irk[16];
  bool hasB;
  uint8_t bkey[16];
};
static IrkEnt irkTab[MAX_DEVICES];
// 기기별 마지막으로 맞았던 앱 광고 코드 (같은 코드가 1분 동안 반복되므로 HMAC을 매번 다시 하지 않는다)
static uint8_t okTag[MAX_DEVICES][6];
static uint32_t okSlot[MAX_DEVICES];
static int irkN = 0;
static std::atomic<uint32_t> irkGen{1};
static SemaphoreHandle_t irkMtx = nullptr;

// 주소 → 해석 결과 캐시 (BLE 호스트 태스크 전용)
struct CacheEnt {
  uint8_t addr[6];
  int8_t slot;
  uint32_t gen;
};
static const int CACHE_N = 128;
static CacheEnt cache[CACHE_N];
static int cacheNext = 0;

static QueueHandle_t detQ = nullptr;

static std::atomic<uint32_t> stAdv{0}, stRpa{0}, stHit{0}, stDrop{0}, stBadRssi{0};
static std::atomic<uint32_t> appMs{0};
static std::atomic<int8_t> appRssi{0}, appSlot{-1}, appTag{0};
static NimBLEUUID appUuid(APP_BEACON_UUID);

void rebuildIrkTable() {
  xSemaphoreTake(irkMtx, portMAX_DELAY);
  irkN = 0;
  Device* d = Store::devices();
  for (int i = 0; i < MAX_DEVICES; i++) {
    if (!d[i].used || !d[i].enabled) continue;
    irkTab[irkN].slot = i;
    memcpy(irkTab[irkN].irk, d[i].irk, 16);
    irkTab[irkN].hasB = d[i].hasBkey;
    memcpy(irkTab[irkN].bkey, d[i].bkey, 16);
    irkN++;
  }
  irkGen++;  // 캐시 무효화
  memset(okSlot, 0, sizeof(okSlot));  // 키가 바뀌었을 수 있으니 맞았던 코드도 잊는다
  memset(okTag, 0, sizeof(okTag));
  xSemaphoreGive(irkMtx);
}

static int lookup(const uint8_t* a) {
  uint32_t gen = irkGen;
  for (int i = 0; i < CACHE_N; i++) {
    if (cache[i].gen == gen && memcmp(cache[i].addr, a, 6) == 0) {
      stHit++;
      return cache[i].slot;
    }
  }
  int slot = -1;
  if (xSemaphoreTake(irkMtx, pdMS_TO_TICKS(5)) != pdTRUE) return -1;
  for (int j = 0; j < irkN; j++) {
    if (Irk::resolve(a, irkTab[j].irk)) {
      slot = irkTab[j].slot;
      break;
    }
  }
  gen = irkGen;
  xSemaphoreGive(irkMtx);

  CacheEnt& c = cache[cacheNext];
  memcpy(c.addr, a, 6);
  c.slot = (int8_t)slot;
  c.gen = gen;
  cacheNext = (cacheNext + 1) % CACHE_N;
  return slot;
}

// ---------------------------------------------------------------- 앱 광고 시간 코드

static const int BEACON_SLOT_SEC = 60;
// ±10분: 화면이 꺼진 폰은 절전 때문에 코드 갱신이 몇 분 늦을 수 있다. 녹음한 광고는 이 시간이 지나면 못 쓴다
static const int BEACON_SKEW_SLOTS = 10;

void beaconTag(const uint8_t key[16], uint32_t timeSlot, uint8_t out[6]) {
  uint8_t msg[7] = {'D', 'K', '1', (uint8_t)(timeSlot >> 24), (uint8_t)(timeSlot >> 16), (uint8_t)(timeSlot >> 8),
                    (uint8_t)timeSlot};
  uint8_t mac[32];
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), key, 16, msg, sizeof(msg), mac);
  memcpy(out, mac, 6);
}


// 제조사 데이터에서 코드를 꺼내 확인 (BLE 호스트 태스크)
static int8_t checkTag(int slot, const NimBLEAdvertisedDevice* d) {
  bool hasB = false;
  uint8_t key[16];
  if (xSemaphoreTake(irkMtx, pdMS_TO_TICKS(5)) != pdTRUE) return TAG_BAD;
  for (int j = 0; j < irkN; j++) {
    if (irkTab[j].slot == slot) {
      hasB = irkTab[j].hasB;
      memcpy(key, irkTab[j].bkey, 16);
      break;
    }
  }
  xSemaphoreGive(irkMtx);
  if (!hasB) return TAG_NONE;
  if (!d->haveManufacturerData()) return TAG_NONE;
  std::string md = d->getManufacturerData();
  if (md.size() != 8 || (uint8_t)md[0] != 0xFF || (uint8_t)md[1] != 0xFF) return TAG_NONE;
  const uint8_t* tag = (const uint8_t*)md.data() + 2;
  time_t now = time(nullptr);
  if (now < 1700000000) return TAG_NOTIME;
  uint32_t cur = (uint32_t)now / BEACON_SLOT_SEC;
  if (memcmp(okTag[slot], tag, 6) == 0 && (int32_t)(cur - okSlot[slot]) <= BEACON_SKEW_SLOTS &&
      (int32_t)(okSlot[slot] - cur) <= BEACON_SKEW_SLOTS)
    return TAG_OK;
  for (int k = -BEACON_SKEW_SLOTS; k <= BEACON_SKEW_SLOTS; k++) {
    uint8_t want[6];
    beaconTag(key, cur + k, want);
    if (memcmp(want, tag, 6) == 0) {
      memcpy(okTag[slot], tag, 6);
      okSlot[slot] = cur + k;
      return TAG_OK;
    }
  }
  return TAG_BAD;
}

// ---------------------------------------------------------------- 스캔

class ScanCB : public NimBLEScanCallbacks {
  void onResult(const NimBLEAdvertisedDevice* d) override {
    stAdv++;
    const NimBLEAddress& a = d->getAddress();
    const uint8_t* v = a.getVal();
    int slot = -1;
    if (a.getType() == BLE_ADDR_RANDOM && Irk::isRpa(v)) {
      stRpa++;
      slot = lookup(v);
    }
    bool isApp = d->isAdvertisingService(appUuid);
    int8_t tag = slot >= 0 ? checkTag(slot, d) : TAG_NONE;
    // 갤럭시 앱 비컨 진단 (해석 성공 여부 확인용)
    if (isApp) {
      appMs = millis();
      appRssi = d->getRSSI();
      appSlot = (int8_t)slot;
      appTag = tag;
    }
    if (slot < 0) return;
    if (d->getRSSI() >= 0) {  // 127 = 컨트롤러가 세기를 재지 못함. 그대로 두면 '아주 가까움'으로 읽힌다
      stBadRssi++;
      return;
    }

    Det e{};
    e.slot = (uint8_t)slot;
    e.tag = tag;
    e.app = isApp;
    e.rssi = d->getRSSI();
    memcpy(e.addr, v, 6);
    e.ms = millis();
    if (xQueueSend(detQ, &e, 0) != pdTRUE) stDrop++;
  }
};
static ScanCB scanCb;
// 광고 무응답으로 재부팅했는지 (소프트 재부팅에도 남는 RTC 메모리). 연달아 재부팅하지 않게 한 번만
static RTC_NOINIT_ATTR uint32_t bleRebootMagic;
static const uint32_t BLE_REBOOT_MAGIC = 0xB1E5CA77;
static uint32_t lastScanStartMs = 0;

static void startScan() {
  NimBLEScan* s = NimBLEDevice::getScan();
  s->setScanCallbacks(&scanCb, true);  // 중복 광고도 모두 받는다
  s->setActiveScan(false);
  s->setInterval(BLE_SCAN_ITVL_MS);
  s->setWindow(BLE_SCAN_WIN_MS);
  s->setMaxResults(0);  // 결과 저장 안 함
  lastScanStartMs = millis();
  if (!s->start(0, false, true)) Log::printf("BLE 스캔 시작 실패");
}

bool popDet(Det& d) {
  return detQ && xQueueReceive(detQ, &d, 0) == pdTRUE;
}

Stats stats() {
  Stats s;
  s.advTotal = stAdv;
  s.rpaTotal = stRpa;
  s.cacheHit = stHit;
  s.queueDrop = stDrop;
  s.badRssi = stBadRssi;
  s.scanning = NimBLEDevice::getScan()->isScanning();
  s.appBeaconMs = appMs;
  s.appBeaconRssi = appRssi;
  s.appBeaconSlot = appSlot;
  s.appBeaconTag = appTag;
  return s;
}

// ---------------------------------------------------------------- 등록(페어링)

// 표준 키보드 리포트 맵. iOS/Android 블루투스 설정 목록에 뜨게 하려고 HID로 광고한다.
static const uint8_t reportMap[] = {
  0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x85, 0x01,
  0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02,
  0x95, 0x01, 0x75, 0x08, 0x81, 0x01,
  0x95, 0x06, 0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x81, 0x00,
  0xC0
};

static NimBLEServer* server = nullptr;
static NimBLEHIDDevice* hid = nullptr;
static EnrollInfo info;

// 콜백(호스트 태스크) → loop 태스크 전달용
static portMUX_TYPE cbMux = portMUX_INITIALIZER_UNLOCKED;
static std::atomic<bool> cbConnected{false}, cbAuthDone{false}, cbAuthFail{false}, cbDisconnected{false};
static std::atomic<uint16_t> cbConnHandle{BLE_HS_CONN_HANDLE_NONE};
static ble_addr_t cbPeerId;
static uint32_t authMs = 0;
static uint32_t cleanupAt = 0;  // 0 이 아니면 이 시각에 정리

class ServerCB : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer*, NimBLEConnInfo& ci) override {
    cbConnHandle = ci.getConnHandle();
    cbConnected = true;
    NimBLEDevice::startSecurity(ci.getConnHandle());  // 폰에 페어링 요청
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
    cbConnHandle = BLE_HS_CONN_HANDLE_NONE;
    cbDisconnected = true;
  }
  void onAuthenticationComplete(NimBLEConnInfo& ci) override {
    if (!ci.isEncrypted() || !ci.isBonded()) {
      cbAuthFail = true;
      return;
    }
    portENTER_CRITICAL(&cbMux);
    cbPeerId = *ci.getIdAddress().getBase();
    portEXIT_CRITICAL(&cbMux);
    cbAuthDone = true;
  }
};
static ServerCB serverCb;

static void setEnrollMsg(EnrollState st, const char* msg) {
  info.st = st;
  strlcpy(info.msg, msg, sizeof(info.msg));
  Log::utf8Fix(info.msg);
}

static void stopEnrollRadio() {
  NimBLEDevice::getAdvertising()->stop();
  if (cbConnHandle != BLE_HS_CONN_HANDLE_NONE) server->disconnect(cbConnHandle);
  cleanupAt = millis() + 1500;  // 연결 해제 후 본딩 삭제·스캔 재개
}

bool startEnroll(const char* name, String& err) {
  if (info.st == EnrollState::Waiting || info.st == EnrollState::Connected || cleanupAt) {
    err = "이미 등록 진행 중";
    return false;
  }
  int freeSlots = 0;
  for (int i = 0; i < MAX_DEVICES; i++)
    if (!Store::devices()[i].used) freeSlots++;
  if (!freeSlots) {
    err = "기기는 최대 " + String(MAX_DEVICES) + "대";
    return false;
  }

  NimBLEDevice::getScan()->stop();
  NimBLEDevice::deleteAllBonds();

  cbConnected = false;
  cbAuthDone = false;
  cbAuthFail = false;
  cbDisconnected = false;
  info = EnrollInfo();
  strlcpy(info.name, (name && *name) ? name : "기기", sizeof(info.name));
  Log::utf8Fix(info.name);
  info.startedMs = millis();

  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->reset();
  adv->setAppearance(0x03C1);  // HID 키보드
  adv->addServiceUUID(hid->getHidService()->getUUID());
  adv->setName(BLE_ENROLL_NAME);
  if (!adv->start()) {
    setEnrollMsg(EnrollState::Failed, "광고 시작 실패");
    startScan();
    return false;
  }
  setEnrollMsg(EnrollState::Waiting, "폰 블루투스 설정에서 '" BLE_ENROLL_NAME "' 선택 후 페어링");
  Log::printf("등록 모드 시작: %s", info.name);
  return true;
}

void cancelEnroll() {
  if (info.st == EnrollState::Waiting || info.st == EnrollState::Connected) {
    setEnrollMsg(EnrollState::Failed, "취소됨");
    stopEnrollRadio();
    Log::printf("등록 취소");
  }
}

EnrollInfo enrollInfo() { return info; }

static void enrollLoop() {
  uint32_t now = millis();

  if (cleanupAt && (int32_t)(now - cleanupAt) >= 0) {
    cleanupAt = 0;
    // ESP 쪽 본딩은 IRK만 뽑으면 필요 없다
    NimBLEDevice::deleteAllBonds();
    startScan();
    return;
  }

  if (info.st != EnrollState::Waiting && info.st != EnrollState::Connected) return;

  if (cbConnected && info.st == EnrollState::Waiting) {
    cbConnected = false;
    setEnrollMsg(EnrollState::Connected, "연결됨 — 페어링 진행 중 (폰에서 확인 누르기)");
  }
  if (cbDisconnected && info.st == EnrollState::Connected && !cbAuthDone) {
    cbDisconnected = false;
    setEnrollMsg(EnrollState::Waiting, "연결 끊김 — 다시 시도");
    NimBLEDevice::getAdvertising()->start();
  }
  if (cbAuthFail) {
    cbAuthFail = false;
    setEnrollMsg(EnrollState::Failed, "페어링 실패 (암호화/본딩 안 됨). 폰에서 기기 삭제 후 다시 시도");
    Log::printf("등록 실패: 페어링 실패");
    stopEnrollRadio();
    return;
  }

  if (cbAuthDone) {
    if (!authMs) authMs = now;
    ble_addr_t peer;
    portENTER_CRITICAL(&cbMux);
    peer = cbPeerId;
    portEXIT_CRITICAL(&cbMux);

    ble_store_key_sec key = {};
    key.peer_addr = peer;
    ble_store_value_sec val = {};
    int rc = ble_store_read_peer_sec(&key, &val);
    if (rc == 0 && val.irk_present) {
      uint8_t irkBE[16];
      Irk::reverse16(val.irk, irkBE);  // SMP는 리틀엔디언으로 전달
      char idStr[18];
      Irk::addrToStr(peer.val, idStr);
      int slot = Store::addDevice(info.name, irkBE, idStr);
      cbAuthDone = false;
      authMs = 0;
      if (slot < 0) {
        setEnrollMsg(EnrollState::Failed, "저장 실패 (기기 수 초과)");
      } else {
        info.slot = slot;
        Presence::resetSlot(slot);  // 새로 시작 (등록 직후 곧바로 "귀가"로 오판하지 않도록)
        rebuildIrkTable();
        char hex[33];
        Irk::toHex(irkBE, hex);
        char m[160];
        snprintf(m, sizeof(m), "등록 완료 (폰 주소 %s) — 폰 블루투스 목록의 DoorKey는 삭제 가능", idStr);
        setEnrollMsg(EnrollState::Done, m);
        Log::printf("등록 완료: %s (슬롯 %d, 기기 주소 %s, IRK %.8s…)", info.name, slot, idStr, hex);
      }
      stopEnrollRadio();
      return;
    }
    if (now - authMs > 4000) {
      cbAuthDone = false;
      authMs = 0;
      setEnrollMsg(EnrollState::Failed, "등록 실패 — 폰이 신원 키(IRK)를 주지 않음");
      Log::printf("등록 실패: IRK 없음 (rc=%d)", rc);
      stopEnrollRadio();
      return;
    }
  }

  if (now - info.startedMs > BLE_ENROLL_SEC * 1000UL) {
    setEnrollMsg(EnrollState::Failed, "시간 초과");
    Log::printf("등록 시간 초과");
    stopEnrollRadio();
  }
}

// ---------------------------------------------------------------- 공통

void begin() {
  irkMtx = xSemaphoreCreateMutex();
  detQ = xQueueCreate(64, sizeof(Det));
  memset(cache, 0, sizeof(cache));

  NimBLEDevice::init(BLE_ENROLL_NAME);
  NimBLEDevice::setSecurityAuth(true, false, true);  // 본딩, MITM 없음, SC
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);
  // 폰(개시자)에게 LTK + 신원키(IRK) 배포를 요청
  NimBLEDevice::setSecurityInitKey(BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID);
  NimBLEDevice::setSecurityRespKey(BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID);
  NimBLEDevice::deleteAllBonds();

  server = NimBLEDevice::createServer();
  server->setCallbacks(&serverCb, false);
  server->advertiseOnDisconnect(false);

  hid = new NimBLEHIDDevice(server);
  hid->setManufacturer("DoorKey");
  hid->setPnp(0x02, 0xe502, 0xa111, 0x0210);
  hid->setHidInfo(0x00, 0x01);
  hid->setReportMap((uint8_t*)reportMap, sizeof(reportMap));
  hid->getInputReport(1);
  hid->setBatteryLevel(100);
  server->start();

  rebuildIrkTable();
  startScan();
  Log::printf("BLE 시작 (등록 기기 %d대)", irkN);
}

void loop() {
  enrollLoop();

  bool enrolling = info.st == EnrollState::Waiting || info.st == EnrollState::Connected || cleanupAt;
  if (!enrolling && !NimBLEDevice::getScan()->isScanning() && millis() - lastScanStartMs > 3000) {
    Log::printf("BLE 스캔이 멈춰 있어 재시작");
    startScan();
  }

  // 스캔 중으로 나오는데 광고가 하나도 안 들어오는 경우 (컨트롤러·공존 문제). 아파트에서는 주변 광고가 끊이지 않는다
  static uint32_t lastAdv = 0, advChangedMs = 0, kicks = 0;
  uint32_t now = millis(), adv = stAdv;
  if (adv != lastAdv || enrolling) {
    if (adv != lastAdv && now > 600000) bleRebootMagic = 0;  // 10분 넘게 정상이면 다음엔 다시 재부팅 허용
    lastAdv = adv;
    advChangedMs = now;
    kicks = 0;
  } else if (now - advChangedMs > 60000 * (kicks + 1)) {
    bool rebootedBefore = bleRebootMagic == BLE_REBOOT_MAGIC;
    if (kicks < 4 || rebootedBefore) {
      kicks++;
      Log::printf("BLE 광고가 %lu초째 안 들어옴 — 스캔 재시작 (%lu회)", (unsigned long)((now - advChangedMs) / 1000), (unsigned long)kicks);
      NimBLEDevice::getScan()->stop();
      startScan();
    } else {
      Log::printf("BLE 광고가 5분째 안 들어옴 — 재부팅");
      bleRebootMagic = BLE_REBOOT_MAGIC;
      delay(500);
      ESP.restart();
    }
  }
}

}  // namespace Ble
