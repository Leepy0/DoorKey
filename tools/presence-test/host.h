#pragma once
// 귀가 판정(Presence.cpp + Approach.cpp)을 PC에서 돌리는 틀: 가짜 시계·BLE·SmartThings
#include <functional>
#include <string>
#include <vector>
#include "Log.h"
#include <Preferences.h>
#include "Net.h"
#include "Presence.h"
#include "Store.h"
#include "Trace.h"

namespace Host {

static uint64_t clockMs = 0;            // 시험 시각 (ms). millis()는 아래 32비트
static const uint32_t EPOCH0 = 1800000000;
static uint64_t epochBase = 0;          // clockMs가 이 값일 때 EPOCH0
static bool verbose = false;

struct Unlock {
  std::string who;
  uint64_t at;
  uint32_t detMs;
};
static std::vector<Unlock> unlocks;
static std::vector<std::string> traces;
static std::vector<std::string> notes;

// SmartThings 위치: 값과 바뀐 시각. 조회하면 stLatency 뒤에 응답
struct StPhone {
  int8_t val = 1;
  uint32_t since = 0;
  bool fail = false;
};
static StPhone st[MAX_DEVICES];
static uint32_t stLatency = 400;
static int stCalls = 0;
static uint64_t replyAt[MAX_DEVICES];  // 0 = 조회 중 아님
static Net::Pres pr[MAX_DEVICES];
static Net::Status status;

static uint32_t epoch() { return EPOCH0 + (uint32_t)((clockMs - epochBase) / 1000); }
static void setSt(int slot, int8_t v) {
  st[slot].val = v;
  st[slot].since = epoch();
}

static void netStep() {
  for (int i = 0; i < MAX_DEVICES; i++) {
    if (!replyAt[i] || clockMs < replyAt[i]) continue;
    replyAt[i] = 0;
    Net::Pres& p = pr[i];
    p.tryMs = millis();
    if (st[i].fail) continue;
    p.val = st[i].val;
    p.since = st[i].since;
    p.okMs = millis();
    if (p.val == 0) {
      p.awaySeenMs = millis();
      p.awaySince = p.since;
      p.awayRun++;
    } else {
      p.awayRun = 0;
    }
  }
}

// ms 동안 돌린다 (loop처럼 자주)
static void run(uint64_t ms) {
  for (uint64_t end = clockMs + ms; clockMs < end;) {
    clockMs += 10;
    netStep();
    Presence::tick();
  }
}

static uint8_t addrGen = 1;  // 폰의 블루투스 주소 (바꾸면 새 주소)
static void det(int slot, int rssi, int8_t tag = Ble::TAG_NONE, bool app = false) {
  Ble::Det d{};
  d.slot = slot;
  d.rssi = rssi;
  d.addr[0] = addrGen;
  d.addr[1] = slot;
  d.ms = millis();
  d.tag = tag;
  d.app = app;
  Presence::onDet(d);
}

static void reset(uint64_t startMs = 100000) {
  clockMs = startMs;
  epochBase = startMs;
  Preferences::mem().clear();
  unlocks.clear();
  traces.clear();
  notes.clear();
  stCalls = 0;
  addrGen = 1;
  memset(&status, 0, sizeof(status));
  Store::params() = Params();
  Params& P = Store::params();
  P.arriveRssi = -90;
  P.absentSec = 300;
  P.minAwaySec = 600;
  for (int i = 0; i < MAX_DEVICES; i++) {
    Store::devices()[i] = Device();
    st[i] = StPhone();
    replyAt[i] = 0;
  }
  Presence::begin();
  run(2000);
}

static void phone(int slot, const char* name, bool pres = true, bool bkey = false) {
  Device& d = Store::devices()[slot];
  d = Device();
  d.used = true;
  strlcpy(d.name, name, sizeof(d.name));
  d.irk[0] = slot + 1;
  if (pres) strlcpy(d.presId, "pres", sizeof(d.presId));
  d.hasBkey = bkey;
  Presence::resetSlot(slot);
  setSt(slot, 1);
}

// 집에 있다가 나간다: 마지막 신호의 최대 세기가 exitPeak이고, awayMs 뒤까지 신호 없음
static void leave(int slot, int exitPeak, uint64_t awayMs = 3600000, int8_t tag = Ble::TAG_NONE, bool app = false) {
  for (int i = 0; i < 5; i++) {
    det(slot, i == 2 ? exitPeak : exitPeak - 6, tag, app);
    run(1000);
  }
  run(30000);
  setSt(slot, 0);
  addrGen++;
  run(awayMs - 30000);
}

static int count(const char* key) {
  int n = 0;
  for (auto& s : traces) n += s.find(key) != std::string::npos;
  return n;
}

}  // namespace Host

// ---------------------------------------------------------------- 펌웨어 나머지 부분 흉내

uint32_t millis() { return (uint32_t)Host::clockMs; }
time_t fakeTime(time_t*) { return Host::epoch(); }

namespace Log {
void printf(const char* fmt, ...) {
  if (!Host::verbose) return;
  va_list ap;
  va_start(ap, fmt);
  ::printf("    %8.1f초 ", (Host::clockMs - Host::epochBase) / 1000.0);
  vprintf(fmt, ap);
  puts("");
  va_end(ap);
}
void utf8Fix(char*) {}
String stamp(uint32_t, uint32_t) { return "시각"; }
}  // namespace Log

namespace Store {
static Params P;
static Device D[MAX_DEVICES];
Params& params() { return P; }
Device* devices() { return D; }
}  // namespace Store

namespace Trace {
void add(JsonDocument& d, bool) {
  std::string s;
  serializeJson(d, s);
  Host::traces.push_back(s);
  if (Host::verbose) puts(("    기록 " + s).c_str());
}
}  // namespace Trace

namespace Net {
void arrivalBusy() {}
void prepareArrival() {}
void setAnyAway(bool) {}
uint32_t stBlockedSec() { return 0; }
void notify(const char* m, const char*) { Host::notes.push_back(m); }
void notifyLabel(const char* m, const char*, bool) { Host::notes.push_back(m); }
Status status() { return Host::status; }
Pres pres(int slot) { return Host::pr[slot]; }
void presReset(int slot) {
  memset(&Host::pr[slot], 0, sizeof(Pres));
  Host::pr[slot].val = -1;
}
void presNewEpisode(int slot) { Host::pr[slot].awayRun = 0; }
bool requestPresence(int slot, const char*, const char*) {
  if (Host::replyAt[slot]) return false;
  Host::stCalls++;
  Host::replyAt[slot] = Host::clockMs + Host::stLatency;
  return true;
}
bool requestUnlock(const char* who, uint32_t detectMs, bool) {
  Host::unlocks.push_back({who, Host::clockMs, detectMs});
  return true;
}
}  // namespace Net
