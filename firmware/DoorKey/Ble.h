#pragma once
#include <Arduino.h>

namespace Ble {

// 등록된 폰의 광고 1건 (BLE 태스크 → loop 태스크)
struct Det {
  uint8_t slot;
  int8_t rssi;
  uint8_t addr[6];  // 리틀엔디언
  uint32_t ms;
  int8_t tag;       // 앱 광고의 시간 코드: TAG_* (비컨 키가 없는 기기는 TAG_NONE)
  bool app;         // DoorKey 앱 광고인가 (서비스 UUID)
};

// 갤럭시 앱 광고의 시간 코드 (재생 방지)
//  제조사 데이터(회사 ID 0xFFFF) 6바이트 = HMAC-SHA256(비컨 키, "DK1" || floor(epoch/60) 빅엔디언 4바이트) 앞 6바이트
//  ESP 시각 기준 ±10분까지 인정 (Ble.cpp BEACON_SKEW_SLOTS)
static const int8_t TAG_NONE = 0;     // 코드 없음
static const int8_t TAG_OK = 1;       // 맞음
static const int8_t TAG_BAD = -1;     // 틀림 (오래된 광고 재생, 키 불일치, 폰 시계 틀림)
static const int8_t TAG_NOTIME = -2;  // ESP 시각 미동기라 확인 불가

enum class EnrollState : uint8_t { Idle, Waiting, Connected, Done, Failed };

struct EnrollInfo {
  EnrollState st = EnrollState::Idle;
  char name[40] = {0};
  char msg[160] = {0};
  uint32_t startedMs = 0;
  int slot = -1;
};

struct Stats {
  uint32_t advTotal;
  uint32_t rpaTotal;
  uint32_t cacheHit;
  uint32_t queueDrop;
  uint32_t badRssi;     // 세기 값이 없어 버린 등록 폰 광고 수
  bool scanning;
  // 갤럭시 앱 비컨 진단
  uint32_t appBeaconMs;  // 마지막 감지 millis (0 = 없음)
  int8_t appBeaconRssi;
  int8_t appBeaconSlot;  // -1 이면 IRK로 해석 안 됨
  int8_t appBeaconTag;   // 마지막 앱 광고의 시간 코드 확인 결과 (TAG_*)
};

// 시간 코드 계산 (웹 UI 진단·테스트용으로도 씀)
void beaconTag(const uint8_t key[16], uint32_t timeSlot, uint8_t out[6]);

void begin();
void loop();             // loop 태스크에서 자주 호출
void rebuildIrkTable();  // 기기 추가/삭제/활성 변경 후 호출
bool popDet(Det& d);

bool startEnroll(const char* name, String& err);
void cancelEnroll();
EnrollInfo enrollInfo();

Stats stats();

}  // namespace Ble
