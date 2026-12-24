#pragma once
#include <Arduino.h>

// SmartThings(OAuth·문 열기)와 알림을 처리하는 전용 태스크.
// 다른 태스크는 요청만 큐에 넣고 즉시 반환한다.
namespace Net {

// 새 TLS 연결이 실패했을 때 유지 중인 SmartThings 연결을 닫아 내부 RAM을 비운다 (net 태스크에서만 호출).
// 닫은 게 있으면 true → 호출한 쪽이 한 번 더 시도한다
bool releaseTls();

struct Status {
  bool hasToken;
  bool authBroken;         // 리프레시 토큰 무효 → 재인증 필요
  uint32_t expiresAt;      // epoch, 0 = 모름
  uint32_t lastRefreshMs;  // millis, 0 = 이번 부팅에 갱신 안 함
  int lastRefreshCode;
  // 마지막 명령
  int cmdCode;             // 0 = 없음
  uint32_t cmdHttpMs;      // HTTP 요청 소요
  uint32_t cmdTotalMs;     // 감지부터 응답까지
  uint32_t cmdAtEpoch;
  uint32_t cmdAtMs;
  char cmdWho[40];
  char cmdBody[160];
  // 문 열기 뒤 도어락 상태 조회 (귀가 기록용)
  char lockVal[24];        // 마지막으로 읽은 값 (빈 값 = 못 읽음)
  int32_t lockChangeMs;    // 요청 시작부터 값이 바뀐 것을 처음 본 시각까지 (-1 = 못 봄)
  uint32_t lockTs;         // SmartThings가 알려준 그 값의 시각 (epoch, 0 = 모름)
  int32_t lockAtMs;        // 요청 시작부터 도어락이 실제로 열린 시각까지 (SmartThings 기록, -1 = 모름)
  // 연결 유지
  bool warm;
  uint32_t warmConnects;
  uint32_t warmAvgLifeSec;
  uint32_t lastTlsMs;      // 마지막 TLS 연결 소요
  char lastError[128];
  uint32_t checkAtMs;      // 마지막 연결 확인 시각
  int checkCode;
  char checkBody[320];
  // 호출 한도
  uint32_t stCallsToday;   // 오늘 SmartThings API 호출 수 (토큰 갱신 포함, 실패도 셈)
  uint32_t stCallsYday;    // 어제 (이번 부팅 중 날이 바뀐 경우만, 0 = 모름)
  uint32_t blockSec;       // 402·429로 주기 조회를 멈춘 남은 시간 (0 = 안 멈춤)
  int blockCode;
  char blockMsg[160];      // 그때 응답 (code: message)
  // Heartbeat
  uint32_t hbAtMs;         // 마지막 전송 시각 (0 = 없음)
  int hbCode;              // 마지막 HTTP 코드
  uint32_t hbFails;        // 연속 실패 횟수
  // ntfy 명령
  uint32_t ntfyAtMs;       // 마지막 확인 시각 (0 = 없음)
  int ntfyCode;            // 마지막 HTTP 코드
  char ntfyLast[64];       // 마지막으로 처리한 명령과 결과
  // SmartThings TLS 인증서 확인
  bool tlsPinned;          // 확인 성공 이력 있음 → 확인 강제
  bool tlsInsecure;        // 확인 실패로 이번 부팅은 확인 없이 연결 중 (확인 성공 이력이 없을 때만)
  bool tlsFailed;          // 확인 강제 중인데 확인 실패 (가로채기 의심 또는 SmartThings 인증서 변경)
};

// SmartThings 폰 위치(presenceSensor) 조회 결과
struct Pres {
  int8_t val;            // -1 모름, 0 외출(not present), 1 집(present)
  uint32_t since;        // 그 값이 된 시각 (SmartThings timestamp, epoch). 0 = 모름
  uint32_t okMs;         // 마지막 조회 성공 (millis, 0 = 없음)
  uint32_t tryMs;        // 마지막 조회 시도 (millis, 0 = 없음)
  uint32_t awaySeenMs;   // 마지막으로 '외출'을 본 조회 시각 (millis, 0 = 없음)
  uint32_t awaySince;    // 그때 SmartThings가 알려준 외출 시작 시각 (epoch)
  uint8_t awayRun;       // '외출'이 연속으로 나온 조회 횟수 (경계에서 튀는 값 거르기용)
  int code;              // 마지막 HTTP 코드
  char err[160];         // 마지막 조회 오류 (성공하면 빈 문자열)
};

void begin();

void arrivalBusy();     // 귀가 처리 중(신호 감지, 확인 대기, 문 열기, 기록 정리): 외출 중 기록 업로드를 잠시 막는다
bool uploadOk();        // 지금 귀가 기록을 올려도 문 열기와 겹치지 않는가
void prepareArrival();  // 곧 귀가할 것 같음: SmartThings 연결을 준비하고 다른 네트워크 작업을 잠깐 미룬다
bool requestUnlock(const char* who, uint32_t detectMs, bool test);
void requestCodeExchange(const String& code);
void requestRefresh();
void requestCheck();  // 대상 기기 상태 조회로 토큰·deviceId 확인
void notify(const char* msg, const char* click = nullptr);  // click: 알림을 누르면 열 URL
void requestTestNotify();
// 귀가 평가 알림: 명령 토픽이 있으면 버튼(누르면 명령 토픽에 'label <ep> <kind>' 발행)을 단다
// opened: true면 일찍/정상/늦음, false면 열렸어야 함/맞음
void notifyLabel(const char* msg, const char* ep, bool opened);
void requestTraceUpload();  // 귀가 기록을 지금 올린다
void requestHeartbeat();  // 지금 바로 한 번 전송 (설정 저장·테스트용)
void requestCmdPoll();    // ntfy 명령 토픽을 지금 확인
void requestUpdCheck();    // 펌웨어 업데이트 확인
void requestUpdInstall();  // 확인된 새 버전 설치 (1분 정도 다른 네트워크 작업 대기)

// 폰 위치 조회 요청. 이미 조회 중이거나 Wi-Fi·토큰이 없거나 큐가 붐비면 false (다음에 다시 시도)
bool requestPresence(int slot, const char* name, const char* deviceId);
void presReset(int slot);  // 기기 ID가 바뀌거나 슬롯이 초기화될 때
void presNewEpisode(int slot);  // 미감지가 새로 시작될 때: 연속 '외출' 횟수를 0부터 다시 센다
Pres pres(int slot);

void setAnyAway(bool v);
void loopAlive();
uint32_t taskAliveMs();  // net 태스크가 마지막으로 큐를 확인한 시각 (millis)
bool isAnyAway();  // loop 태스크가 돌 때마다 부른다. 1분 넘게 안 불리면 heartbeat를 보내지 않는다 (멈춤을 알리게)
Status status();
// 402·429로 주기 호출을 멈춘 남은 초 (0 = 안 멈춤). 위치·잠금 상태 조회는 이 동안 하지 않는다
uint32_t stBlockedSec();

}  // namespace Net
