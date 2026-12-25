#include "Presence.h"
#include <time.h>
#include <Preferences.h>
#include "Irk.h"
#include "Led.h"
#include "Log.h"
#include "Net.h"
#include "Store.h"
#include "Trace.h"

namespace Presence {

static Rt R[MAX_DEVICES];
static uint32_t lastUnlockReqMs = 0;
// 문 열기 지연: 귀가 확정 뒤 unlockDelaySec 동안 기다렸다가 연다 (감지 시각은 확정 순간)
static bool delayOn[MAX_DEVICES];
static uint32_t delayDetMs[MAX_DEVICES];
static uint32_t presNextMs[MAX_DEVICES];  // 다음 SmartThings 위치 조회 시각 (millis)
static const uint32_t ST_WAIT_SEC = 300;      // 귀가 감지 후 SmartThings '집'을 기다리는 최대 시간
static const uint32_t ST_WAIT_POLL_SEC = 10;  // 그동안 위치 조회 주기
static const uint32_t ST_HOME_FRESH_MS = 60000;  // 감지 전 이 시간 안에 받은 '집'은 다시 묻지 않는다 (약한 신호 때 미리 조회)
static const uint32_t PREP_GAP_MS = 45000;       // 귀가 준비를 다시 하기까지. ST_HOME_FRESH_MS보다 짧아야 미리 받은 '집'이 낡지 않는다
static uint32_t prepAtMs[MAX_DEVICES];
// 외출 중인데 신호가 귀가로 이어지지 않고 계속 잡히면(코드가 틀린 앱, 근처에 머묾) 위치 조회가 하루 수천 번이 돼 호출 한도를 넘는다.
// 이번 외출에서 PREP_MAX번(신호가 잡힌 시간으로 약 15분)까지만 자주 묻고, 그 뒤에는 PREP_SLOW_MS마다 묻는다
static uint8_t prepN[MAX_DEVICES];
static const uint8_t PREP_MAX = 20;
static const uint32_t PREP_SLOW_MS = 600000;
static const uint32_t ST_ASK_MS = 3000;  // 첫 신호 때 보낸 위치 조회의 답을 기다려 보는 시간 (나갈 때 신호가 약했던 외출만)
static bool fastTick = false;  // 귀가 확인을 기다리는 중: tick을 자주 돌려 응답이 오자마자 연다

static const char* devName(int slot) { return Store::devices()[slot].name; }
// 시각을 '0 = 없음' 변수에 담을 때. | 1로 하면 1ms 앞선 값이 돼, 같은 ms 안에서 다시 비교할 때 지난 시간이 49일로 계산된다
static uint32_t nz(uint32_t ms) { return ms ? ms : 1; }

// ---------------------------------------------------------------- 외출 상태 저장 (재부팅 대비)
//
// 정전·업데이트·재부팅으로 외출 중인 폰의 상태를 잃으면, 부팅 후 다시 외출로 판정되기까지(5분+)
// 귀가해도 문이 열리지 않는다. 그래서 외출로 바뀔 때 NVS에 남기고, 부팅 때 되살린다.
static const char* PNS = "doorpres";
static const uint32_t BOOT_SEEN_MS = 90000;  // 되살린 외출인데 부팅 직후 이 안에 보이면 이미 집에 있던 것으로 본다

struct Saved {
  uint8_t ver = 1;
  uint8_t irk4[4];       // 같은 폰인지 확인 (IRK 앞 4바이트)
  uint32_t awayEpoch;    // 외출 시작 (epoch, 0 = 모름)
  uint8_t recent[16][6]; // 외출 전 본 주소 (재생 방지)
  uint8_t recentN, recentIdx;
};
static bool restored[MAX_DEVICES];  // 이번 부팅에 저장된 외출을 되살렸는가
static const uint32_t BEACON_STALE_SEC = 3600;  // 외출 전 BLE가 이만큼 안 보였으면 비컨 앱 멈춤 의심

static uint32_t epochNowP() {
  time_t t = time(nullptr);
  return t > 1700000000 ? (uint32_t)t : 0;
}

static void savedKey(int slot, char k[4]) { snprintf(k, 4, "a%d", slot); }

static void saveAway(int slot, const Rt& r) {
  Saved s;
  memcpy(s.irk4, Store::devices()[slot].irk, 4);
  uint32_t ep = epochNowP();
  s.awayEpoch = ep ? ep - (millis() - r.awaySinceMs) / 1000 : 0;
  memcpy(s.recent, r.recent, sizeof(s.recent));
  s.recentN = r.recentN;
  s.recentIdx = r.recentIdx;
  char k[4];
  savedKey(slot, k);
  Preferences p;
  if (!p.begin(PNS, false)) return;
  p.putBytes(k, &s, sizeof(s));
  p.end();
}

static void clearAway(int slot) {
  char k[4];
  savedKey(slot, k);
  Preferences p;
  if (!p.begin(PNS, false)) return;
  if (p.isKey(k)) p.remove(k);
  p.end();
}
static bool hasPres(int slot) { return Store::devices()[slot].presId[0] != 0; }

const char* stName(St s) {
  switch (s) {
    case St::Home: return "home";
    case St::Unseen: return "unseen";
    case St::Away: return "away";
    default: return "unknown";
  }
}

const char* chkName(Chk c) {
  switch (c) {
    case Chk::BleOnly: return "ble";
    case Chk::Waiting: return "waiting";
    case Chk::Partial: return "partial";
    case Chk::Stale: return "stale";
    default: return "";
  }
}

static void setStV(int slot, St s, bool log, const char* fmt, va_list ap) {
  Rt& r = R[slot];
  vsnprintf(r.lastEvent, sizeof(r.lastEvent), fmt, ap);
  Log::utf8Fix(r.lastEvent);
  if (s == St::Home && r.st != St::Home) r.maxGapMs = 0;
  if (s != St::Home && (r.st == St::Home || r.st == St::Unknown)) {
    r.arrFirstMs = 0;
    r.arrFirstRssi = -127;
    r.arrAboveMs = 0;
    r.arrDetN = 0;
    r.ap = Approach::Track();
    r.spikeMs = 0;
    r.oldAddrMs = 0;
  }
  r.pend = false;
  if (s != St::Home) r.stWait = false;
  if (s == St::Away && r.st != St::Away) {
    prepN[slot] = 0;
    r.tagRej = 0;
    r.tagNotified = false;
  }
  if (s == St::Unseen && r.st != St::Unseen) {
    r.staleNotified = false;
    Net::presNewEpisode(slot);    // 이전 외출의 '외출' 횟수를 이어 세지 않도록
    presNextMs[slot] = millis();  // 미감지가 되면 바로 위치 조회
  }
  bool wasAway = r.st == St::Away;
  r.st = s;
  r.stSinceMs = millis();
  if (s == St::Away && !wasAway) saveAway(slot, r);
  else if (s != St::Away && wasAway) {
    clearAway(slot);
    restored[slot] = false;
  }
  if (log) Log::printf("[%s] %s", devName(slot), r.lastEvent);
}

static void setSt(int slot, St s, const char* fmt, ...) __attribute__((format(printf, 3, 4)));
static void setSt(int slot, St s, const char* fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  setStV(slot, s, true, fmt, ap);
  va_end(ap);
}

// 재실·미감지 사이 BLE 변화. 위치 기기 ID가 있는 폰은 외출을 SmartThings로 판단하므로
// 집 안에서 신호가 끊겼다 잡히는 것은 로그에 남기지 않는다 (현황 카드에만 표시)
static void setStBle(int slot, St s, const char* fmt, ...) __attribute__((format(printf, 3, 4)));
static void setStBle(int slot, St s, const char* fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  setStV(slot, s, !hasPres(slot), fmt, ap);
  va_end(ap);
}

// ---------------------------------------------------------------- 초 단위 RSSI 버퍼

static void secAdvance(Rt& r, uint32_t s) {
  if (r.secHead == 0) {
    memset(r.sec, 0x81, sizeof(r.sec));  // -127
    r.secHead = s;
    return;
  }
  if (s < r.secHead && r.secHead - s > 600) {
    // millis()가 49.7일마다 0으로 돌아간다. 그대로 두면 이후 버퍼가 멈춰 사라지기 직전 RSSI가 늘 -127이 되고
    // (위치 기기 없는 폰은 외출 확정이 안 돼 문이 안 열림) 재부팅 전까지 이어진다
    memset(r.sec, 0x81, sizeof(r.sec));
    r.secHead = s;
    return;
  }
  if (s <= r.secHead) return;
  uint32_t n = s - r.secHead;
  if (n > 300) n = 300;
  for (uint32_t k = 1; k <= n; k++) r.sec[(r.secHead + k) % 300] = -127;
  r.secHead = s;
}

static bool secValid(const Rt& r, uint32_t s) {
  return r.secHead && s <= r.secHead && s + 300 > r.secHead;
}

static int8_t peak(const Rt& r, uint32_t endSec, uint16_t window) {
  int8_t best = -127;
  uint32_t from = endSec + 1 > window ? endSec + 1 - window : 0;
  for (uint32_t s = from; s <= endSec; s++) {
    if (secValid(r, s) && r.sec[s % 300] > best) best = r.sec[s % 300];
  }
  return best;
}

void spark(int slot, int8_t out[60]) {
  const Rt& r = R[slot];
  uint32_t nowSec = millis() / 1000;
  for (int i = 0; i < 60; i++) {
    uint32_t s = nowSec - 59 + i;
    out[i] = secValid(r, s) ? r.sec[s % 300] : -127;
  }
}

// ---------------------------------------------------------------- 주소 이력

static bool inRecent(const Rt& r, const uint8_t a[6]) {
  for (int i = 0; i < r.recentN; i++)
    if (memcmp(r.recent[i], a, 6) == 0) return true;
  return false;
}

static void rememberAddr(Rt& r, const uint8_t a[6]) {
  if (inRecent(r, a)) return;
  memcpy(r.recent[r.recentIdx], a, 6);
  r.recentIdx = (r.recentIdx + 1) % 16;
  if (r.recentN < 16) r.recentN++;
}

// ---------------------------------------------------------------- SmartThings 폰 위치

// SmartThings '외출'이 이번 외출(BLE 마지막 감지 이후)에 해당하는가
static bool awayMatches(const Rt& r, const Net::Pres& p, uint32_t now) {
  if (!p.awaySeenMs || (int32_t)(p.awaySeenMs - r.awaySinceMs) < 0) return false;
  // 귀가 후 SmartThings 반영이 늦어 남아 있던 예전 '외출'은 제외
  if (r.awayExact && p.awaySince) {
    time_t t = time(nullptr);
    if (t > 1700000000) {
      uint32_t awayStart = (uint32_t)t - (now - r.awaySinceMs) / 1000;
      if (p.awaySince + PRES_EARLY_SEC < awayStart) return false;
    }
  }
  return true;
}

// 위치 조회 주기 (초). SmartThings API 호출 한도를 아끼려고 판단에 필요한 때만 자주 부른다. 외출 중 신호가 잡히면 prepArrival이 따로 당긴다.
// 귀가 후 '집' 대기와 귀가 근거를 기다리는 동안(PREP_MAX까지) 10초, 미감지 처음 PRES_FAST_FOR_SEC 동안 PRES_POLL_FAST_SEC, 그 뒤 PRES_POLL_UNSEEN_SEC,
// 집·외출 확정 상태는 화면 표시용이라 PRES_POLL_SLOW_SEC
static uint32_t presItvSec(const Rt& r, uint32_t now) {
  if (r.stWait || (r.pend && prepN[&r - R] < PREP_MAX)) return ST_WAIT_POLL_SEC;
  if (r.st == St::Unseen) return now - r.stSinceMs < PRES_FAST_FOR_SEC * 1000UL ? PRES_POLL_FAST_SEC : PRES_POLL_UNSEEN_SEC;
  return PRES_POLL_SLOW_SEC;
}

// 미감지가 된 뒤(또는 마지막 조회 성공 뒤) 조회 주기 + PRES_STALE_SEC 넘게 조회 성공이 없는가
static bool presStale(const Rt& r, const Net::Pres& p, uint32_t now) {
  uint32_t ref = r.stSinceMs;
  if (p.okMs && (int32_t)(p.okMs - ref) > 0) ref = p.okMs;
  return now - ref > (PRES_STALE_SEC + presItvSec(r, now)) * 1000UL;
}

Chk check(int slot) {
  if (slot < 0 || slot >= MAX_DEVICES) return Chk::None;
  const Rt& r = R[slot];
  if (r.st != St::Unseen) return Chk::None;
  if (!hasPres(slot)) return Chk::BleOnly;
  Net::Pres p = Net::pres(slot);
  uint32_t now = millis();
  if (presStale(r, p, now)) return Chk::Stale;
  if (p.val == 0 && awayMatches(r, p, now)) return Chk::Partial;
  return Chk::Waiting;
}

void presPollNow() {
  for (int i = 0; i < MAX_DEVICES; i++) presNextMs[i] = millis();
}

// presItvSec 주기로 조회 (조회는 net 태스크가 한다). 402·429로 멈춘 동안은 건너뛴다
static void presPoll(int slot, const Rt& r, uint32_t now) {
  const Device& dv = Store::devices()[slot];
  if (r.st == St::Unseen && dv.presId[0]) {
    // 첫 '외출'을 받았으면 두 번째 확인을 당긴다. 조회 결과 하나에 한 번만 (실패해도 몰아서 부르지 않게)
    static uint32_t pulledFor[MAX_DEVICES];
    Net::Pres p = Net::pres(slot);
    if (p.val == 0 && p.awayRun > 0 && p.awayRun < PRES_CONFIRM_N && p.okMs != pulledFor[slot] && awayMatches(r, p, now)) {
      pulledFor[slot] = p.okMs;
      uint32_t at = p.okMs + PRES_CONFIRM_SEC * 1000UL;
      if ((int32_t)(presNextMs[slot] - at) > 0) presNextMs[slot] = at;
    }
  }
  if (!dv.presId[0] || (int32_t)(now - presNextMs[slot]) < 0) return;
  if (Net::stBlockedSec()) return;
  if (Net::requestPresence(slot, dv.name, dv.presId)) presNextMs[slot] = now + presItvSec(r, now) * 1000UL;
}

// ---------------------------------------------------------------- 귀가 기록 (Trace)
//
// 귀가(또는 미감지 뒤 다시 감지) 판정 순간부터 ARR_TAIL_SEC 뒤에 한 건으로 기록한다.
// 그 사이 초당 최대 RSSI를 계속 모아, 신호 변화와 문이 열린 순간을 나중에 비교할 수 있게 한다.

static const uint16_t ARR_HEAD_SEC = 60;  // 판정 전 곡선
static const uint16_t ARR_TAIL_SEC = 90;  // 판정 후 곡선

struct Ep {
  bool on = false;
  bool fromAway = false;
  bool opened = false;
  bool ask = false;         // 평가 알림을 보낼지
  char id[20] = "";
  char outcome[12] = "";
  char why[64] = "";        // 열지 않은 이유 (알림용)
  uint32_t confirmMs = 0, firstMs = 0, aboveMs = 0, awaySec = 0;
  int8_t firstRssi = -127, confirmRssi = -127;
  uint16_t detN = 0;
  // 판정 순간의 SmartThings 위치 (위치 기기 ID가 있는 폰만). 귀가 때 '외출'이 얼마나 늦게 '집'으로 바뀌는지,
  // 집 안에서 '외출'로 잘못 나오는지 보려는 것 (재생 공격 대책·오열림 원인 판단용)
  bool stHas = false;
  int8_t stVal = -1;
  uint32_t stSince = 0;
  int32_t stOkAgo = -1;     // 마지막 조회 성공이 판정 몇 초 전인가 (-1 = 없음)
  Approach::Out ap;         // 귀가로 본 근거 (외출에서 돌아온 것만)
};
static Ep E[MAX_DEVICES];
static Approach::Out apOut[MAX_DEVICES];  // 마지막 귀가 판정 (epStart가 기록에 옮긴다)

static void curveJson(const Rt& r, uint32_t fromSec, uint32_t toSec, JsonArray a) {
  for (uint32_t s = fromSec; s <= toSec; s++) a.add(secValid(r, s) ? (int)r.sec[s % 300] : -127);
}

static uint32_t validFrom(const Rt& r, uint32_t wantSec) {
  uint32_t lo = r.secHead >= 299 ? r.secHead - 299 : 0;
  return wantSec < lo ? lo : wantSec;
}

static void traceSeen(int slot, int8_t rssi) {
  JsonDocument d;
  d["ev"] = "seen";
  d["who"] = devName(slot);
  d["slot"] = slot;
  d["rssi"] = rssi;
  Trace::add(d);
}

static void traceUnseen(int slot, const Rt& r, const Params& P) {
  JsonDocument d;
  d["ev"] = "unseen";
  d["who"] = devName(slot);
  d["slot"] = slot;
  d["exitPeak"] = r.lastExitPeak;
  d["lastRssi"] = r.lastRssi;
  d["ema"] = (int)r.ema;
  d["itv"] = (uint32_t)r.itvEma;
  d["maxGap"] = r.maxGapMs;
  d["adv"] = r.advCount;
  d["absentSec"] = P.absentSec;
  d["hasPres"] = hasPres(slot);
  uint32_t last = r.lastSeenMs / 1000;
  uint32_t from = validFrom(r, last >= 119 ? last - 119 : 0);
  d["c0"] = (int32_t)(from * 1000) - (int32_t)r.lastSeenMs;  // 곡선 첫 칸의 시작 (마지막 감지 기준 ms)
  curveJson(r, from, last, d["curve"].to<JsonArray>());
  Trace::add(d);
}

static void traceAway(int slot, const Rt& r, const char* how) {
  JsonDocument d;
  d["ev"] = "away";
  d["who"] = devName(slot);
  d["slot"] = slot;
  d["how"] = how;  // st / ble / st_fallback / boot / manual
  d["exact"] = r.awayExact;
  d["exitPeak"] = r.lastExitPeak;
  d["afterSec"] = (millis() - r.awaySinceMs) / 1000;  // 마지막 감지부터 외출 확정까지
  if (hasPres(slot)) {
    Net::Pres p = Net::pres(slot);
    d["stVal"] = p.val;
    d["stSince"] = p.awaySince;
  }
  Trace::add(d);
}

static void epFinish(int slot, uint32_t now);

// 판정 순간: 기록을 시작한다 (ARR_TAIL_SEC 뒤에 epFinish가 한 줄로 쓴다)
static void epStart(int slot, Rt& r, const Ble::Det& d, bool fromAway, const char* outcome, bool opened,
                    bool ask, uint32_t awaySec, const char* why = "") {
  if (E[slot].on) epFinish(slot, d.ms);  // 앞의 것이 아직이면 먼저 마감
  Ep& e = E[slot];
  e = Ep();
  e.on = true;
  e.fromAway = fromAway;
  e.opened = opened;
  e.ask = ask && Store::params().labelAsk;
  time_t t = time(nullptr);
  if (t > 1700000000) snprintf(e.id, sizeof(e.id), "%lu-%d", (unsigned long)t, slot);
  else snprintf(e.id, sizeof(e.id), "m%lu-%d", (unsigned long)(d.ms / 1000), slot);
  strlcpy(e.outcome, outcome, sizeof(e.outcome));
  strlcpy(e.why, why, sizeof(e.why));
  Log::utf8Fix(e.why);
  e.confirmMs = d.ms;
  e.confirmRssi = d.rssi;
  e.firstMs = r.arrFirstMs ? r.arrFirstMs : d.ms;
  e.firstRssi = r.arrFirstMs ? r.arrFirstRssi : d.rssi;
  e.aboveMs = r.arrAboveMs;
  e.detN = r.arrDetN;
  e.awaySec = awaySec;
  if (fromAway) {
    e.ap = apOut[slot];
    apOut[slot] = Approach::Out();
  }
  if (hasPres(slot)) {
    Net::Pres p = Net::pres(slot);
    e.stHas = true;
    e.stVal = p.val;
    e.stSince = p.since;
    e.stOkAgo = p.okMs ? max<int32_t>(0, (int32_t)(d.ms - p.okMs) / 1000) : -1;  // 신호 뒤에 받은 값이면 0
  }
}

static void epFinish(int slot, uint32_t now) {
  Ep& e = E[slot];
  if (!e.on) return;
  e.on = false;
  const Rt& r = R[slot];
  const Params& P = Store::params();

  JsonDocument d;
  d["ev"] = "arrive";
  d["id"] = e.id;
  d["who"] = devName(slot);
  d["slot"] = slot;
  d["from"] = e.fromAway ? "away" : "unseen";
  d["outcome"] = e.outcome;
  d["opened"] = e.opened;
  d["awaySec"] = e.awaySec;
  // 시각은 모두 판정 순간 기준 ms (음수 = 판정 전)
  d["firstDt"] = (int32_t)(e.firstMs - e.confirmMs);
  d["firstRssi"] = e.firstRssi;
  if (e.aboveMs) d["aboveDt"] = (int32_t)(e.aboveMs - e.confirmMs);
  d["detN"] = e.detN;
  d["rssi"] = e.confirmRssi;
  if (e.stHas) {
    JsonObject st = d["st"].to<JsonObject>();
    st["val"] = e.stVal;  // -1 모름, 0 외출, 1 집
    st["since"] = e.stSince;
    st["okAgo"] = e.stOkAgo;
  }
  if (e.ap.by != Approach::By::None) {
    // 귀가로 본 근거와 그때까지 받은 신호 (판정 기준을 다시 맞출 때 쓴다)
    JsonObject a = d["ap"].to<JsonObject>();
    a["by"] = Approach::byName(e.ap.by);
    a["n"] = e.ap.n;
    a["lv"] = e.ap.level;
    a["sl"] = (int)(e.ap.slope * 10) / 10.0f;
    a["hold"] = e.ap.hold;  // 기준을 처음 넘은 신호부터 귀가로 확정할 때까지 (ms)
    if (e.ap.suspect) a["suspect"] = true;
    if (r.ap.visits > 1) a["visits"] = r.ap.visits;  // 이번 외출에서 귀가 전에도 신호가 스친 적이 있음
    JsonArray k = a["pk"].to<JsonArray>();
    for (int i = 0; i < r.ap.n; i++) {
      const Approach::Pk& x = r.ap.at(i);
      if ((int32_t)(e.confirmMs - x.ms) > 60000) continue;
      JsonArray v = k.add<JsonArray>();
      v.add((int32_t)(x.ms - e.confirmMs));
      v.add(x.rssi);
    }
  }
  JsonObject p = d["params"].to<JsonObject>();
  p["arrive"] = P.arriveRssi;
  p["confirm"] = P.confirmCount;
  p["absent"] = P.absentSec;
  p["minAway"] = P.minAwaySec;
  p["exit"] = P.exitRssi;
  p["delay"] = P.unlockDelaySec;

  int32_t respDt = -1, lockDt = -1;
  if (e.opened) {
    Net::Status ns = Net::status();
    if (ns.cmdAtMs && (int32_t)(ns.cmdAtMs - e.confirmMs) >= 0 && !strcmp(ns.cmdWho, devName(slot))) {
      JsonObject u = d["unlock"].to<JsonObject>();
      u["code"] = ns.cmdCode;
      u["http"] = ns.cmdHttpMs;
      u["respDt"] = ns.cmdTotalMs;  // 판정(감지) → 응답
      u["lockChange"] = ns.lockChangeMs;
      u["lockVal"] = ns.lockVal;
      u["lockAt"] = ns.lockAtMs;  // 요청 시작 → 도어락 실제 열림 (SmartThings 기록, -1 = 모름)
      respDt = (int32_t)ns.cmdTotalMs;
      // 판정(감지) → 도어락 실제 열림 = (감지 → 요청 시작) + (요청 시작 → 열림)
      if (ns.lockAtMs >= 0) lockDt = (int32_t)(ns.cmdTotalMs - ns.cmdHttpMs) + ns.lockAtMs;
    }
  }

  // 초당 최대 RSSI 곡선: 판정 ARR_HEAD_SEC 전 ~ 지금
  uint32_t cSec = e.confirmMs / 1000;
  uint32_t endSec = now / 1000;
  uint32_t from = validFrom(r, cSec >= ARR_HEAD_SEC ? cSec - ARR_HEAD_SEC : 0);
  d["c0"] = (int32_t)(from * 1000) - (int32_t)e.confirmMs;
  curveJson(r, from, endSec, d["curve"].to<JsonArray>());

  // 신호가 가장 셌던 순간 (판정 10초 전부터). 같은 최대값이 여럿이면 처음 것.
  // ESP가 방 안에 있으면 현관 도착이 아니라 집 안에서 ESP 옆을 지난 때일 수 있어, 열림이 일렀는지 따지는 데 쓰지 않는다
  int8_t best = -127;
  uint32_t bestSec = 0;
  for (uint32_t s = validFrom(r, cSec >= 10 ? cSec - 10 : 0); s <= endSec; s++) {
    if (secValid(r, s) && r.sec[s % 300] > best) {
      best = r.sec[s % 300];
      bestSec = s;
    }
  }
  if (best > -127) {
    d["peak"] = best;
    d["peakDt"] = (int32_t)(bestSec * 1000 + 500) - (int32_t)e.confirmMs;
    // 최대값 3dB 안쪽인 구간
    uint32_t a = bestSec, b = bestSec;
    while (a > 0 && secValid(r, a - 1) && r.sec[(a - 1) % 300] >= best - 3) a--;
    while (b < endSec && secValid(r, b + 1) && r.sec[(b + 1) % 300] >= best - 3) b++;
    JsonArray nd = d["nearDt"].to<JsonArray>();
    nd.add((int32_t)(a * 1000) - (int32_t)e.confirmMs);
    nd.add((int32_t)(b * 1000 + 999) - (int32_t)e.confirmMs);
  }
  if (lockDt >= 0) {
    d["lockDt"] = lockDt;
  }
  Trace::add(d, e.opened && (!d["unlock"].is<JsonObject>() || d["unlock"]["code"].as<int>() < 200 ||
                             d["unlock"]["code"].as<int>() >= 300));

  if (!e.ask) return;
  char m[200];
  if (e.opened && respDt >= 0) {
    snprintf(m, sizeof(m), "%s 귀가 — 감지 후 %.1f초에 열림. 어땠나요?", devName(slot), respDt / 1000.0f);
  } else if (e.opened) {
    snprintf(m, sizeof(m), "%s 귀가 — 문 열기 요청 결과를 못 받음. 어땠나요?", devName(slot));
  } else {
    snprintf(m, sizeof(m), "%s 귀가 — 열지 않음 (%s). 맞나요?", devName(slot), e.why);
  }
  Net::notifyLabel(m, e.id, e.opened);
}

// ---------------------------------------------------------------- 판정

static bool inActiveHours(const Params& P) {
  if (P.activeFrom == 0 && P.activeTo == 24) return true;
  time_t t = time(nullptr);
  if (t < 1700000000) return true;  // 시간 미동기 → 허용
  struct tm tmv;
  localtime_r(&t, &tmv);
  int h = tmv.tm_hour;
  if (P.activeFrom < P.activeTo) return h >= P.activeFrom && h < P.activeTo;
  return h >= P.activeFrom || h < P.activeTo;  // 자정을 넘기는 구간
}

static uint32_t awaySecAt(const Rt& r, uint32_t ms) {
  // 큐에 먼저 들어온 감지가 수동 전환보다 늦게 처리될 수 있으므로 조금 앞선 것은 0으로 (긴 여행이 음수로 보이지 않게 부호 없이 센다)
  uint32_t d = ms - r.awaySinceMs;
  return d > 0xFFFFFFFF - 60000 ? 0 : d / 1000;
}

static uint32_t lastArriveMs = 0;  // 방금(Approach::WIN_MS 안) 귀가한 폰이 있으면 그 시각 (0 = 없음, tick에서 지운다)

// 귀가 확정 뒤 마지막 단계: 쿨다운이면 열지 않고, 아니면 (지연 후) 연다
static void openOrCooldown(int slot, Rt& r, const Ble::Det& d, const Params& P, uint32_t awaySec, const char* via) {
  lastArriveMs = nz(millis());
  if (lastUnlockReqMs && millis() - lastUnlockReqMs < P.cooldownSec * 1000UL) {
    epStart(slot, r, d, true, "cooldown", false, false, awaySec);  // 같이 들어온 사람: 따로 묻지 않음
    setSt(slot, St::Home, "귀가 — 방금 열려서 다시 열지 않음");
    return;
  }
  lastUnlockReqMs = nz(millis());
  if (P.unlockDelaySec) {
    delayOn[slot] = true;
    delayDetMs[slot] = d.ms;
  } else {
    Net::requestUnlock(devName(slot), d.ms, false);
  }
  Led::set(0, 60, 0, 3000);
  epStart(slot, r, d, true, "open", true, true, awaySec);
  if (P.unlockDelaySec)
    setSt(slot, St::Home, "귀가 %d dBm, 외출 %lu분%s → %u초 뒤 문 열기", d.rssi, (unsigned long)(awaySec / 60), via,
          (unsigned)P.unlockDelaySec);
  else
    setSt(slot, St::Home, "귀가 %d dBm, 외출 %lu분%s → 문 열기", d.rssi, (unsigned long)(awaySec / 60), via);
}

// SmartThings 위치가 '집'이고, 그 값을 귀가 감지 직전이나 그 뒤에 받았는가
static bool stHomeFresh(int slot, uint32_t sinceMs) {
  Net::Pres p = Net::pres(slot);
  return p.val == 1 && p.okMs && (int32_t)(p.okMs - sinceMs) >= -(int32_t)ST_HOME_FRESH_MS;
}

// 외출 중인 폰의 신호가 (귀가 기준보다 약하더라도) 잡히면 문 열기를 준비한다: SmartThings 연결을 열어 두고,
// '집' 확인이 필요한 폰은 미리 조회한다. 여기서 문을 열지는 않는다 — 귀가 판정은 handleArrival이 그대로 한다
static void prepArrival(int slot, const Params& P) {
  uint32_t now = millis();
  if (!P.autoEnabled || (prepAtMs[slot] && now - prepAtMs[slot] < PREP_GAP_MS)) return;
  prepAtMs[slot] = nz(now);
  Net::prepareArrival();
  if (!hasPres(slot)) return;
  if (prepN[slot] < PREP_MAX) prepN[slot]++;
  else if (now - Net::pres(slot).tryMs < PREP_SLOW_MS) return;
  presNextMs[slot] = now;  // 위치는 귀가 근거로도 쓰므로 모든 폰을 조회한다
  fastTick = true;
}

// 귀가 근거를 모은다 (Approach.h). 같이 외출한 폰은 지금 외출 중이거나 방금 귀가한 폰만 센다.
// 문을 연 뒤 다시 열지 않는 동안(cooldown)에는 한 번만 잡혀도 귀가로 본다. 그래야 그 뒤에 다시 열리지 않는다
static Approach::Out judgeArrival(int slot, const Rt& r, uint32_t now, const Params& P) {
  Approach::Ctx c = {P.arriveRssi, P.confirmCount, false, false, false};
  c.pal = lastArriveMs || (lastUnlockReqMs && now - lastUnlockReqMs < P.cooldownSec * 1000UL);
  const Device* D = Store::devices();
  for (int i = 0; i < MAX_DEVICES && !c.pal; i++) {
    if (i == slot || !D[i].used || !D[i].enabled) continue;
    if (R[i].stWait) c.pal = now - R[i].stWaitMs <= Approach::WIN_MS;  // 귀가로 보고 '집'을 기다리는 폰
    else if (R[i].st == St::Away)  // 근처에 머물던 폰은 같이 오는 것으로 보지 않는다
      c.pal = !Approach::lingering(R[i].ap, now) && Approach::recent(R[i].ap, now, P.arriveRssi);
  }
  if (hasPres(slot) && r.ap.n) {
    Net::Pres p = Net::pres(slot);
    bool fresh = p.okMs && (int32_t)(now - p.okMs) <= (int32_t)ST_HOME_FRESH_MS;
    // 나갈 때 현관 쪽을 지났는가. awayExact가 아니면(재부팅으로 되살림·수동 전환) 모르는 것이라 어느 쪽으로도 쓰지 않는다
    if (r.awayExact && r.lastExitPeak >= P.arriveRssi + Approach::EXIT_DB) {
      uint32_t ep = epochNowP();
      c.stHome = fresh && p.val == 1 && ep && p.since > ep - (now - r.awaySinceMs) / 1000;
    } else if (r.awayExact) {
      // 비컨 키 없는 폰은 어차피 '집'이 돼야 열리므로 머무는지만 본다
      bool waitsHome = P.requireStHome && !D[slot].hasBkey;
      // 방금 물어본 답이 아직이면 잠깐은 마지막으로 받은 값으로 본다 (답이 '집'이면 pendTick이 바로 연다)
      bool asking = now - r.ap.firstMs < ST_ASK_MS;
      c.suspect = Approach::lingering(r.ap, now) || (p.val == 0 && (fresh || asking) && !waitsHome);
    }
  }
  return Approach::judge(r.ap, now, c);
}

static void arrived(int slot, Rt& r, Ble::Det d, const Params& P, const Approach::Out& o);

static void handleArrival(int slot, Rt& r, const Ble::Det& d, const Params& P) {
  if (Store::devices()[slot].hasBkey && d.tag != Ble::TAG_OK) {
    // 비컨 키가 있는 폰은 시간 코드가 맞는 앱 광고만 귀가로 센다
    if (d.rssi < P.arriveRssi) return;
    // 폰의 다른 광고(코드 없음)는 그냥 무시. 앱 광고인데 코드가 안 맞거나, 코드가 틀린 것만 센다
    if (!(d.app || d.tag == Ble::TAG_BAD)) return;
    if (r.tagRej < 65535) r.tagRej++;
    if (r.tagRej >= 3 && !r.tagNotified) {
      r.tagNotified = true;
      const char* why = d.tag == Ble::TAG_NOTIME ? "ESP 시각 미동기" : d.tag == Ble::TAG_BAD ? "코드 틀림" : "코드 없음";
      Log::printf("[%s] 귀가 신호 %d dBm 무시 — 앱 광고 시간 코드 %s (앱 비컨 키·폰 시계 확인, 또는 녹음 광고 재생)",
                  devName(slot), d.rssi, why);
      JsonDocument tr;
      tr["ev"] = "tag_reject";
      tr["who"] = devName(slot);
      tr["slot"] = slot;
      tr["rssi"] = d.rssi;
      tr["tag"] = d.tag;
      Trace::add(tr, true);
      char m[200];
      snprintf(m, sizeof(m), "%s 귀가 신호를 받았지만 열지 않음 — 앱 시간 코드 %s. 본인이면 비컨 앱의 키와 폰 시계를 확인하세요.",
               devName(slot), why);
      Net::notify(m);
    }
    return;
  }
  Approach::add(r.ap, d.ms, d.rssi);
  if (d.rssi >= P.arriveRssi && inRecent(r, d.addr)) r.oldAddrMs = nz(d.ms);
  Approach::Out o = judgeArrival(slot, r, d.ms, P);
  if (o.by != Approach::By::None) {
    arrived(slot, r, d, P, o);
  } else if (d.rssi >= P.arriveRssi && !r.pend) {
    r.pend = true;  // 근거가 하나 더 모이기를 기다린다 (pendTick)
    r.pendDet = d;
    fastTick = true;
    uint32_t at = millis() + ST_WAIT_POLL_SEC * 1000;
    if (prepN[slot] < PREP_MAX && (int32_t)(presNextMs[slot] - at) > 0) presNextMs[slot] = at;
  }
}

// 현관으로 나간 흔적이 없는데 신호가 오래 들락거리는 폰: 집 안의 폰을 외출로 잘못 본 것. 재실로 되돌려 나중에라도 열리지 않게 한다
static void stayTick(int slot, Rt& r, const Params& P, uint32_t now) {
  if (!Approach::staying(r.ap, now) || !judgeArrival(slot, r, now, P).suspect) return;
  Ble::Det d{};
  d.slot = slot;
  d.ms = now;
  d.rssi = r.lastRssi;
  epStart(slot, r, d, true, "stay", false, false, awaySecAt(r, now));
  rememberAddr(r, r.lastAddr);
  setSt(slot, St::Home, "신호가 %lu분째 들락거림 — 외출이 아니라 집에 있던 것으로 보고 열지 않음",
        (unsigned long)((now - r.ap.firstMs) / 60000));
}

// 기준을 넘은 신호가 있는데 근거가 모자란 폰: SmartThings 응답이나 다른 폰 신호가 오면 바로 귀가로 확정하고,
// Approach::WIN_MS 동안 아무것도 안 오면 튄 값으로 보고 외출 그대로 둔다
static void pendTick(int slot, Rt& r, const Params& P, uint32_t now) {
  Approach::Out o = judgeArrival(slot, r, now, P);
  if (o.by != Approach::By::None) {
    arrived(slot, r, r.pendDet, P, o);
    return;
  }
  if (now - r.pendDet.ms <= Approach::WIN_MS) return;
  r.pend = false;
  if (r.spikeMs && now - r.spikeMs < 600000) return;  // 기록은 10분에 한 번
  if (!r.spikeMs)
    Log::printf("[%s] 귀가 기준 신호 %d dBm이 이어지지 않아 열지 않음 (%s)", devName(slot), r.pendDet.rssi,
                o.suspect ? "나간 흔적이 없음" : "튄 값으로 봄");
  r.spikeMs = nz(now);
  JsonDocument tr;
  tr["ev"] = "spike";
  tr["who"] = devName(slot);
  tr["slot"] = slot;
  tr["rssi"] = r.pendDet.rssi;
  tr["awaySec"] = awaySecAt(r, r.pendDet.ms);
  tr["visits"] = r.ap.visits;
  tr["suspect"] = o.suspect;
  if (hasPres(slot)) tr["st"] = Net::pres(slot).val;
  Trace::add(tr);
}

// 귀가로 확정. d = 확정하게 한 신호 (세기는 근거로 센 것 중 가장 센 값으로 남긴다)
static void arrived(int slot, Rt& r, Ble::Det d, const Params& P, const Approach::Out& o) {
  const Device& dv = Store::devices()[slot];
  d.rssi = o.best;
  r.pend = false;
  apOut[slot] = o;

  uint32_t now = millis();
  uint32_t awaySec = awaySecAt(r, d.ms);
  char why[64];
  if (awaySec < P.minAwaySec) {
    snprintf(why, sizeof(why), "외출 %lu분으로 짧음", (unsigned long)(awaySec / 60));
    epStart(slot, r, d, true, "short", false, true, awaySec, why);
    setSt(slot, St::Home, "귀가 — 외출 %lu분으로 짧아 열지 않음", (unsigned long)(awaySec / 60));
  } else if (P.requireNewAddr && (inRecent(r, d.addr) || (r.oldAddrMs && now - r.oldAddrMs <= Approach::WIN_MS))) {
    epStart(slot, r, d, true, "replay", false, true, awaySec, "외출 전 BLE 주소 (재생 방지)");
    setSt(slot, St::Home, "귀가 — 외출 전 BLE 주소가 다시 나타나 열지 않음 (재생 방지)");
  } else if (!P.autoEnabled) {
    epStart(slot, r, d, true, "auto_off", false, false, awaySec);
    setSt(slot, St::Home, "귀가 — 자동 열기가 꺼져 있어 열지 않음");
  } else if (!inActiveHours(P)) {
    epStart(slot, r, d, true, "hours", false, true, awaySec, "허용 시간대 아님");
    setSt(slot, St::Home, "귀가 — 허용 시간대가 아니라 열지 않음");
  } else if (P.requireStHome && !dv.hasBkey && hasPres(slot) && !stHomeFresh(slot, d.ms)) {
    // 아이폰 등 시간 코드가 없는 폰: SmartThings가 '집'이 될 때까지 기다린다 (tick에서 확인)
    setSt(slot, St::Home, "귀가 %d dBm — SmartThings 위치 '집' 확인 대기 (최대 %lu분)", d.rssi,
          (unsigned long)(ST_WAIT_SEC / 60));
    r.stWait = true;
    r.stWaitMs = d.ms;
    r.stWaitAway = awaySec;
    r.stWaitDet = d;
    presNextMs[slot] = millis();
    fastTick = true;
  } else {
    char via[40];
    if (o.by == Approach::By::St) strcpy(via, ", SmartThings '집'");
    else if (o.by == Approach::By::Pal) strcpy(via, ", 동행 신호");
    else if (o.by == Approach::By::Near) strcpy(via, ", 뚜렷이 가까워짐");
    else snprintf(via, sizeof(via), ", 신호 %u번", o.n);
    openOrCooldown(slot, r, d, P, awaySec, via);
  }
}

// 미감지 상태에서 다시 감지됨: 문은 열지 않는다. 외출 확인이 안 돼 못 연 것일 수 있으면 알려 준다
static void handleReseen(int slot, Rt& r, const Ble::Det& d, const Params& P) {
  uint32_t awaySec = awaySecAt(r, d.ms);
  bool couldBeReturn = hasPres(slot) && awaySec >= P.minAwaySec && d.rssi >= P.arriveRssi && P.autoEnabled;
  if (!couldBeReturn) {
    epStart(slot, r, d, false, "inhome", false, false, awaySec);  // 집 안에서 신호만 끊겼던 것 (기록만)
    setStBle(slot, St::Home, "다시 감지 (%d dBm, %lu분 만에)", d.rssi, (unsigned long)(awaySec / 60));
    return;
  }
  // 외출이었을 수도 있는 경우: 평가 알림으로 실제로 외출이었는지 묻는다 (아래 stayedHome은 제외)
  bool stale = check(slot) == Chk::Stale;
  // 신호가 끊기기 전부터 SmartThings가 계속 '집'이면 나간 적이 없는 것이므로 묻지 않는다 (기록만)
  Net::Pres p = Net::pres(slot);
  uint32_t ep = epochNowP();
  bool stayedHome = !stale && p.val == 1 && p.since && ep && p.since <= ep - awaySec;
  epStart(slot, r, d, false, stale ? "st_stale" : "st_home", false, !stayedHome, awaySec,
          stale ? "SmartThings 위치 조회 실패" : "SmartThings 위치가 '집'");
  if (stale)  // 조회 실패로 못 연 것은 문제라 로그에 남긴다
    setSt(slot, St::Home, "다시 감지 (%d dBm, %lu분 만에) — SmartThings 위치를 조회하지 못해 열지 않음", d.rssi,
          (unsigned long)(awaySec / 60));
  else  // SmartThings가 '집' = 집 안에서 신호만 끊긴 것
    setStBle(slot, St::Home, "다시 감지 (%d dBm, %lu분 만에) — SmartThings 위치가 '집'이라 열지 않음", d.rssi,
             (unsigned long)(awaySec / 60));
}

void onDet(const Ble::Det& d) {
  if (d.slot >= MAX_DEVICES || !Store::devices()[d.slot].used) return;
  int slot = d.slot;
  Rt& r = R[slot];
  const Params& P = Store::params();

  if (r.lastSeenMs) {
    uint32_t gap = d.ms - r.lastSeenMs;
    if (gap < 60000) r.itvEma = r.itvEma == 0 ? gap : r.itvEma * 0.9f + gap * 0.1f;
    if (r.st == St::Home && gap > r.maxGapMs) r.maxGapMs = gap;
  }
  r.lastRssi = d.rssi;
  r.ema = r.ema <= -126 ? d.rssi : r.ema * 0.7f + d.rssi * 0.3f;
  r.advCount++;
  uint32_t s = d.ms / 1000;
  secAdvance(r, s);
  if (d.rssi > r.sec[s % 300]) r.sec[s % 300] = d.rssi;
  memcpy(r.lastAddr, d.addr, 6);
  if (r.st == St::Away || r.st == St::Unseen) {  // 귀가 기록: 판정 전까지 받은 신호
    if (r.arrFirstMs && d.ms - r.lastSeenMs > 60000) {  // 앞서 스친 신호와는 따로 잰다
      r.arrFirstMs = 0;
      r.arrAboveMs = 0;
      r.arrDetN = 0;
    }
    if (!r.arrFirstMs) {
      r.arrFirstMs = d.ms;
      r.arrFirstRssi = d.rssi;
    }
    if (!r.arrAboveMs && d.rssi >= P.arriveRssi) r.arrAboveMs = d.ms;
    if (r.arrDetN < 65535) r.arrDetN++;
  }

  switch (r.st) {
    case St::Unknown:
      traceSeen(slot, d.rssi);
      setStBle(slot, St::Home, "감지됨 (%d dBm)", d.rssi);
      break;
    case St::Unseen: handleReseen(slot, r, d, P); break;
    case St::Away:
      if (restored[slot] && d.ms < BOOT_SEEN_MS) {
        // 재부팅 전 외출 상태를 되살렸는데 부팅하자마자 보임: 정전 중에 이미 들어와 있던 것으로 보고 열지 않는다
        epStart(slot, r, d, true, "boot_home", false, false, awaySecAt(r, d.ms));
        setSt(slot, St::Home, "재부팅 직후 감지 (%d dBm) — 이미 집에 있던 것으로 보고 열지 않음", d.rssi);
        break;
      }
      prepArrival(slot, P);
      handleArrival(slot, r, d, P);
      break;
    case St::Home: break;
  }
  r.lastSeenMs = d.ms;
  // 재실 중 본 주소만 기록 (외출 중 약하게 잡힌 새 주소는 기록하지 않음)
  if (r.st == St::Home) rememberAddr(r, d.addr);
}

// 미감지 → 외출 확인
// 비컨 멈춤 의심: SmartThings로 외출이 확정됐는데, 외출하기 1시간 넘게 전부터 BLE가 안 보였다
// (앱이 죽었거나 블루투스 꺼짐). 이대로 돌아오면 문이 안 열리므로 외출하는 순간 한 번만 알린다.
// 집에 있는 동안 신호가 끊기는 것은 외출 판정을 SmartThings가 하므로 알리지 않는다
static void warnBeaconStale(int slot, const Rt& r, const Net::Pres& p, uint32_t now) {
  uint32_t ref = r.lastSeenMs ? r.lastSeenMs : r.stSinceMs;
  uint32_t unseenSec = (now - ref) / 1000;  // 마지막 감지(또는 부팅 후 미감지 시작)부터 지금까지
  uint32_t ep = epochNowP();
  uint32_t gapSec = unseenSec;              // 그중 외출 전 구간
  if (ep && p.awaySince && p.awaySince <= ep) {
    uint32_t sinceAway = ep - p.awaySince;
    gapSec = unseenSec > sinceAway ? unseenSec - sinceAway : 0;
  }
  if (gapSec <= BEACON_STALE_SEC) return;
  bool app = Store::devices()[slot].hasBkey;
  Log::printf("[%s] 외출 전 %lu분 동안 BLE가 안 보였음 — 비컨 %s 확인 필요", devName(slot), (unsigned long)(gapSec / 60),
              app ? "앱" : "블루투스");
  JsonDocument tr;
  tr["ev"] = "beacon_stale";
  tr["who"] = devName(slot);
  tr["slot"] = slot;
  tr["gapSec"] = gapSec;
  Trace::add(tr, true);
  char m[200];
  snprintf(m, sizeof(m), "%s 외출 — 비컨이 외출 전 %lu분 동안 안 잡혔음. 귀가 때 문이 안 열릴 수 있으니 %s 확인하세요", devName(slot),
           (unsigned long)(gapSec / 60), app ? "비컨 앱·블루투스를" : "폰 블루투스를");
  Net::notify(m);
}

static void confirmAway(int slot, Rt& r, const Params& P, uint32_t now) {
  if (!hasPres(slot)) {
    // 위치 기기 없음: 현관으로 나가는 강한 신호가 있었을 때만 외출
    if (r.awayExact && r.lastExitPeak >= P.exitRssi) {
      setSt(slot, St::Away, "외출 — 사라지기 직전 %d dBm (현관 통과로 판단)", r.lastExitPeak);
      traceAway(slot, r, "ble");
    }
    return;
  }
  Net::Pres p = Net::pres(slot);
  if (p.val == 0 && p.awayRun >= PRES_CONFIRM_N && awayMatches(r, p, now)) {
    String at = p.awaySince ? Log::stamp(p.awaySince, 0) : String("시각 모름");
    setSt(slot, St::Away, "외출 — SmartThings 위치 '외출' 확인 (%s부터)", at.c_str());
    traceAway(slot, r, "st");
    warnBeaconStale(slot, r, p, now);
    return;
  }
  if (!presStale(r, p, now)) return;
  if (P.presFallback) {
    if (r.awayExact && r.lastExitPeak >= P.exitRssi) {
      setSt(slot, St::Away, "외출 — SmartThings 조회 안 됨, 사라지기 직전 %d dBm으로 판단", r.lastExitPeak);
      traceAway(slot, r, "st_fallback");
    }
    return;
  }
  if (!r.staleNotified) {
    r.staleNotified = true;
    Log::printf("[%s] SmartThings 위치를 조회하지 못해 외출로 바꾸지 않음 (귀가해도 문이 열리지 않음)", devName(slot));
    JsonDocument tr;
    tr["ev"] = "stale";
    tr["who"] = devName(slot);
    tr["slot"] = slot;
    Trace::add(tr, true);
    // SmartThings가 402 등으로 막혀 있으면 그 알림이 이미 갔으므로 사람마다 또 보내지 않는다
    if (Net::stBlockedSec()) return;
    char m[200];
    snprintf(m, sizeof(m), "%s 외출 확인 불가 — SmartThings 위치를 조회하지 못해 귀가해도 문이 열리지 않습니다. 웹 UI에서 SmartThings 상태를 확인하세요.", devName(slot));
    Net::notify(m);
  }
}

void tick() {
  static uint32_t lastTick = 0;
  uint32_t now = millis();
  if (now - lastTick < (fastTick ? 25 : 250)) return;
  lastTick = now;

  const Params& P = Store::params();
  bool anyAway = false;
  fastTick = false;
  if (lastArriveMs && now - lastArriveMs > Approach::WIN_MS) lastArriveMs = 0;
  Device* D = Store::devices();

  for (int slot = 0; slot < MAX_DEVICES; slot++) {
    if (!D[slot].used || !D[slot].enabled) continue;
    Rt& r = R[slot];

    if (r.st == St::Home && !r.stWait && now - r.lastSeenMs > P.absentSec * 1000UL) {  // '집'을 기다리는 중이면 그 결과가 난 뒤에
      r.lastExitPeak = peak(r, r.lastSeenMs / 1000, P.exitWindowSec);
      r.awaySinceMs = r.lastSeenMs;
      r.awayExact = true;
      setStBle(slot, St::Unseen, "미감지 %lu초 — 사라지기 직전 최대 %d dBm", (unsigned long)P.absentSec, r.lastExitPeak);
      traceUnseen(slot, r, P);
    } else if (r.st == St::Unknown && r.lastSeenMs == 0) {
      // 부팅(또는 등록·재활성화) 뒤 한 번도 안 보이면 외출 중일 가능성이 높다
      uint32_t wait = max<uint32_t>(P.minAwaySec, P.absentSec) * 1000UL;
      if (now - r.stSinceMs > wait) {
        r.awaySinceMs = r.stSinceMs;
        r.awayExact = false;
        r.lastExitPeak = -127;
        if (hasPres(slot)) setSt(slot, St::Unseen, "시작 후 계속 미감지 — SmartThings 위치로 외출 확인");
        else {
          setSt(slot, St::Away, "시작 후 계속 미감지 → 외출로 간주");
          traceAway(slot, r, "boot");
        }
      }
    }
    if (r.st == St::Away && r.pend) pendTick(slot, r, P, now);
    if (r.st == St::Away && !r.pend) stayTick(slot, r, P, now);
    if (r.stWait) {
      if (stHomeFresh(slot, r.stWaitMs)) {
        r.stWait = false;
        openOrCooldown(slot, r, r.stWaitDet, P, r.stWaitAway, ", SmartThings '집' 확인");
      } else if (now - r.stWaitMs > ST_WAIT_SEC * 1000UL) {
        r.stWait = false;
        epStart(slot, r, r.stWaitDet, true, "st_wait", false, true, r.stWaitAway, "SmartThings 위치가 '집'으로 안 바뀜");
        setSt(slot, St::Home, "귀가 — %lu분 동안 SmartThings 위치가 '집'으로 안 바뀌어 열지 않음",
              (unsigned long)(ST_WAIT_SEC / 60));
      }
    }
    if (delayOn[slot] && now - delayDetMs[slot] >= P.unlockDelaySec * 1000UL) {
      delayOn[slot] = false;
      Net::requestUnlock(devName(slot), delayDetMs[slot], false);
    }
    if (E[slot].on && now - E[slot].confirmMs >= ARR_TAIL_SEC * 1000UL) epFinish(slot, now);
    if (r.st == St::Unseen) confirmAway(slot, r, P, now);
    if (r.st == St::Away) anyAway = true;
    if (E[slot].on || r.pend || r.stWait || delayOn[slot]) Net::arrivalBusy();
    if (r.pend || r.stWait) fastTick = true;
    presPoll(slot, r, now);
  }
  Net::setAnyAway(anyAway);
}

static void resetRt(int slot) {
  R[slot] = Rt();
  R[slot].stSinceMs = millis();
  E[slot].on = false;
  delayOn[slot] = false;
  presNextMs[slot] = 0;
  restored[slot] = false;
  prepAtMs[slot] = 0;
  prepN[slot] = 0;
  apOut[slot] = Approach::Out();
  Net::presReset(slot);
}

void resetSlot(int slot) {
  if (slot < 0 || slot >= MAX_DEVICES) return;
  resetRt(slot);
  clearAway(slot);  // 등록·변경·삭제: 저장된 외출도 버린다
}

bool forceState(int slot, bool away) {
  if (slot < 0 || slot >= MAX_DEVICES || !Store::devices()[slot].used) return false;
  if (away) {
    R[slot].awaySinceMs = millis();
    R[slot].awayExact = false;
    R[slot].ap = Approach::Track();
    setSt(slot, St::Away, "수동으로 외출 설정 (귀가하면 문 열기)");
    traceAway(slot, R[slot], "manual");
  } else {
    R[slot].stWait = false;  // '집'이 되면 열려고 기다리던 것도 그만둔다
    setSt(slot, St::Home, "수동으로 재실 설정");
  }
  return true;
}

const Rt& rt(int slot) { return R[slot]; }

void begin() {
  Preferences p;
  bool ok = p.begin(PNS, false);
  for (int i = 0; i < MAX_DEVICES; i++) {
    resetRt(i);
    if (!ok) continue;
    char k[4];
    savedKey(i, k);
    if (!p.isKey(k)) continue;
    Saved s;
    const Device& dv = Store::devices()[i];
    if (p.getBytes(k, &s, sizeof(s)) != sizeof(s) || s.ver != 1 || !dv.used || !dv.enabled ||
        memcmp(s.irk4, dv.irk, 4) != 0) {
      p.remove(k);  // 다른 폰이거나 형식이 다름
      continue;
    }
    Rt& r = R[i];
    const Params& P = Store::params();
    // 외출 시작 시각: 소프트 재부팅이면 RTC 시계가 살아 있어 정확히, 정전이면 모르므로 '최소 외출 시간은 넘김'으로 둔다
    uint32_t ep = epochNowP();
    uint32_t awaySec = P.minAwaySec + 1;
    if (ep && s.awayEpoch && ep > s.awayEpoch) awaySec = max<uint32_t>(awaySec, ep - s.awayEpoch);
    if (awaySec > 20 * 86400) awaySec = 20 * 86400;  // millis 차이(int32) 범위 안으로
    r.st = St::Away;
    r.stSinceMs = millis();
    r.awaySinceMs = millis() - awaySec * 1000UL;
    r.awayExact = false;
    memcpy(r.recent, s.recent, sizeof(r.recent));
    r.recentN = s.recentN > 16 ? 16 : s.recentN;
    r.recentIdx = s.recentIdx % 16;
    snprintf(r.lastEvent, sizeof(r.lastEvent), "재부팅 전 외출 상태 복원 (외출 %lu분째)", (unsigned long)(awaySec / 60));
    restored[i] = true;
    Log::printf("[%s] %s", dv.name, r.lastEvent);
    JsonDocument d;
    d["ev"] = "away";
    d["who"] = dv.name;
    d["slot"] = i;
    d["how"] = "restore";
    d["afterSec"] = awaySec;
    Trace::add(d);
  }
  if (ok) p.end();
}

}  // namespace Presence
