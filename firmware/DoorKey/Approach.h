#pragma once
#include <stdint.h>

// 귀가 신호 판정 (순수 계산). Arduino에 기대지 않아 PC에서 그대로 시험한다: tools/presence-test
//
// BLE 신호는 가만히 있어도 1초 사이 10dB 넘게 튄다. 그래서 기준을 넘은 신호 하나만으로는 귀가로 보지 않고,
// 진짜 귀가라는 근거가 하나 더 있어야 한다. 근거는 기다리지 않고 얻을 수 있는 것부터 쓴다
// (신호는 문 앞에 오기 몇 초 전에야 잡히고 도어락이 풀리는 데만 4~5초라, 추세를 다 보고 열면 문 앞에서 기다리게 된다):
//   Pair   같은 폰 신호가 WIN_MS 안에 하나 더 있음 (기준보다 WEAK_DB까지 약해도 됨)
//   Pal    같이 외출한 다른 폰의 신호가 WIN_MS 안에 있음
//   St     현관으로 나간 외출이고, SmartThings 위치가 이번 외출 중에 '집'으로 바뀌었음
//   Count  확인 횟수를 2 이상으로 정했으면 위 셋 대신 신호 개수로만
// 집 안의 폰을 외출로 잘못 봤을 수 있으면(Ctx.suspect) 위 근거 대신 뚜렷이 가까워졌는지 본다:
//   Near   최근 신호 3개의 가운데 값이 기준보다 NEAR_DB 이상 셈 (튄 값 하나로는 못 넘는다)
namespace Approach {

static const uint32_t WIN_MS = 12000;       // 근거로 묶는 시간
static const int WEAK_DB = 6;               // 귀가 기준보다 이만큼 약한 신호까지 근거로 센다
static const uint32_t SAME_MS = 50;         // 이보다 붙어 온 신호는 한 번의 광고로 본다
static const int NEAR_DB = 10;
static const uint32_t NEAR_MS = 30000;      // Near에서 신호 3개를 묶는 시간
static const int EXIT_DB = 4;               // 나갈 때 신호가 기준보다 이만큼 셌으면 현관으로 나간 외출
static const uint32_t LINGER_MS = 60000;    // 첫 신호 뒤 이 시간이 지나도록 귀가로 이어지지 않으면 '머무는 중'
static const uint32_t STAY_MS = 300000;     // 이만큼 머물면서 들락거리거나 계속 잡히면 '계속 있음'
static const uint8_t STAY_VISITS = 3;       //   들락거림: 끝난 신호 묶음 수 (LINGER_MS 넘게 조용하면 묶음이 끝난 것)
static const uint32_t FORGET_MS = 3600000;  // 이만큼 조용했으면 이전 신호는 잊는다

enum class By : uint8_t { None, Pair, Pal, St, Count, Near };

struct Pk {
  uint32_t ms;
  int8_t rssi;
};

// 이번 외출 동안 받은 신호 (폰마다 하나)
struct Track {
  static const int N = 32;
  Pk pk[N];
  uint8_t n = 0, head = 0;  // head = 다음에 쓸 칸
  uint8_t visits = 0;       // 신호 묶음 수 (사이가 LINGER_MS 넘게 비면 새 묶음)
  uint32_t firstMs = 0;     // 처음 잡힌 신호 (n > 0일 때만)
  uint32_t visitMs = 0;     // 지금 묶음의 첫 신호
  const Pk& at(int i) const { return pk[(head + N - n + i) % N]; }  // 0 = 가장 오래된 것
};

struct Ctx {
  int arrive;       // 귀가 기준 RSSI
  uint8_t confirm;  // 확인 횟수 (1 = 자동)
  bool pal;         // 같이 외출한 다른 폰의 신호가 WIN_MS 안에 있음
  bool stHome;      // 현관으로 나갔고 SmartThings가 이번 외출 중에 '집'으로 바뀜
  bool suspect;     // 현관으로 나간 흔적이 없고, SmartThings가 '외출'이라고 하거나 머무는 중
};

struct Out {
  By by = By::None;     // 귀가로 본 근거 (None = 아직 아님)
  uint8_t n = 0;        // WIN_MS 안의 신호 수 (근거로 센 것)
  int8_t best = -127;   // 그중 가장 센 것
  int8_t level = -127;  // 최근 3개의 가운데 값 (3개가 안 되면 마지막 값)
  float slope = 0;      // 세기 변화 (dB/초, + = 가까워지는 중). 기록용
  uint32_t hold = 0;    // 그중 기준을 처음 넘은 신호부터 지금까지 (ms)
  bool suspect = false;
};

void add(Track& t, uint32_t ms, int8_t rssi);
Out judge(const Track& t, uint32_t now, const Ctx& c);
bool lingering(const Track& t, uint32_t now);
bool staying(const Track& t, uint32_t now);
bool recent(const Track& t, uint32_t now, int arrive);  // WIN_MS 안에 근거로 셀 신호가 있는가
const char* byName(By b);

}  // namespace Approach
