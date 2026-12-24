#include "Trace.h"
#include <FFat.h>
#include <WiFi.h>
#include <NetworkClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <esp_system.h>
#include <vector>
#include <algorithm>
#include "config.h"
#include "Store.h"
#include "Net.h"

// 주의: 이 파일에서는 Log::printf를 부르지 않는다 (Log가 Trace::addLog를 부르므로 되돌이 방지).
//       진단은 Serial로만 남기고, 업로드 결과는 Info로 웹 UI에 보인다.

namespace Trace {

static const char* DIR = "/t";
static const int QLEN = 64;
static const size_t CHUNK = 12 * 1024;          // 한 번에 올리는 크기 (줄 단위로 자름)
static const uint32_t UP_EVERY_MS = 15 * 60000;  // 쌓인 게 있으면 15분마다
static const uint32_t UP_RETRY_MS = 5 * 60000;   // 실패하면 5분 뒤
static const uint32_t KEEP_FREE = 1024 * 1024;   // 남은 공간이 이보다 작으면 오래된(올린) 파일부터 지움
static const uint32_t KEEP_DAYS = 30;            // 다 올린 파일은 이 날수가 지나면 기기에서 지움 (Drive에는 남음). 파일이 쌓이면 목록 조회가 느려진다
static const size_t HOLD_MAX = 200;              // 시간 동기 전 줄은 메모리에 들고 있다가 동기되면 제 날짜로 쓴다
static const uint32_t HOLD_MS = 15 * 60000;      // 부팅 후 이 시간까지 동기 안 되면 00000000 파일에 그냥 쓴다

static QueueHandle_t q = nullptr;
static SemaphoreHandle_t fsMtx = nullptr;  // 파일 접근
static SemaphoreHandle_t iMtx = nullptr;   // Info
static bool mounted = false;
static bool formattedFlag = false;
static char bootId[8] = "0000";
static volatile uint32_t seq = 0;
static volatile bool urgentFlag = false;
static uint32_t nextUpMs = 60000;  // 부팅 1분 뒤 첫 업로드
static Info I;

struct FsLock {
  FsLock() { xSemaphoreTake(fsMtx, portMAX_DELAY); }
  ~FsLock() { xSemaphoreGive(fsMtx); }
};
struct ILock {
  ILock() { xSemaphoreTake(iMtx, portMAX_DELAY); }
  ~ILock() { xSemaphoreGive(iMtx); }
};

static uint32_t epochNow() {
  time_t t = time(nullptr);
  return t > 1700000000 ? (uint32_t)t : 0;
}

// 기록 날짜 (현지 시각). 시간 동기 전이면 00000000
static void dayKey(uint32_t epoch, char out[9]) {
  if (!epoch) {
    strcpy(out, "00000000");
    return;
  }
  time_t t = epoch;
  struct tm tmv;
  localtime_r(&t, &tmv);
  strftime(out, 9, "%Y%m%d", &tmv);
}

static String pathOf(const String& day, const char* ext) { return String(DIR) + "/" + day + ext; }

static bool validDay(const String& d) {
  if (d.length() != 8) return false;
  for (size_t i = 0; i < 8; i++)
    if (!isdigit((uint8_t)d[i])) return false;
  return true;
}

// ---------------------------------------------------------------- 업로드 위치 (.off)

static uint32_t readOff(const String& day) {
  File f = FFat.open(pathOf(day, ".off"), FILE_READ);
  if (!f) return 0;
  String s = f.readString();
  f.close();
  return (uint32_t)s.toInt();
}

static void writeOff(const String& day, uint32_t off) {
  File f = FFat.open(pathOf(day, ".off"), FILE_WRITE);
  if (!f) return;
  f.print(off);
  f.close();
}

struct FileRec {
  String day;
  uint32_t size;
  uint32_t off;
};

// /t 안의 .jsonl 파일 (날짜순). fsMtx를 잡은 상태에서 부른다
static std::vector<FileRec> listFiles() {
  std::vector<FileRec> v;
  File dir = FFat.open(DIR);
  if (!dir || !dir.isDirectory()) return v;
  for (File f = dir.openNextFile(); f; f = dir.openNextFile()) {
    String n = f.name();
    int slash = n.lastIndexOf('/');
    if (slash >= 0) n = n.substring(slash + 1);
    if (n.endsWith(".jsonl")) {
      String day = n.substring(0, n.length() - 6);
      if (validDay(day)) v.push_back({day, (uint32_t)f.size(), 0});
    }
    f.close();
  }
  dir.close();
  std::sort(v.begin(), v.end(), [](const FileRec& a, const FileRec& b) { return a.day < b.day; });
  for (auto& r : v) r.off = readOff(r.day);
  return v;
}

// 공간이 모자라면 오래된 파일부터 지운다. 다 올린 파일을 먼저, 그래도 모자라면 안 올린 것도
static void ensureSpace() {
  if (FFat.totalBytes() - FFat.usedBytes() >= KEEP_FREE) return;
  auto v = listFiles();
  for (int pass = 0; pass < 2; pass++) {
    for (auto& r : v) {
      if (FFat.totalBytes() - FFat.usedBytes() >= KEEP_FREE) return;
      if (pass == 0 && r.off < r.size) continue;
      if (!FFat.exists(pathOf(r.day, ".jsonl"))) continue;
      FFat.remove(pathOf(r.day, ".jsonl"));
      FFat.remove(pathOf(r.day, ".off"));
      Serial.printf("[trace] 공간 부족 — %s 삭제%s\n", r.day.c_str(), pass ? " (업로드 전)" : "");
    }
  }
}

// 다 올린 파일 중 KEEP_DAYS 넘은 것을 지운다. fsMtx를 잡은 상태에서 부른다
static void pruneOld() {
  uint32_t ep = epochNow();
  if (!ep) return;
  char cut[9];
  dayKey(ep - KEEP_DAYS * 86400UL, cut);
  auto v = listFiles();
  for (auto& r : v) {
    if (strcmp(r.day.c_str(), cut) >= 0) break;  // 날짜순
    if (r.off < r.size) continue;                 // 아직 안 올림
    FFat.remove(pathOf(r.day, ".jsonl"));
    FFat.remove(pathOf(r.day, ".off"));
  }
}

// ---------------------------------------------------------------- 기록 태스크

static std::vector<char*> held;  // 시간 동기 전 줄 ("00000000\t{...}")

// 들고 있던 줄을 쓴다. 시간이 맞았으면 up(millis)으로 ts를 되짚어 제 날짜 파일로
static void flushHeld() {
  uint32_t ep = epochNow();
  uint32_t nowMs = millis();
  FsLock l;
  int n = 0;
  for (char* line : held) {
    String out;
    char day[9] = "00000000";
    if (ep) {
      JsonDocument d;
      if (!deserializeJson(d, line + 9)) {
        uint32_t up = d["up"] | nowMs;
        uint32_t ts = ep - (nowMs - up) / 1000;
        d["ts"] = ts;
        d["tsFix"] = 1;  // 나중에 계산한 시각
        dayKey(ts, day);
        serializeJson(d, out);
      }
    }
    if (out.isEmpty()) out = line + 9;
    File f = FFat.open(pathOf(day, ".jsonl"), FILE_APPEND);
    if (f) {
      f.write((const uint8_t*)out.c_str(), out.length());
      f.write('\n');
      f.close();
      n++;
    }
    free(line);
  }
  held.clear();
  ILock il;
  I.lines += n;
}

static void writerTask(void*) {
  char lastDay[9] = "";
  for (;;) {
    char* line = nullptr;
    BaseType_t got = xQueueReceive(q, &line, held.empty() ? portMAX_DELAY : pdMS_TO_TICKS(1000));
    if (!held.empty() && (epochNow() || held.size() >= HOLD_MAX || millis() > HOLD_MS)) flushHeld();
    if (got != pdTRUE || !line) continue;
    if (memcmp(line, "00000000", 8) == 0 && !epochNow() && held.size() < HOLD_MAX && millis() < HOLD_MS) {
      held.push_back(line);
      continue;
    }
    // 줄 앞 9바이트: "YYYYMMDD\t"
    char day[9];
    memcpy(day, line, 8);
    day[8] = 0;
    {
      FsLock l;
      if (strcmp(day, lastDay) != 0) {
        ensureSpace();  // 날이 바뀔 때만 확인 (매 줄 확인은 느림)
        pruneOld();
        strcpy(lastDay, day);
      }
      File f = FFat.open(pathOf(day, ".jsonl"), FILE_APPEND);
      int n = 0;
      // 큐에 쌓인 같은 날짜 줄은 한 번 열어서 같이 쓴다
      while (line) {
        if (f) {
          f.write((const uint8_t*)line + 9, strlen(line + 9));
          f.write('\n');
          n++;
        }
        free(line);
        line = nullptr;
        char* nx = nullptr;
        if (xQueuePeek(q, &nx, 0) == pdTRUE && nx && memcmp(nx, day, 8) == 0) xQueueReceive(q, &line, 0);
      }
      if (f) f.close();
      ILock il;
      I.lines += n;
    }
  }
}

void add(JsonDocument& d, bool urgent) {
  if (!q) return;
  uint32_t ep = epochNow();
  d["ts"] = ep;
  d["up"] = millis();
  d["boot"] = bootId;
  d["n"] = ++seq;
  size_t len = measureJson(d);
  if (len > 8000) return;
  char* buf = (char*)ps_malloc(len + 10);
  if (!buf) buf = (char*)malloc(len + 10);
  if (!buf) return;
  char day[9];
  dayKey(ep, day);
  memcpy(buf, day, 8);
  buf[8] = '\t';
  serializeJson(d, buf + 9, len + 1);
  if (xQueueSend(q, &buf, 0) != pdTRUE) {
    free(buf);
    ILock il;
    I.dropped++;
    return;
  }
  if (urgent) urgentFlag = true;
}

void addLog(const char* msg) {
  if (!q) return;
  JsonDocument d;
  d["ev"] = "log";
  d["m"] = msg;
  add(d);
}

// ---------------------------------------------------------------- 업로드

static void setUp(int code, const String& msg) {
  ILock il;
  I.upAtMs = millis();
  I.upCode = code;
  strlcpy(I.upMsg, msg.c_str(), sizeof(I.upMsg));
}

// 서버 응답 "ok 12345" / "need 12345" → 서버가 가진 바이트 수. 형식이 아니면 -1
static long parseHave(const String& body, bool& need) {
  String b = body;
  b.trim();
  need = b.startsWith("need ");
  if (!need && !b.startsWith("ok ")) return -1;
  return b.substring(b.indexOf(' ') + 1).toInt();
}

// 한 조각 POST. Apps Script는 302로 결과 페이지를 돌려주므로 Location을 GET해서 응답을 읽는다
static int postChunk(const String& url, const uint8_t* data, size_t len, String& resp) {
  NetworkClientSecure sc;
  sc.setInsecure();
  sc.setHandshakeTimeout(10);  // 기본 120초
  HTTPClient http;
  http.setConnectTimeout(8000);
  http.setTimeout(15000);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  const char* keys[] = {"Location"};
  http.collectHeaders(keys, 1);
  if (!http.begin(sc, url)) return -100;
  http.addHeader("Content-Type", "text/plain; charset=utf-8");
  int code = http.POST((uint8_t*)data, len);
  String loc = http.header("Location");
  if (code == 200) resp = http.getString();
  http.end();
  if ((code == 302 || code == 303) && loc.length()) {
    NetworkClientSecure sc2;
    sc2.setInsecure();
    sc2.setHandshakeTimeout(10);
    HTTPClient g;
    g.setConnectTimeout(8000);
    g.setTimeout(15000);
    g.setFollowRedirects(HTTPC_FORCE_FOLLOW_REDIRECTS);
    if (!g.begin(sc2, loc)) return -101;
    code = g.GET();
    if (code == 200) resp = g.getString();
    g.end();
  }
  return code;
}

static void doUpload(bool force) {
  String base = Store::traceUrl();
  if (base.isEmpty() || !mounted) return;
  base += base.indexOf('?') >= 0 ? "&" : "?";

  std::vector<FileRec> v;
  {
    FsLock l;
    v = listFiles();
  }
  uint8_t* buf = (uint8_t*)ps_malloc(CHUNK);
  if (!buf) buf = (uint8_t*)malloc(CHUNK);
  if (!buf) return setUp(-1, "메모리 부족");

  uint32_t sent = 0;
  int calls = 0;
  int code = 0;
  String msg = "올릴 것 없음";
  bool fail = false;
  bool paused = false;  // 올리는 사이 귀가 신호가 잡힘: 문 열기가 먼저이므로 나머지는 조용해진 뒤에
  for (auto& r : v) {
    while (r.off < r.size && calls < 24 && !fail) {
      if (!force && !Net::uploadOk()) {
        paused = true;
        break;
      }
      size_t n = 0;
      {
        FsLock l;
        File f = FFat.open(pathOf(r.day, ".jsonl"), FILE_READ);
        if (f && f.seek(r.off)) n = f.read(buf, min<size_t>(CHUNK, r.size - r.off));
        if (f) f.close();
      }
      // 줄 끝(\n)에서 자른다. 줄 하나가 CHUNK보다 길 일은 없다 (add에서 8000자 제한)
      while (n > 0 && buf[n - 1] != '\n') n--;
      if (n == 0) break;  // 아직 쓰는 중인 줄
      String url = base + "d=" + r.day + "&off=" + r.off;
      String resp;
      code = postChunk(url, buf, n, resp);
      if (code == HTTPC_ERROR_CONNECTION_REFUSED && Net::releaseTls()) code = postChunk(url, buf, n, resp);  // 메모리 부족이면 ST 연결을 닫고 한 번 더
      calls++;
      bool need;
      long have = code == 200 ? parseHave(resp, need) : -1;
      if (have > (long)r.size) {
        // 서버가 이 파일보다 더 많이 가짐: 기기 쪽 파일이 새로 만들어진 경우(FATFS 재포맷, 시간 미동기 00000000 파일 등).
        // 실패로 두면 이 파일에서 매번 멈춰 뒤 날짜까지 영영 못 올리므로, 이 파일은 다 올린 것으로 치고 넘어간다
        Serial.printf("[trace] %s 서버(%ld)가 기기(%lu)보다 큼 — 건너뜀\n", r.day.c_str(), have, (unsigned long)r.size);
        r.off = r.size;
        FsLock l;
        writeOff(r.day, r.off);
        break;
      }
      if (have < 0) {
        fail = true;
        msg = code == 200 ? "응답 형식 오류: " + resp.substring(0, 30) : "HTTP " + String(code);
        break;
      }
      if (!need) sent += n;
      r.off = (uint32_t)have;  // need: 서버가 가진 위치부터 다시
      FsLock l;
      writeOff(r.day, r.off);
    }
    if (fail || paused || calls >= 24) break;
  }
  free(buf);
  if (paused) msg = "올림 " + String(sent / 1024.0f, 1) + "KB, 나머지는 잠시 뒤";
  else if (!fail) msg = sent ? "올림 " + String(sent / 1024.0f, 1) + "KB" : String("올릴 것 없음");
  setUp(code, msg);
  nextUpMs = millis() + (fail ? UP_RETRY_MS : paused ? 0 : UP_EVERY_MS);
  if (!fail && !paused) urgentFlag = false;
}

void uploadLoop(bool force) {
  if (!mounted || !WiFi.isConnected()) return;
  if (!force && !urgentFlag && (int32_t)(millis() - nextUpMs) < 0) return;
  if (!force && urgentFlag && (int32_t)(millis() - nextUpMs) < 0 && I.upCode != 0 && I.upCode != 200 &&
      millis() - I.upAtMs < UP_RETRY_MS)
    return;  // 실패 직후엔 급한 것도 잠깐 기다린다
  if (Store::traceUrl().isEmpty()) {
    nextUpMs = millis() + UP_EVERY_MS;
    return;
  }
  doUpload(force);
}

// ---------------------------------------------------------------- 조회

bool formatted() { return formattedFlag; }

Info info() {
  Info o;
  {
    ILock il;
    o = I;
  }
  o.mounted = mounted;
  if (!mounted) return o;
  // 파일 목록 훑기는 느리므로 30초에 한 번만 (웹 UI가 2초마다 상태를 읽는다)
  static uint32_t atMs = 0, files = 0, pend = 0, usedKB = 0, totalKB = 0;
  if (!atMs || millis() - atMs > 30000) {
    FsLock l;
    totalKB = FFat.totalBytes() / 1024;
    usedKB = FFat.usedBytes() / 1024;
    auto v = listFiles();
    files = v.size();
    pend = 0;
    for (auto& r : v)
      if (r.size > r.off) pend += r.size - r.off;
    atMs = millis();
  }
  o.totalKB = totalKB;
  o.usedKB = usedKB;
  o.files = files;
  o.pendingBytes = pend;
  return o;
}

void listJson(JsonArray a) {
  if (!mounted) return;
  FsLock l;
  auto v = listFiles();
  for (auto it = v.rbegin(); it != v.rend(); ++it) {
    JsonObject o = a.add<JsonObject>();
    o["d"] = it->day;
    o["size"] = it->size;
    o["up"] = it->off;
  }
}

bool open(const String& day, File& f) {
  if (!mounted || !validDay(day)) return false;
  FsLock l;
  f = FFat.open(pathOf(day, ".jsonl"), FILE_READ);
  return (bool)f;
}

// 재부팅 직전(ESP.restart → esp_restart가 부른다): 쌓인 줄을 다 쓰고 파일시스템을 닫는다.
// 쓰는 도중 재시작되면 줄이 깨지거나 쓰레기 바이트가 남는다 (1.0.13 업데이트 때 실제로 생김)
static void onShutdown() {
  if (!mounted || !q) return;
  uint32_t t0 = millis();
  while (uxQueueMessagesWaiting(q) && millis() - t0 < 1500) vTaskDelay(pdMS_TO_TICKS(20));  // 기록 태스크(우선순위 0)가 비우게
  if (xSemaphoreTake(fsMtx, pdMS_TO_TICKS(1500)) != pdTRUE) return;  // 쓰는 중이면 끝날 때까지
  FFat.end();
  mounted = false;  // 잠금은 풀지 않는다: 재시작까지 아무도 파일을 열지 않게
}

void begin() {
  memset(&I, 0, sizeof(I));
  fsMtx = xSemaphoreCreateMutex();
  iMtx = xSemaphoreCreateMutex();
  // 파티션(ffat)이 비어 있거나 처음이면 포맷한다. 파티션 표가 다르면 실패하고 기록만 끈다
  mounted = FFat.begin(false);
  if (!mounted) {
    // 처음이거나 정전 중 쓰기로 깨짐 → 포맷 (기기에 남은 기록은 사라진다. 알림으로 알린다)
    formattedFlag = true;
    mounted = FFat.begin(true);
  }
  if (!mounted) {
    Serial.println("[trace] FATFS 마운트 실패 — 기록 끔 (Partition Scheme 확인)");
    return;
  }
  if (!FFat.exists(DIR)) FFat.mkdir(DIR);
  snprintf(bootId, sizeof(bootId), "%04x", (unsigned)(esp_random() & 0xFFFF));
  q = xQueueCreate(QLEN, sizeof(char*));
  // 우선순위 0: BLE 처리·웹·네트워크보다 뒤에서 천천히 쓴다
  xTaskCreatePinnedToCore(writerTask, "trace", 6144, nullptr, 0, nullptr, 1);
  esp_register_shutdown_handler(onShutdown);
}

}  // namespace Trace
