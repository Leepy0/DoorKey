#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include "config.h"

// 판정 파라미터 (웹 UI > 문 열기)
struct Params {
  bool autoEnabled = true;       // 자동 열기 전체 스위치
  int8_t arriveRssi = -85;       // 귀가 판정 최소 RSSI
  uint8_t confirmCount = 1;      // 1 = 자동 (신호 + 다른 근거 하나, Approach.h), 2~5 = 12초 안에 필요한 감지 횟수
  int8_t exitRssi = -80;         // 외출 판정: 사라지기 직전 최대 RSSI가 이 값 이상이어야 "현관으로 나감"
  uint16_t exitWindowSec = 180;  // 위 최대 RSSI를 보는 구간 (마지막 감지 이전 N초, 최대 300)
  uint16_t absentSec = 90;       // 이 시간 동안 안 보이면 부재
  uint16_t minAwaySec = 300;     // 최소 외출 시간 (짧은 외출은 자동 열기 안 함)
  bool requireNewAddr = true;    // 재생 공격 방지: 귀가 시 외출 전과 다른 BLE 주소 요구
  uint16_t cooldownSec = 30;     // 문 열기 요청 간 최소 간격
  uint8_t unlockDelaySec = 0;    // 귀가 확정 뒤 문 열기까지 기다리는 시간 (엘리베이터에서 현관까지 걷는 시간)
  uint8_t activeFrom = 0;        // 자동 열기 허용 시간대 (시, 0~23)
  uint8_t activeTo = 24;         // (시, 1~24). 0~24 이면 항상
  bool keepWarm = true;          // 외출 중 SmartThings TLS 연결 미리 유지
  bool presFallback = false;     // SmartThings 위치 조회가 안 될 때 BLE 이탈 신호만으로 외출 판단 (기본: 외출로 안 바꿈)
  bool autoUpdate = false;       // 새벽 정기 재부팅 때(모두 집에 있을 때만) 새 펌웨어가 있으면 설치
  bool labelAsk = true;          // 귀가할 때마다 '일찍/정상/늦음' 버튼이 달린 알림 (명령 토픽이 있어야 버튼이 동작)
  bool requireStHome = true;     // 비컨 키 없는 폰(아이폰): 귀가 때 SmartThings 위치가 '집'으로 바뀐 뒤에만 열기 (재생 공격 방지, 늦게 열릴 수 있음)
};

struct Device {
  bool used = false;
  bool enabled = true;
  char name[40] = {0};  // UTF-8, 한글 약 12자
  uint8_t irk[16] = {0};  // 빅엔디언
  char idAddr[18] = {0};  // 페어링 때 받은 폰의 신원 주소 (수동 추가면 빈 값)
  char presId[40] = {0};  // SmartThings 폰 위치(재실) 기기 ID. 비우면 위치 확인 안 함
  bool hasBkey = false;   // 비컨 키가 있으면 귀가 판정에 앱 광고의 시간 코드가 맞아야 한다 (갤럭시 앱)
  uint8_t bkey[16] = {0};
};

struct StConf {
  String clientId, clientSecret, redirect;
  String deviceId, component, capability, command, args;
};

struct StTokens {
  String access, refresh;
  uint32_t expiresAt = 0;  // epoch. 0 = 모름
};

namespace Store {

void begin();

// ---- 파라미터 / 기기 (loop 태스크 전용) ----
Params& params();
void saveParams();
void paramsToJson(JsonObject o);
bool paramsFromJson(JsonObjectConst o, String& err);

Device* devices();  // MAX_DEVICES 크기 배열
int addDevice(const char* name, const uint8_t irkBE[16], const char* idAddr = "");  // 반환: 슬롯, 실패 -1. 같은 IRK면 갱신
bool updateDevice(int slot, const char* name, bool enabled);
bool setPresId(int slot, const char* id);  // 반환: 바뀌었으면 true
bool deleteDevice(int slot);
bool setBeaconKey(int slot, const uint8_t* key);  // nullptr = 해제
void saveDevices();

// ---- 여러 태스크에서 접근 (내부 잠금) ----
StConf getSt();
void setSt(const StConf& c);
StTokens getTokens();
void setTokens(const StTokens& t);
void clearTokens();

String wifiSsid();
String wifiPass();
void setWifi(const String& ssid, const String& pass);

String adminPass();
void setAdminPass(const String& p);

String ntfyUrl();
void setNtfyUrl(const String& u);
String lastIp();  // 마지막으로 알린 웹 UI 주소 (재부팅해도 같으면 다시 알리지 않음)
void setLastIp(const String& ip);
String ntfyToken();  // ntfy 접근 토큰 (tk_…). 알림·명령 토픽 요청에 Authorization: Bearer 로 붙인다
void setNtfyToken(const String& t);

String hbUrl();  // Heartbeat URL (비우면 끔)
void setHbUrl(const String& u);

String cmdUrl();  // ntfy 명령 토픽 URL (비우면 끔)
void setCmdUrl(const String& u);
String traceUrl();  // 귀가 기록 업로드 URL (Google Apps Script 웹 앱, 비우면 기기에만 저장)
void setTraceUrl(const String& u);

bool stTlsPinned();  // SmartThings 인증서 확인에 한 번이라도 성공했는가 (그 뒤로는 확인 강제)
void setStTlsPinned(bool v);

String cmdSince();  // 마지막으로 처리한 메시지 ID
void setCmdSince(const String& id);

// 백업/복원 (토큰 제외)
void exportJson(JsonDocument& doc);
bool importJson(JsonDocument& doc, String& err);

void factoryReset();

}  // namespace Store
