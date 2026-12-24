#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <FS.h>

// 귀가 기록: 내장 FATFS에 하루 한 파일(JSON Lines)로 남기고, 설정한 URL(Google Apps Script)로 올린다.
//   /t/YYYYMMDD.jsonl  한 줄 = 이벤트 하나 {"ev":..., "ts":epoch, "up":ms, "boot":"..", "n":순번, ...}
//   /t/YYYYMMDD.off    업로드한 바이트 수
// add()는 어느 태스크에서나 부를 수 있다 (줄을 큐에 넣고 기록 태스크가 파일에 쓴다).
// upload()는 net 태스크에서만 부른다.
namespace Trace {

struct Info {
  bool mounted;
  uint32_t files;
  uint32_t usedKB, totalKB;
  uint32_t pendingBytes;  // 아직 올리지 않은 바이트 (URL이 있을 때만 의미)
  uint32_t lines;         // 이번 부팅에 쓴 줄 수
  uint32_t dropped;       // 큐가 차서 버린 줄 수
  uint32_t upAtMs;        // 마지막 업로드 시도 (millis, 0 = 없음)
  int upCode;             // 마지막 HTTP 코드
  char upMsg[64];         // 마지막 업로드 결과
};

void begin();

// d에 "ev"를 넣어 넘긴다. ts·up·boot·n 필드를 붙여 오늘 파일에 한 줄로 쓴다.
// urgent: 실패처럼 빨리 올려야 하는 기록 (다음 주기를 기다리지 않고, Net::uploadOk()가 되는 대로 업로드)
void add(JsonDocument& d, bool urgent = false);
void addLog(const char* msg);  // Log::printf 한 줄 복사

// net 태스크에서 주기적으로 호출. force면 주기와 관계없이 지금 올린다
void uploadLoop(bool force = false);

Info info();
bool formatted();  // 이번 부팅에 FATFS를 새로 포맷했는가 (처음 또는 깨짐)
void listJson(JsonArray a);               // [{d:"20261213", size, up}]
bool open(const String& day, File& f);    // 웹 UI 다운로드용 (읽기)

}  // namespace Trace
