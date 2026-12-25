// 귀가 판정 시험: tools/presence-test/run.sh
#include <sys/wait.h>
#include <unistd.h>
#include "host.h"
using namespace Host;
using Presence::St;

static int bad = 0, checks = 0;
static const char* cur = "";
#define OK(c)                                                       \
  do {                                                              \
    checks++;                                                       \
    if (!(c)) {                                                     \
      bad++;                                                        \
      printf("✕ %s: %s (%d번째 줄)\n", cur, #c, __LINE__);          \
    }                                                               \
  } while (0)
static St state(int s) { return Presence::rt(s).st; }
static uint64_t t0;
static void mark() { t0 = clockMs; }
static double openedAt() { return unlocks.empty() ? -1 : (unlocks[0].at - t0) / 1000.0; }  // mark() 뒤 몇 초에 열었나

struct Test {
  const char* name;
  std::function<void(uint64_t)> fn;
};
static const std::vector<Test> T = {
    {"신호 한 번만 튀면 열지 않고 외출 그대로", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       OK(state(0) == St::Away);
       det(0, -85); run(600000);
       OK(unlocks.empty()); OK(state(0) == St::Away); OK(count("\"ev\":\"spike\"") == 1);
     }},
    {"튄 신호 뒤에 진짜로 돌아오면 정상으로 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       det(0, -85); run(3 * 3600000); OK(unlocks.empty());
       setSt(0, 1); run(90000);
       mark(); det(0, -92); run(1500); det(0, -89); run(100);
       OK(unlocks.size() == 1); OK(openedAt() <= 1.6);
     }},
    {"약한 신호 뒤 기준을 넘으면 그 순간 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
       det(0, -95, Ble::TAG_OK, true); run(4000); mark(); det(0, -90, Ble::TAG_OK, true);
       OK(unlocks.size() == 1); OK(openedAt() == 0); OK(state(0) == St::Home);
       run(120000); OK(count("\"by\":\"pair\"") == 1); OK(unlocks.size() == 1);
     }},
    {"기준에 못 미치는 신호만 이어지면 열지 않음", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       for (int i = 0; i < 30; i++) { det(0, -91 - i % 5); run(1000); }
       OK(unlocks.empty()); OK(state(0) == St::Away);
     }},
    {"너무 약한 신호(기준-7 이하)는 근거로 세지 않음", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       det(0, -97); run(1000); det(0, -88); run(1000); det(0, -98); run(300000);
       OK(unlocks.empty());
     }},
    {"신호 한 번 + SmartThings '집' → 응답이 오자마자 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70); setSt(0, 1); run(90000);
       mark(); det(0, -89); OK(unlocks.empty()); run(1000);
       OK(unlocks.size() == 1); OK(openedAt() <= 0.5);
       run(120000); OK(count("\"by\":\"st\"") == 1);
     }},
    {"신호 한 번 + '집'이어도 현관으로 나간 흔적이 없으면 신호를 하나 더 기다린다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -89); setSt(0, 1); run(90000);
       det(0, -89); run(3000); OK(unlocks.empty());
       det(0, -93); run(50); OK(unlocks.size() == 1);
     }},
    {"둘이 같이 오면 한 번씩만 잡혀도 한 번 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); phone(1, "폰 B", true, true);
       det(1, -60, Ble::TAG_OK, true); leave(0, -70); OK(state(1) == St::Away || (setSt(1, 0), run(900000), state(1) == St::Away));
       mark(); det(0, -88); run(3000); det(1, -93, Ble::TAG_OK, true); run(1000);
       OK(unlocks.empty());  // 폰 A(비컨 키 없음)는 SmartThings '집'까지 필요
       setSt(0, 1); run(12000); OK(unlocks.size() == 1); OK(state(0) == St::Home);
       det(1, -80, Ble::TAG_OK, true); run(100); OK(unlocks.size() == 1); OK(state(1) == St::Home);
     }},
    {"나간 흔적이 없고 '외출'인 폰: 밤새 약한 신호가 들락거리면 열지 않고 재실로 되돌린다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -90, 3600000, Ble::TAG_OK, true);
       OK(state(0) == St::Away);
       static const int sig[] = {-94, -89, -89, -86, -90, -88, -95, -87, -85, -87, -93, -88, -94, -88, -96, -86};
       for (int i = 0; i < 160; i++) { det(0, sig[i % 16], Ble::TAG_OK, true); run(i % 4 == 3 ? 400000 : 3000); }
       OK(unlocks.empty()); OK(count("\"outcome\":\"stay\"") >= 1); OK(count("\"from\":\"away\"") == count("\"outcome\":\"stay\""));
       OK(stCalls < 260);
     }},
    {"나간 흔적이 없고 '외출'인 폰: 뚜렷이 가까워지면 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -90, 3600000, Ble::TAG_OK, true);
       det(0, -92, Ble::TAG_OK, true); run(20000);  // SmartThings '외출'을 받아 둔 상태에서
       det(0, -88, Ble::TAG_OK, true); run(1000); det(0, -84, Ble::TAG_OK, true); run(1000); OK(unlocks.empty());
       det(0, -70, Ble::TAG_OK, true); run(1000); det(0, -86, Ble::TAG_OK, true); run(1000); OK(unlocks.empty());  // 튄 값 하나
       mark(); for (int i = 0; i < 4; i++) { det(0, -76 + i, Ble::TAG_OK, true); run(4500); }
       OK(unlocks.size() == 1); OK(openedAt() <= 9.1); run(120000); OK(count("\"by\":\"near\"") == 1);
     }},
    {"나갈 때 신호가 약했어도 '집'으로 바뀌었으면 신호 두 번으로 바로 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -92, 3600000, Ble::TAG_OK, true); setSt(0, 1); run(90000);
       mark(); det(0, -90, Ble::TAG_OK, true); run(1500); det(0, -89, Ble::TAG_OK, true); run(100);
       OK(unlocks.size() == 1); OK(openedAt() <= 1.6);
     }},
    {"외출 중 약한 신호가 스친 적이 있어도 돌아오면 바로 연다", [](uint64_t s) {
       for (int stray : {-96, -88}) for (int ago : {120, 1800, 5400}) {
         reset(s += 20000000); phone(0, "폰 A", true, true); leave(0, -70, 7200000, Ble::TAG_OK, true);
         det(0, stray, Ble::TAG_OK, true); run(ago * 1000 - 80000); OK(unlocks.empty()); setSt(0, 1); run(80000);
         mark(); det(0, -90, Ble::TAG_OK, true); run(2000); det(0, -89, Ble::TAG_OK, true); run(100);
         OK(unlocks.size() == 1); OK(openedAt() <= 2.1);
         run(120000); OK(count("\"visits\":2") == (ago < 3600)); OK(count("\"detN\":1,") + count("\"detN\":2,") == 1);
       }
     }},
    {"나갈 때 신호가 약하고 외출 중 스친 적도 있으면 가까워진 뒤에 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -89, 3600000, Ble::TAG_OK, true);
       det(0, -95, Ble::TAG_OK, true); run(1800000); setSt(0, 1); run(80000);
       mark(); for (int i = 0; i < 14; i++) { det(0, -90 + i * 2, Ble::TAG_OK, true); run(1000); }
       OK(unlocks.size() == 1); OK(openedAt() <= 7); OK(state(0) == St::Home);
     }},
    {"SmartThings 응답이 늦어도(8초) 신호 두 번이면 바로 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true); setSt(0, 1); stLatency = 8000;
       mark(); det(0, -89, Ble::TAG_OK, true); run(1800); det(0, -93, Ble::TAG_OK, true); run(100);
       OK(unlocks.size() == 1); OK(openedAt() <= 1.8);
     }},
    {"시간 코드 없는 광고가 먼저 와도, 미리 받은 '집'을 근거로 쓴다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true); setSt(0, 1); run(90000);
       det(0, -85); run(3000); OK(unlocks.empty());
       mark(); det(0, -89, Ble::TAG_OK, true); run(50); OK(unlocks.size() == 1); OK(openedAt() == 0);
     }},
    {"외출 전 주소의 신호와 새 주소의 신호가 섞이면 열지 않는다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
       addrGen--; det(0, -80, Ble::TAG_OK, true); run(1000); addrGen++; det(0, -80, Ble::TAG_OK, true); run(100000);
       OK(unlocks.empty()); OK(count("\"replay\"") == 1);
     }},
    {"수동으로 외출을 다시 누르면 앞서 스친 신호는 잊는다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -89, 3600000, Ble::TAG_OK, true);
       det(0, -89, Ble::TAG_OK, true); run(200000); Presence::forceState(0, true); OK(Presence::rt(0).ap.n == 0); addrGen++;
       run(900000); det(0, -90, Ble::TAG_OK, true); run(1000); det(0, -89, Ble::TAG_OK, true); run(100);
       OK(unlocks.size() == 1);
     }},
    {"한 사람이 들어온 직후(같은 ms) 다른 폰 신호 한 번: 동행으로 보고 다시 열지 않는다", [](uint64_t s) {
       for (int odd = 0; odd < 2; odd++) {
         reset(s + odd * 20000000); phone(0, "폰 A", true, true); phone(1, "폰 B", false, true);
         det(1, -60, Ble::TAG_OK, true); leave(0, -70, 3600000, Ble::TAG_OK, true); OK(state(1) == St::Away);
         clockMs += odd; det(0, -92, Ble::TAG_OK, true); run(1000); det(0, -88, Ble::TAG_OK, true); Presence::tick();
         run(3000); det(1, -89, Ble::TAG_OK, true); run(100);
         OK(unlocks.size() == 1); OK(state(1) == St::Home);
       }
     }},
    {"나갈 때 신호가 약하고 외출 중 두 번 스친 뒤 귀가: 첫 신호를 '집에 있던 것'으로 보지 않는다", [](uint64_t s) {
       for (int gap : {150, 1200}) {
         reset(s += 20000000); phone(0, "폰 A", true, true); leave(0, -88, 3600000, Ble::TAG_OK, true);
         det(0, -97, Ble::TAG_OK, true); run(gap * 1000); det(0, -97, Ble::TAG_OK, true); setSt(0, 1); run(180000);
         mark(); for (int i = 0; i < 4; i++) { det(0, -60 + i, Ble::TAG_OK, true); run(1500); }
         OK(unlocks.size() == 1); OK(openedAt() <= 3.1); OK(count("\"stay\"") == 0);
       }
     }},
    {"집 안의 폰을 외출로 잘못 봤을 때: SmartThings 답이 오기 전의 신호 두 번으로도 안 연다", [](uint64_t s) {
       for (int fail = 0; fail < 2; fail++) {
         reset(s += 20000000); phone(0, "폰 A", true, true); leave(0, -88, 3600000, Ble::TAG_OK, true); stLatency = 1500;
         st[0].fail = fail;
         det(0, -94, Ble::TAG_OK, true); run(1000); det(0, -89, Ble::TAG_OK, true); run(fail ? 1000 : 60000);
         OK(unlocks.empty()); OK(state(0) == St::Away);
         stLatency = 400;
       }
     }},
    {"신호가 귀가로 이어지지 않고 계속 잡혀도 SmartThings를 너무 자주 부르지 않는다", [](uint64_t s) {
       struct { int rssi, gap, tag; } c[] = {{-70, 5000, Ble::TAG_NONE}, {-93, 5000, Ble::TAG_OK}, {-89, 13000, Ble::TAG_OK}};
       for (auto& x : c) {
         reset(s += 40000000); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
         int before = stCalls;
         for (int t = 0; t < 6 * 3600000; t += x.gap) { det(0, x.rssi, x.tag, x.tag == Ble::TAG_OK); run(x.gap); }
         OK(unlocks.empty()); OK(state(0) == St::Away); OK(stCalls - before < 160);  // 처음 15분 + 10분마다
       }
     }},
    {"비컨 키 없는 폰: '집'을 기다리는 동안 신호가 끊겨도 결과를 남긴다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       det(0, -80); run(500); det(0, -80); run(400000); OK(unlocks.empty()); OK(count("st_wait") == 1); OK(notes.size() == 1);
       reset(s + 20000000); Store::params().absentSec = 120; phone(0, "폰 A"); leave(0, -70);
       det(0, -80); run(500); det(0, -80); run(200000); setSt(0, 1); run(11000); OK(unlocks.size() == 1);
     }},
    {"'집'을 기다리는 중에 수동으로 재실을 누르면 열지 않는다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       det(0, -80); run(500); det(0, -80); run(5000); OK(Presence::rt(0).stWait); Presence::forceState(0, false);
       setSt(0, 1); run(60000); OK(unlocks.empty()); OK(state(0) == St::Home);
     }},
    {"문을 연 뒤 다시 열지 않는 동안 온 사람의 신호 한 번도 귀가로 센다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); phone(1, "폰 B", false, true);
       det(1, -60, Ble::TAG_OK, true); leave(0, -70, 3600000, Ble::TAG_OK, true); OK(state(1) == St::Away);
       det(0, -90, Ble::TAG_OK, true); run(1000); det(0, -88, Ble::TAG_OK, true); run(13500); OK(unlocks.size() == 1);
       det(1, -88, Ble::TAG_OK, true); run(17000); det(1, -85, Ble::TAG_OK, true); run(2000); det(1, -80, Ble::TAG_OK, true); run(1000);
       OK(unlocks.size() == 1); OK(state(1) == St::Home);
     }},
    {"'집'을 기다리는 폰도 같이 온 폰으로 센다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); phone(1, "폰 B", false, true);
       det(1, -60, Ble::TAG_OK, true); leave(0, -70); OK(state(1) == St::Away);
       det(0, -85); run(500); det(0, -85); run(2000); OK(Presence::rt(0).stWait); OK(unlocks.empty());
       det(1, -85, Ble::TAG_OK, true); run(100); OK(unlocks.size() == 1);
     }},
    {"25일 넘게 비운 뒤 돌아와도 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
       for (int i = 0; i < 26 * 24; i++) { clockMs += 3590000; run(10000); }
       det(0, -90, Ble::TAG_OK, true); run(1000); det(0, -88, Ble::TAG_OK, true); run(100);
       OK(unlocks.size() == 1);
     }},
    {"확인 횟수 3: 12초 안에 신호 3번", [](uint64_t s) {
       reset(s); Store::params().confirmCount = 3; phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
       setSt(0, 1); run(90000);
       det(0, -89, Ble::TAG_OK, true); run(2000); det(0, -93, Ble::TAG_OK, true); run(2000); OK(unlocks.empty());
       det(0, -88, Ble::TAG_OK, true); OK(unlocks.size() == 1);
     }},
    {"비컨 키가 있는 폰: 시간 코드 없는·틀린 광고는 근거가 아니다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
       for (int i = 0; i < 20; i++) { det(0, -70, i % 2 ? Ble::TAG_BAD : Ble::TAG_NONE, i % 2); run(500); }
       OK(unlocks.empty()); OK(state(0) == St::Away); OK(count("tag_reject") == 1);
       det(0, -85, Ble::TAG_OK, true); run(300); OK(unlocks.empty());
       det(0, -85, Ble::TAG_OK, true); OK(unlocks.size() == 1);
     }},
    {"비컨 키 없는 폰: 신호가 충분해도 '집'이 될 때까지 기다린다", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       det(0, -80); run(500); det(0, -78); run(20000); OK(unlocks.empty()); OK(Presence::rt(0).stWait);
       setSt(0, 1); mark(); run(12000); OK(unlocks.size() == 1); OK(openedAt() <= 10.6);
     }},
    {"비컨 키 없는 폰: '집'이 안 되면 5분 뒤 포기", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); leave(0, -70);
       det(0, -80); run(500);
       for (int i = 0; i < 40; i++) { det(0, -78); run(10000); }
       OK(unlocks.empty()); OK(count("st_wait") == 1);
     }},
    {"위치 기기 없는 폰: 신호 두 번이면 연다, 한 번이면 안 연다", [](uint64_t s) {
       reset(s); phone(0, "폰 A", false); leave(0, -65);
       OK(state(0) == St::Away);
       det(0, -80); run(30000); OK(unlocks.empty());
       det(0, -80); run(2000); det(0, -84); run(50); OK(unlocks.size() == 1);
     }},
    {"SmartThings 조회가 안 돼도 신호 두 번이면 연다 (비컨 키 폰)", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true); st[0].fail = true;
       det(0, -88, Ble::TAG_OK, true); run(2000); OK(unlocks.empty()); det(0, -91, Ble::TAG_OK, true); OK(unlocks.size() == 1);
     }},
    {"짧은 외출·같은 주소·자동 열기 꺼짐은 열지 않음", [](uint64_t s) {
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 480000, Ble::TAG_OK, true); OK(state(0) == St::Away);
       det(0, -80, Ble::TAG_OK, true); run(500); det(0, -80, Ble::TAG_OK, true); run(100000);
       OK(unlocks.empty()); OK(count("\"short\"") == 1); OK(state(0) == St::Home);
       reset(s); phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true); addrGen--;
       det(0, -80, Ble::TAG_OK, true); run(500); det(0, -80, Ble::TAG_OK, true); run(100000);
       OK(unlocks.empty()); OK(count("\"replay\"") == 1);
       reset(s); Store::params().autoEnabled = false; phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
       det(0, -80, Ble::TAG_OK, true); run(500); det(0, -80, Ble::TAG_OK, true); run(100000); OK(unlocks.empty()); OK(count("auto_off") == 1);
     }},
    {"집 안에서 신호만 끊겼다 다시 잡히면 열지 않음", [](uint64_t s) {
       reset(s); phone(0, "폰 A"); det(0, -80); run(1200000); OK(state(0) == St::Unseen);
       det(0, -70); run(500); det(0, -65); run(100000); OK(unlocks.empty()); OK(state(0) == St::Home);
     }},
    {"재부팅해도 외출을 기억하고, 부팅 90초 안의 신호로는 열지 않음", [](uint64_t s) {
       for (int late = 0; late < 2; late++) {
         reset(1000); (void)s; phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
         auto mem = Preferences::mem();
         uint64_t e = clockMs; clockMs = 3000; epochBase = clockMs - (e - epochBase);  // 시계는 이어지고 millis만 0부터
         Preferences::mem() = mem; Presence::begin(); OK(state(0) == St::Away);
         run(late ? 100000 : 20000);
         det(0, -80, Ble::TAG_OK, true); run(500); det(0, -80, Ble::TAG_OK, true); run(100);
         OK(unlocks.size() == (size_t)late); OK(state(0) == St::Home);
       }
     }},
    {"문 열기 지연 5초", [](uint64_t s) {
       reset(s); Store::params().unlockDelaySec = 5; phone(0, "폰 A", true, true); leave(0, -70, 3600000, Ble::TAG_OK, true);
       det(0, -92, Ble::TAG_OK, true); run(1000); mark(); det(0, -88, Ble::TAG_OK, true); run(10000);
       OK(unlocks.size() == 1); OK(openedAt() >= 5 && openedAt() <= 5.3);
     }},
};

int main(int argc, char** argv) {
  verbose = argc > 1;
  size_t failed = 0, ran = 0;
  // 두 번째는 millis()가 중간에 0으로 돌아가는 경우 (49.7일마다)
  for (uint64_t start : {uint64_t(100000), (uint64_t(1) << 32) - 3650000}) {
    for (auto& t : T) {
      ran++;
      fflush(stdout);
      pid_t pid = fork();  // 판정 코드의 static 변수가 다음 시험에 남지 않게 따로 돌린다
      if (!pid) {
        cur = t.name;
        if (verbose) printf("· %s\n", cur);
        t.fn(start);
        fflush(stdout);
        _exit(bad ? 1 : checks ? 0 : 2);
      }
      int st = 0;
      waitpid(pid, &st, 0);
      if (st) {
        failed++;
        printf("✕ %s%s\n", t.name, start > 100000 ? " (millis 되감김)" : "");
      }
    }
  }
  printf("%s — %zu개 중 %zu개 실패\n", failed ? "실패" : "통과", ran, failed);
  return failed != 0;
}
