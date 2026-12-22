#pragma once
// ============================================================================
// DoorKey 기본 설정
// - 여기 값은 "최초 부팅 시 기본값"이다.
// - 한 번 부팅한 뒤에는 웹 UI에서 바꾼 값(NVS 저장)이 우선한다.
// - 공장 초기화: 웹 UI > 시스템 > 설정 초기화
// ============================================================================

#define FW_VERSION "1.0.20"

// ---- Wi-Fi (비워두면 설정용 AP로 부팅, ESP32는 2.4GHz만 접속 가능) ----
#define DEFAULT_WIFI_SSID ""
#define DEFAULT_WIFI_PASS ""

// ---- 웹 UI / OTA 로그인 ----
#define ADMIN_USER         "admin"
#define DEFAULT_ADMIN_PASS "doorkey"   // 첫 접속 후 반드시 변경 (웹 UI > 시스템)

// ---- 네트워크 ----
#define HOSTNAME      "doorkey"        // http://doorkey.local
#define SETUP_AP_SSID "DoorKey-Setup"  // Wi-Fi 미설정/접속 실패 시 뜨는 AP
#define SETUP_AP_PASS "doorkey1234"    // 8자 이상
#define TZ_INFO       "KST-9"

// ---- 보드 ----
#define STATUS_LED_PIN 48  // 보드 RGB LED(WS2812) 핀. 없으면 -1

// ---- BLE ----
#define BLE_ENROLL_NAME   "DoorKey"  // 등록 모드에서 폰 블루투스 목록에 보이는 이름
#define BLE_ENROLL_SEC    120        // 등록 모드 유지 시간
#define BLE_SCAN_ITVL_MS  100        // 스캔 주기
#define BLE_SCAN_WIN_MS   50         // 스캔 창 (주기 대비 비율만큼 BLE가 무선을 점유, 나머지는 Wi-Fi). 80이면 웹 응답이 끊김
#define MAX_DEVICES       8

// 갤럭시 광고 앱이 쏘는 서비스 UUID (앱과 동일해야 함, 진단 표시용)
#define APP_BEACON_UUID "6d0f5a1e-3c4b-4e8a-9b2f-7a1c0d4e5f60"

// ---- SmartThings 기본 대상 (웹 UI에서 변경 가능) ----
#define DEFAULT_ST_DEVICE_ID  "a0b713ec-957f-46ad-b998-7786d6e2d52b"
#define DEFAULT_ST_COMPONENT  "main"
#define DEFAULT_ST_CAPABILITY "absoluteweather46907.lock"
#define DEFAULT_ST_COMMAND    "unlock"
#define DEFAULT_ST_ARGS       "[]"
#define DEFAULT_ST_REDIRECT   "https://httpbin.org/get"

// ---- SmartThings 폰 위치로 외출 확인 (기기별 위치 기기 ID를 넣었을 때만) ----
// SmartThings API는 계정당 호출 한도가 있다(유료 플랜 월 10만 회). 하루 호출 수는 웹 UI SmartThings 탭에 나온다
#define PRES_POLL_FAST_SEC   60    // 미감지(외출 확인 중) 처음 PRES_FAST_FOR_SEC 동안 조회 주기
#define PRES_FAST_FOR_SEC    600
#define PRES_POLL_UNSEEN_SEC 300   // 그 뒤 미감지 조회 주기
#define PRES_POLL_SLOW_SEC   3600  // 집·외출 확정 상태 조회 주기 (화면 표시용)
#define PRES_CONFIRM_N     2    // '외출'이 이 횟수만큼 연속으로 나와야 외출로 확정 (경계에서 튀는 값 거르기)
#define PRES_CONFIRM_SEC   15   // 첫 '외출' 뒤 다시 확인하기까지 (다음 주기를 기다리지 않고 당긴다)
#define PRES_STALE_SEC     180  // 미감지 시작 후 이 시간 넘게 조회 성공이 없으면 '조회 안 됨'
#define PRES_EARLY_SEC     600  // SmartThings 외출 시각이 BLE 마지막 감지보다 이만큼 앞서도 이번 외출로 인정

// ---- Heartbeat (healthchecks.io 등: 주기적으로 URL을 호출해 기기가 살아 있음을 알림) ----
#define HB_INTERVAL_SEC 300  // 5분. healthchecks.io 체크의 Period를 5분, Grace를 5~10분으로

// ---- ntfy 명령 토픽 (update / check / reboot 메시지를 받아 실행) ----
#define CMD_POLL_SEC      15  // 새 메시지 확인 주기 (텔레그램 봇 명령이 빨리 닿게). 매번 연결을 잠깐 여닫으므로 상시 메모리 부담은 없다
#define CMD_POLL_AWAY_SEC 60  // 외출 중인 사람이 있을 때 (SmartThings 연결을 유지 중이라 TLS 두 개가 겹치는 일을 줄인다)

// ---- 펌웨어 업데이트 (GitHub Releases, 서명 확인 후 웹 UI에서 설치) ----
#define OTA_REPO         "Leepy0/DoorKey"
#define OTA_MANIFEST_URL "https://github.com/" OTA_REPO "/releases/latest/download/manifest.json"
#define OTA_SIG_URL      "https://github.com/" OTA_REPO "/releases/latest/download/manifest.sig"
#define OTA_CHECK_HOURS  1   // 확인은 작은 파일 하나 받는 것이라 가볍다. 외출 중인 사람이 있으면 건너뛴다 (귀가 순간 네트워크 작업이 겹치지 않게)
