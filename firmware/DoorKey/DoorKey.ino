// ============================================================================
// DoorKey — BLE 귀가 감지 → SmartThings 도어락 열기 (ESP32-S3)
//
// 보드 설정 (Arduino IDE › 도구)
//   보드: ESP32S3 Dev Module
//   Flash Size: 16MB (128Mb)
//   PSRAM: OPI PSRAM
//   Partition Scheme: 16M Flash (3MB APP/9.9MB FATFS)   ← OTA 가능
//   USB CDC On Boot: 보드의 "USB" 포트로 시리얼을 보려면 Enabled, "COM" 포트면 Disabled
//
// 필요 라이브러리 (라이브러리 매니저)
//   NimBLE-Arduino (h2zero) 2.x
//   ArduinoJson (Benoit Blanchon) 7.x
// ============================================================================
#include <WiFi.h>
#include <ESPmDNS.h>
#include <ArduinoOTA.h>
#include <time.h>
#include <esp_heap_caps.h>
#include "config.h"
#include "Ble.h"
#include "Led.h"
#include "Log.h"
#include "Net.h"
#include "Ota.h"
#include "Presence.h"
#include "Store.h"
#include "Trace.h"
#include "Web.h"

static bool apOn = false;
static uint32_t staUpSinceMs = 0;
static uint32_t staDownSinceMs = 0;
static bool urlNotified = false;     // 이번 연결에서 접속 주소 알림을 보냈는가
static uint32_t lastUrlNotifyMs = 0;
static String lastUrl;

// STA 재접속 감시.
// 코어(arduino-esp32 3.1.0)의 자동 재접속은 STA_DISCONNECTED 이벤트가 올 때마다 그 자리에서 다시
// 붙는 사슬이라, 재접속 대상이 아닌 사유(AUTH_FAIL 202, NO_AP_FOUND_W_COMPATIBLE_SECURITY 210 등 —
// 공유기가 부팅 중일 때 흔함)가 한 번이라도 오면 사슬이 끊기고 이후 아무도 다시 시도하지 않는다.
// 그래서 끊긴 동안은 여기서 직접 주기적으로 다시 붙는다.
static const uint32_t KICK_FIRST_MS = 15000;  // 끊긴 뒤 첫 수동 재접속까지 (코어 자동 재접속에 먼저 기회)
static const uint32_t KICK_MAX_MS = 60000;    // 재시도 간격 상한
static const uint8_t KICK_CYCLE_EVERY = 5;    // N번째 재시도마다 무선을 껐다 켠다 (드라이버 상태 초기화)
static uint32_t nextKickMs = 0;
static uint32_t kickGapMs = KICK_FIRST_MS;
static uint16_t kickN = 0;
static volatile uint8_t discReason = 0;  // 마지막 끊김 사유 (이벤트 태스크에서 기록)
static uint8_t loggedReason = 0;

static void onWifiEvent(arduino_event_id_t ev, arduino_event_info_t info) {
  if (ev == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) discReason = info.wifi_sta_disconnected.reason;
}

static void startAp(const char* why) {
  if (apOn) return;
  WiFi.mode(WIFI_AP_STA);  // STA는 계속 재접속 시도
  WiFi.softAP(SETUP_AP_SSID, SETUP_AP_PASS);
  apOn = true;
  Log::printf("설정 AP 시작 (%s): %s / %s → http://%s", why, SETUP_AP_SSID, SETUP_AP_PASS,
              WiFi.softAPIP().toString().c_str());
}

static void wifiBegin() {
  WiFi.persistent(false);
  WiFi.setHostname(HOSTNAME);
  WiFi.setAutoReconnect(true);
  WiFi.onEvent(onWifiEvent, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  // 주의: BLE와 함께 쓰므로 WiFi.setSleep(false) 금지 (모뎀 슬립이 켜져 있어야 공존 가능)
  String ssid = Store::wifiSsid();
  if (ssid.isEmpty()) {
    startAp("Wi-Fi 미설정");
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.begin(ssid.c_str(), Store::wifiPass().c_str());
  uint32_t t0 = millis();
  while (!WiFi.isConnected() && millis() - t0 < 20000) delay(200);
  if (WiFi.isConnected()) {
    Log::printf("Wi-Fi 연결: %s (%d dBm) → http://%s.local / http://%s", ssid.c_str(), WiFi.RSSI(), HOSTNAME,
                WiFi.localIP().toString().c_str());
  } else {
    startAp("접속 실패");
  }
}

// 끊긴 상태에서 STA 접속을 다시 시작한다
static void staKick() {
  String ssid = Store::wifiSsid();
  if (ssid.isEmpty()) return;
  kickN++;
  uint8_t r = discReason;
  bool cycle = kickN % KICK_CYCLE_EVERY == 0 && (!apOn || WiFi.softAPgetStationNum() == 0);
  Log::printf("Wi-Fi 재접속 시도 %u회 (사유 %u %s)%s", kickN, r,
              r ? WiFi.STA.disconnectReasonName((wifi_err_reason_t)r) : "-", cycle ? " — 무선 재시작" : "");
  if (cycle) {
    // 설정 AP에 붙은 폰이 있으면 끊지 않도록 위 조건에서 건너뛴다
    WiFi.mode(WIFI_OFF);
    delay(200);
    WiFi.mode(apOn ? WIFI_AP_STA : WIFI_STA);
    if (apOn) WiFi.softAP(SETUP_AP_SSID, SETUP_AP_PASS);
  } else {
    WiFi.disconnect();  // 진행 중인 시도가 있으면 정리
  }
  WiFi.begin(ssid.c_str(), Store::wifiPass().c_str());
}

static void wifiLoop() {
  uint32_t now = millis();
  if (WiFi.isConnected()) {
    staDownSinceMs = 0;
    if (kickN) Log::printf("Wi-Fi 재접속 성공 (%u회 시도)", kickN);
    kickN = 0;
    kickGapMs = KICK_FIRST_MS;
    nextKickMs = 0;
    loggedReason = 0;
    discReason = 0;
    if (!staUpSinceMs) {
      staUpSinceMs = now;
      Log::printf("Wi-Fi 연결됨: %s", WiFi.localIP().toString().c_str());
    }
    // 연결 3초 뒤(DNS 준비) 웹 UI 주소를 알림으로 보낸다.
    // 끊김이 반복될 때 알림이 쏟아지지 않도록 같은 주소는 10분 안에 다시 보내지 않는다.
    if (!urlNotified && now - staUpSinceMs > 3000) {
      urlNotified = true;
      String url = "http://" + WiFi.localIP().toString();
      if (url != lastUrl || !lastUrlNotifyMs || now - lastUrlNotifyMs > 600000) {
        lastUrl = url;
        lastUrlNotifyMs = now;
        char m[160];
        snprintf(m, sizeof(m), "DoorKey %s 네트워크 연결 — %s (%s, %d dBm)", FW_VERSION, url.c_str(),
                 WiFi.SSID().c_str(), WiFi.RSSI());
        Net::notify(m, url.c_str());
      }
    }
    // 정상 접속이 1분 유지되면 설정 AP를 끈다
    if (apOn && now - staUpSinceMs > 60000) {
      WiFi.softAPdisconnect(true);
      WiFi.mode(WIFI_STA);
      apOn = false;
      Log::printf("설정 AP 종료");
    }
  } else {
    if (staUpSinceMs) Log::printf("Wi-Fi 끊김");
    staUpSinceMs = 0;
    urlNotified = false;
    if (!staDownSinceMs) staDownSinceMs = now;
    uint8_t r = discReason;
    if (r && r != loggedReason) {
      loggedReason = r;
      Log::printf("Wi-Fi 끊김 사유: %u %s", r, WiFi.STA.disconnectReasonName((wifi_err_reason_t)r));
    }
    // 코어 자동 재접속이 멈춰도 계속 다시 붙는다 (15초 → 30초 → 60초 간격, 무기한)
    if (!nextKickMs) nextKickMs = now + kickGapMs;
    if ((int32_t)(now - nextKickMs) >= 0) {
      staKick();
      kickGapMs = min<uint32_t>(kickGapMs * 2, KICK_MAX_MS);
      nextKickMs = millis() + kickGapMs;
    }
    // 2분 넘게 못 붙으면 설정 AP를 띄워 둔다 (공유기 교체 등)
    if (!apOn && now - staDownSinceMs > 120000) startAp("장시간 접속 실패");
  }
}

// 메모리 조각화 감시: 내부 RAM의 가장 큰 빈 블록이 작게 5분 이어지면, 외출 중인 사람이 없을 때 재부팅한다.
// (외출 상태는 저장돼 있어 재부팅해도 되살아난다). FATFS 재포맷도 여기서 한 번 알린다
static void healthLoop() {
  static uint32_t next = 60000, lowN = 0;
  static bool fmtNotified = false;
  if ((int32_t)(millis() - next) < 0) return;
  next = millis() + 60000;
  if (!fmtNotified && Trace::formatted() && WiFi.isConnected()) {
    fmtNotified = true;
    Log::printf("기록 저장소(FATFS)를 새로 포맷함 — 기기에 남아 있던 기록은 사라짐");
    Net::notify("DoorKey 기록 저장소를 새로 만들었습니다 (처음 설치가 아니면 정전 등으로 깨진 것 — 올리지 못한 기록은 사라짐)");
  }
  size_t big = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  if (big >= 10000) {
    lowN = 0;
    return;
  }
  lowN++;
  if (lowN == 1) Log::printf("내부 메모리 부족 — 가장 큰 빈 블록 %u바이트", (unsigned)big);
  if (lowN >= 5 && !Net::isAnyAway()) {
    Log::printf("메모리 부족이 5분째 이어져 재부팅");
    JsonDocument d;
    d["ev"] = "heap_reboot";
    d["big"] = (uint32_t)big;
    d["free"] = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    Trace::add(d);
    delay(1500);  // 기록 태스크가 쓸 시간
    ESP.restart();
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Log::begin();
  // 롤백 확인을 가장 먼저: 새 펌웨어가 FATFS 마운트 등 아래 초기화에서 죽어도 부팅 횟수가 세져 되돌릴 수 있게
  Ota::bootCheck();  // 업데이트 직후 반복 재부팅이면 여기서 이전 버전으로 되돌린다
  Trace::begin();  // 내장 FATFS에 귀가 기록 (Log도 여기로 복사된다)
  Log::printf("DoorKey %s 부팅", FW_VERSION);
  {
    JsonDocument d;
    d["ev"] = "boot";
    d["fw"] = FW_VERSION;
    d["reset"] = (int)esp_reset_reason();
    Trace::add(d);
  }
  Led::set(20, 20, 20, 1000);

  Store::begin();
  wifiBegin();
  configTzTime(TZ_INFO, "pool.ntp.org", "time.google.com", "kr.pool.ntp.org");

  Presence::begin();
  Ble::begin();
  Net::begin();
  Web::begin();

  ArduinoOTA.setHostname(HOSTNAME);
  ArduinoOTA.setPassword(Store::adminPass().c_str());
  ArduinoOTA.onStart([] { Log::printf("OTA 시작"); });
  ArduinoOTA.onError([](ota_error_t e) { Log::printf("OTA 오류 %d", (int)e); });
  ArduinoOTA.begin();
  MDNS.addService("http", "tcp", 80);
}

void loop() {
  Net::loopAlive();
  Web::loop();
  ArduinoOTA.handle();
  Ble::loop();

  Ble::Det d;
  for (int n = 0; n < 32 && Ble::popDet(d); n++) Presence::onDet(d);
  Presence::tick();

  wifiLoop();
  healthLoop();
  Ota::loop();
  Ble::EnrollInfo ei = Ble::enrollInfo();
  Led::loop(ei.st == Ble::EnrollState::Waiting || ei.st == Ble::EnrollState::Connected);
  delay(2);
}
