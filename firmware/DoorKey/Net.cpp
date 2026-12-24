#include "Net.h"
#include <WiFi.h>
#include <NetworkClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <base64.h>
#include <time.h>
#include <sys/time.h>
#include "mbedtls/x509.h"
#include "Log.h"
#include "StRoots.h"
#include "Ota.h"
#include "Store.h"
#include "Trace.h"

namespace Net {

enum class JobType : uint8_t { Unlock, TestUnlock, Exchange, Refresh, Check, Notify, TestNotify, UpdCheck, UpdInstall, Presence, Heartbeat, CmdPoll, NotifyLabel, TraceUpload };

struct Job {
  JobType type;
  int8_t slot;     // Presence: 기기 슬롯
  uint16_t gen;    // Presence: 요청 당시 세대 (도중에 ID가 바뀌면 결과 버림)
  uint32_t detectMs;
  char who[40];
  char text[200];
  char link[48];   // Notify: 알림을 누르면 열 URL
};

static const char* API_HOST = "api.smartthings.com";

static QueueHandle_t q = nullptr;
static SemaphoreHandle_t sMtx = nullptr;
static Status S;
static volatile bool anyAway = false;
static volatile uint32_t arrBusyMs = 0;  // 외출 중인 폰의 신호가 잡혔거나 귀가 처리 중이던 마지막 시각
static const uint32_t AWAY_UPLOAD_QUIET_MS = 120000;  // 외출 중에는 이만큼 조용해야 귀가 기록을 올린다 (뒤따라오는 사람 고려)
static volatile uint32_t loopAliveMs = 0;
static volatile uint32_t netAliveMs = 0;  // net 태스크가 마지막으로 돈 시각  // loop 태스크(BLE 판정·웹)가 마지막으로 돈 시각

static NetworkClientSecure* api = nullptr;  // SmartThings 전용, 연결을 재사용한다

// TLS 한 연결에 내부 RAM 40KB 이상이 연속으로 필요하다. 오래 켜 두면 조각나서 두 번째 연결을 못 여는 일이 생긴다(HTTP -1).
// 그때 유지 중인 SmartThings 연결을 닫는다. 외출 중이면 warmLoop가 30초 안에 다시 연다
bool releaseTls() {
  if (!api || !api->connected()) return false;
  api->stop();
  return true;
}

static uint32_t nextRefreshMs = 15000;  // 부팅 15초 뒤 첫 갱신
static uint32_t refreshBackoffMs = 60000;

// SmartThings 호출에 쓰는 HTTPClient. 호출마다 새로 만들면 소멸자와 begin()이 연결을 끊어 매번 TLS를 새로 맺으므로 하나를 계속 쓴다
// (net 태스크 전용)
static HTTPClient* apiHttp = nullptr;
static uint32_t apiUsedMs = 0;      // 이 연결로 마지막으로 응답을 받았거나 새로 연결한 시각
static bool apiReused = false;      // 마지막 호출이 열려 있던 연결을 그대로 썼는가 (기록용)
static const uint32_t API_IDLE_MAX_MS = 120000;     // 이보다 오래 쉰 연결은 조용히 끊겼을 수 있어 쓰지 않는다
static const uint32_t API_WARM_REFRESH_MS = 110000; // 그 전에 미리 새로 연결
static const uint16_t API_REUSE_TIMEOUT_MS = 5000;  // 쉬던 연결로 보낸 요청의 응답 대기. 넘으면 새 연결로 다시

// 귀가 직전 신호를 받은 뒤 이 시간 동안 heartbeat·명령 확인 등 다른 연결을 미룬다 (문 열기가 그 뒤에서 기다리지 않게)
static const uint32_t PREP_MS = 20000;
static volatile uint32_t prepMs = 0;  // 0 = 없음
static bool prepActive() {
  uint32_t p = prepMs;
  return p && millis() - p < PREP_MS;
}

static bool warmWas = false;
static uint32_t warmSinceMs = 0, lastWarmTryMs = 0, warmLifeN = 0;
static uint64_t warmLifeSum = 0;
static bool warmFailLogged = false;

// 폰 위치 조회 결과 (sMtx로 보호)
static Pres PR[MAX_DEVICES];
static uint16_t presGen[MAX_DEVICES];
static volatile bool presBusy[MAX_DEVICES];

struct SLock {
  SLock() { xSemaphoreTake(sMtx, portMAX_DELAY); }
  ~SLock() { xSemaphoreGive(sMtx); }
};

static uint32_t epochNow() {
  time_t t = time(nullptr);
  return t > 1700000000 ? (uint32_t)t : 0;
}

static String enc(const String& s) {
  static const char* hex = "0123456789ABCDEF";
  String o;
  o.reserve(s.length() * 3);
  for (size_t i = 0; i < s.length(); i++) {
    uint8_t c = (uint8_t)s[i];
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      o += (char)c;
    } else {
      o += '%';
      o += hex[c >> 4];
      o += hex[c & 15];
    }
  }
  return o;
}

static void setError(const String& e) {
  SLock l;
  strlcpy(S.lastError, e.c_str(), sizeof(S.lastError));
  Log::utf8Fix(S.lastError);
}

// ---------------------------------------------------------------- HTTP

// ---------------------------------------------------------------- SmartThings TLS 인증서 확인

static void sendNotify(const char* msg, const char* click);
//
// 토큰·client secret이 오가므로 인증서를 확인한다 (가로채면 언제든 문을 열 수 있게 됨).
// 실제 인증서 체인을 미리 확인할 수 없어, 확인에 한 번 성공하기 전까지는 실패하면 확인 없이 연결한다 (기존 동작).
// 한 번 성공하면 저장해 두고 그 뒤로는 확인을 강제한다.

static void tlsVerified() {
  bool first;
  {
    SLock l;
    first = !S.tlsPinned;
    S.tlsPinned = true;
    S.tlsFailed = false;
  }
  if (first) {
    Store::setStTlsPinned(true);
    Log::printf("SmartThings 인증서 확인 성공 — 앞으로 확인을 강제합니다");
  }
}

// 연결 실패 뒤 호출. 인증서 확인 실패였고 확인 없이 다시 시도해도 되면 true
static bool tlsFailRetryInsecure() {
  char eb[8];
  if (api->lastError(eb, sizeof(eb)) != MBEDTLS_ERR_X509_CERT_VERIFY_FAILED) return false;
  bool pinned, notify = false;
  {
    SLock l;
    pinned = S.tlsPinned;
    if (pinned && !S.tlsFailed) notify = true;
    if (pinned) S.tlsFailed = true;
    else S.tlsInsecure = true;
  }
  if (pinned) {
    if (notify) {
      Log::printf("SmartThings 인증서 확인 실패 — 연결 거부 (가로채기 의심 또는 인증서 변경)");
      sendNotify("SmartThings 인증서 확인 실패 — 문 열기를 막았습니다. 네트워크 가로채기이거나 SmartThings 인증서가 바뀐 것입니다. 웹 UI 상태를 확인하세요.", nullptr);
    }
    return false;
  }
  Log::printf("SmartThings 인증서를 내장 목록으로 확인 못 함 — 이번 부팅은 확인 없이 연결");
  api->stop();
  api->setInsecure();
  return true;
}

static bool tlsInsecureNow() {
  SLock l;
  return S.tlsInsecure;
}

// ---------------------------------------------------------------- 호출 한도 (402·429)
//
// SmartThings는 계정별 API 호출 한도를 넘으면 402(PaymentRequiredError), 짧은 시간에 몰리면 429를 준다.
// 이때 계속 부르면 소용없고 한도만 더 쓰므로 일정 시간 주기 호출(위치·잠금 상태 조회)을 멈춘다.
// 문 열기·연결 확인은 사람이 기다리는 일이라 멈추지 않는다
static const uint32_t BLOCK_402_MS = 3600000UL;  // 1시간
static const uint32_t BLOCK_429_MS = 120000UL;   // 2분
static uint32_t blockUntilMs = 0;  // 0 = 안 멈춤
static int blockCode = 0;
static bool blockEpisode = false;  // 한도 초과 알림을 이미 보냄 (성공 응답이 오면 끝)
static int callDay = -1;           // 호출 수를 세는 날 (tm_yday, -1 = 시각 모름)

// SmartThings 오류 응답에서 사람이 읽을 부분만: {"error":{"code":..,"message":..}} → "code: message"
static String errText(const String& resp, size_t maxLen) {
  JsonDocument doc;
  String out;
  if (!deserializeJson(doc, resp)) {
    JsonVariant e = doc["error"].is<JsonObject>() ? doc["error"].as<JsonVariant>() : doc.as<JsonVariant>();
    const char* c = e["code"] | "";
    const char* m = e["message"] | "";
    if (*c) out = c;
    if (*m) out += (out.length() ? ": " : "") + String(m);
  }
  if (!out.length()) out = resp;
  if (out.length() > maxLen) out = out.substring(0, maxLen);
  return out;
}

static void countCall() {
  time_t t = time(nullptr);
  struct tm lt;
  int day = t > 1700000000 && localtime_r(&t, &lt) ? lt.tm_yday : -1;
  uint32_t yesterday = 0;
  bool roll = false;
  {
    SLock l;
    if (day >= 0 && callDay >= 0 && day != callDay) {
      yesterday = S.stCallsToday;
      S.stCallsYday = yesterday;
      S.stCallsToday = 0;
      roll = true;
    }
    if (day >= 0) callDay = day;
    S.stCallsToday++;
  }
  if (roll) {
    JsonDocument tr;
    tr["ev"] = "stcalls";
    tr["calls"] = yesterday;  // 전날 SmartThings API 호출 수 ("n"은 Trace 순번이 덮어쓰므로 다른 이름)
    Trace::add(tr);
    Log::printf("SmartThings API 호출 어제 %lu회", (unsigned long)yesterday);
  }
}

static void noteApiResult(const String& path, int code, const String& resp) {
  if (path.startsWith("/oauth")) return;
  if (code >= 200 && code < 300) {
    bool ended;
    {
      SLock l;
      ended = blockEpisode;
      blockEpisode = false;
      blockUntilMs = 0;
      S.blockSec = 0;
    }
    if (ended) Log::printf("SmartThings 호출 다시 됨");
    return;
  }
  if (code != 402 && code != 429) return;
  uint32_t ms = code == 402 ? BLOCK_402_MS : BLOCK_429_MS;
  bool first;
  {
    SLock l;
    blockUntilMs = (millis() + ms) | 1;
    blockCode = code;
    first = !blockEpisode;
    blockEpisode = true;
    strlcpy(S.blockMsg, errText(resp, sizeof(S.blockMsg) - 1).c_str(), sizeof(S.blockMsg));
    Log::utf8Fix(S.blockMsg);
  }
  String msg = errText(resp, 200);
  Log::printf("SmartThings HTTP %d — %lu분 동안 주기 조회 멈춤: %.200s", code, (unsigned long)(ms / 60000), msg.c_str());
  if (first) {
    JsonDocument tr;
    tr["ev"] = "stblock";
    tr["code"] = code;
    tr["resp"] = resp.substring(0, 300);
    Trace::add(tr, true);
    if (code == 402) {
      char m[240];
      snprintf(m, sizeof(m), "SmartThings API 호출 한도 초과 (HTTP 402) — 문 열기가 안 됩니다. 비밀번호·열쇠를 쓰세요. %.120s", msg.c_str());
      sendNotify(m, nullptr);
    }
  }
}

uint32_t stBlockedSec() {
  SLock l;
  if (!blockUntilMs) return 0;
  int32_t left = (int32_t)(blockUntilMs - millis());
  if (left <= 0) {
    blockUntilMs = 0;
    S.blockSec = 0;
    return 0;
  }
  S.blockSec = left / 1000 + 1;
  S.blockCode = blockCode;
  return S.blockSec;
}

// SmartThings API 호출. 유지 중인 TLS 연결이 있으면 그대로 쓴다.
static int apiRequest(const char* method, const String& path, const String& body, const char* ctype,
                      const String& auth, String& resp, bool retry = true) {
  uint32_t t0 = millis();
  HTTPClient& http = *apiHttp;
  // 오래 쉰 연결은 버린다. 토큰 요청은 응답을 놓치고 다시 보내면 안 되므로 늘 새 연결로 보낸다
  if (api->connected() && (path.startsWith("/oauth") || millis() - apiUsedMs > API_IDLE_MAX_MS)) api->stop();
  bool reused = api->connected();
  apiReused = reused;
  http.setReuse(true);
  http.setConnectTimeout(5000);
  if (!http.begin(*api, String("https://") + API_HOST + path)) return -100;
  http.setTimeout(reused ? API_REUSE_TIMEOUT_MS : 8000);
  if (auth.length()) http.addHeader("Authorization", auth);
  if (ctype) http.addHeader("Content-Type", ctype);
  http.addHeader("Accept", "application/json");
  countCall();
  int code = http.sendRequest(method, (uint8_t*)body.c_str(), body.length());
  if (code > 0) {
    resp = http.getString();
    apiUsedMs = millis();
  } else {
    resp = HTTPClient::errorToString(code);
  }
  http.end();
  if (code > 0) noteApiResult(path, code, resp);
  if (code > 0 && !tlsInsecureNow()) tlsVerified();
  if (code <= 0 && tlsFailRetryInsecure()) return apiRequest(method, path, body, ctype, auth, resp, false);
  if (code <= 0 && (reused || (retry && millis() - t0 < 3000))) {
    // 쉬던 연결이 끊겨 있던 경우 → 새로 연결해서 한 번 더 (새 연결이므로 되풀이되지 않는다).
    // 새 연결에서 연결·응답 타임아웃으로 오래 걸린 실패는 다시 해도 같은 만큼 늦어지므로 하지 않는다
    api->stop();
    return apiRequest(method, path, body, ctype, auth, resp, false);
  }
  return code;
}

// ---------------------------------------------------------------- OAuth

static void scheduleRefresh(uint32_t expiresIn) {
  // 만료 시간의 절반 뒤 갱신 (30분 ~ 12시간 사이로 제한)
  uint32_t sec = expiresIn / 2;
  if (sec < 1800) sec = 1800;
  if (sec > 43200) sec = 43200;
  nextRefreshMs = millis() + sec * 1000UL;
  if (!nextRefreshMs) nextRefreshMs = 1;
}

static int tokenRequest(const String& form, const String& oldRefresh, String& err) {
  StConf c = Store::getSt();
  if (c.clientId.isEmpty() || c.clientSecret.isEmpty()) {
    err = "Client ID/Secret 미설정";
    return -1;
  }
  String resp;
  int code = apiRequest("POST", "/oauth/token", form, "application/x-www-form-urlencoded",
                        "Basic " + base64::encode(c.clientId + ":" + c.clientSecret), resp);
  if (code != 200) {
    err = "HTTP " + String(code) + " " + resp.substring(0, 100);
    return code;
  }
  JsonDocument doc;
  if (deserializeJson(doc, resp)) {
    err = "토큰 응답 파싱 실패";
    return -2;
  }
  StTokens t;
  t.access = doc["access_token"] | "";
  t.refresh = doc["refresh_token"] | oldRefresh.c_str();
  uint32_t expiresIn = doc["expires_in"] | 86400;
  uint32_t now = epochNow();
  t.expiresAt = now ? now + expiresIn : 0;
  if (t.access.isEmpty()) {
    err = "access_token 없음";
    return -3;
  }
  Store::setTokens(t);  // 새 리프레시 토큰은 즉시 저장
  scheduleRefresh(expiresIn);
  {
    SLock l;
    S.hasToken = true;
    S.authBroken = false;
    S.expiresAt = t.expiresAt;
    S.lastRefreshMs = millis();
    S.lastRefreshCode = 200;
  }
  refreshBackoffMs = 60000;
  return 200;
}

static void sendNotify(const char* msg, const char* click = nullptr);

static bool refreshTokens(const char* why) {
  StTokens t = Store::getTokens();
  StConf c = Store::getSt();
  if (t.refresh.isEmpty()) return false;
  String form = "grant_type=refresh_token&client_id=" + enc(c.clientId) + "&client_secret=" + enc(c.clientSecret) +
                "&refresh_token=" + enc(t.refresh);
  String err;
  int code = tokenRequest(form, t.refresh, err);
  if (code == 200) {
    Log::printf("SmartThings 토큰 갱신 (%s)", why);
    return true;
  }
  {
    SLock l;
    S.lastRefreshCode = code;
  }
  setError("토큰 갱신 실패: " + err);
  Log::printf("토큰 갱신 실패 (%s): %s", why, err.c_str());
  if (code == 400 || code == 401) {
    // 리프레시 토큰 만료/무효 → 사람이 다시 인증해야 한다
    bool first;
    {
      SLock l;
      first = !S.authBroken;
      S.authBroken = true;
    }
    nextRefreshMs = 0;
    if (first) sendNotify("SmartThings 인증이 만료됐습니다. 웹 UI에서 다시 인증하세요.");
  } else {
    nextRefreshMs = millis() + refreshBackoffMs;
    if (!nextRefreshMs) nextRefreshMs = 1;
    refreshBackoffMs = min<uint32_t>(refreshBackoffMs * 2, 30 * 60000UL);
  }
  return false;
}

static void doExchange(const char* input) {
  // 코드만 붙여넣거나, 리다이렉트된 전체 URL/JSON을 붙여넣어도 된다
  String in = input;
  String code = in;
  if (in.indexOf("code=") >= 0) {
    code = in.substring(in.indexOf("code=") + 5);
  } else if (in.indexOf("\"code\"") >= 0) {
    int q1 = in.indexOf('"', in.indexOf(':', in.indexOf("\"code\"")) + 1);
    int q2 = in.indexOf('"', q1 + 1);
    if (q1 > 0 && q2 > q1) code = in.substring(q1 + 1, q2);
  }
  int amp = code.indexOf('&');
  if (amp >= 0) code = code.substring(0, amp);
  code.trim();
  if (code.isEmpty()) {
    setError("인증 코드가 비어 있습니다");
    return;
  }
  StConf c = Store::getSt();
  String form = "grant_type=authorization_code&code=" + enc(code) + "&redirect_uri=" + enc(c.redirect) +
                "&client_id=" + enc(c.clientId) + "&client_secret=" + enc(c.clientSecret);
  String err;
  int rc = tokenRequest(form, "", err);
  if (rc == 200) {
    Log::printf("SmartThings 인증 완료");
    setError("");
  } else {
    setError("인증 실패: " + err);
    Log::printf("SmartThings 인증 실패: %s", err.c_str());
  }
}

// ---------------------------------------------------------------- 명령

static String buildCommand(const StConf& c) {
  JsonDocument doc;
  JsonObject cmd = doc["commands"].to<JsonArray>().add<JsonObject>();
  cmd["component"] = c.component;
  cmd["capability"] = c.capability;
  cmd["command"] = c.command;
  JsonDocument args;
  if (!deserializeJson(args, c.args) && args.is<JsonArray>()) {
    cmd["arguments"] = args.as<JsonArray>();
  } else {
    cmd["arguments"].to<JsonArray>();
  }
  String body;
  serializeJson(doc, body);
  return body;
}

// ---------------------------------------------------------------- 도어락 상태 (귀가 기록용)

struct LockPoll {
  char val[24] = "";
  int32_t changeMs = -1;  // 요청 시작 → 값이 바뀐 것을 처음 본 조회 (-1 = 못 봄)
  uint32_t ts = 0;        // 마지막으로 읽은 값의 SmartThings 시각 (epoch)
  int32_t atMs = -1;      // 요청 시작 → SmartThings가 기록한 열림 시각 (-1 = 모름). 조회 간격과 무관한 실제 시각
};

static uint32_t parseIso(const char* s);

// "2026-10-07T05:12:33.123Z" → epoch ms. 실패하면 0
static int64_t parseIsoMs(const char* s) {
  uint32_t e = parseIso(s);
  if (!e) return 0;
  int ms = 0;
  const char* d = s ? strchr(s, '.') : nullptr;
  if (d) {
    int k = 0;
    for (d++; isdigit((uint8_t)*d) && k < 3; d++, k++) ms = ms * 10 + (*d - '0');
    while (k++ < 3) ms *= 10;
  }
  return (int64_t)e * 1000 + ms;
}

static int64_t epochMsNow() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return tv.tv_sec > 1700000000 ? (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000 : 0;
}

// 도어락 잠금 상태를 읽을 위치. 기기 전체 상태(/status)에서 한 번 찾아 기억한다.
// 명령용 커스텀 capability(예: xxx.lock)는 상태 값이 비어 있고, 표준 lock capability가 없는 기기는 422를 준다 (1.0.15까지 매번 실패)
static String lockKey;   // 찾을 때의 deviceId/component/capability (설정이 바뀌면 다시 찾음)
static String lockComp, lockCap, lockAttr;
static uint32_t lockMissMs = 0;  // 못 찾은 시각 (1시간 동안 다시 안 찾음)

static bool lockish(const char* attr, JsonVariant v) {
  if (!v.is<const char*>()) return false;
  const char* s = v.as<const char*>();
  if (!strcmp(s, "locked") || !strncmp(s, "unlocked", 8)) return true;
  String a = attr;
  a.toLowerCase();
  return a.indexOf("lock") >= 0;
}

// 우선순위: 표준 lock.lock > 명령용 capability > 그 밖에 locked/unlocked 값이나 이름에 lock이 든 속성. 같은 component면 가산
static int findLock(const StConf& c, const String& auth, JsonArray out) {
  String resp;
  int code = apiRequest("GET", "/v1/devices/" + c.deviceId + "/status", "", nullptr, auth, resp);
  JsonArray row = out.add<JsonArray>();
  row.add("find");
  row.add(code);
  if (code != 200) return code;
  JsonDocument doc;
  if (deserializeJson(doc, resp)) {
    row.add("json");
    return -2;
  }
  int best = 0;
  String seen;  // 못 찾았을 때 어떤 값들이 있는지 남긴다 (형식 확인용)
  for (JsonPair comp : doc["components"].as<JsonObject>()) {
    for (JsonPair cap : comp.value().as<JsonObject>()) {
      for (JsonPair at : cap.value().as<JsonObject>()) {
        JsonVariant v = at.value()["value"];
        if (!v.isNull() && seen.length() < 160) {
          seen += cap.key().c_str();
          seen += '.';
          seen += at.key().c_str();
          seen += '=';
          seen += v.as<String>().substring(0, 12);
          seen += ' ';
        }
        if (!lockish(at.key().c_str(), v)) continue;
        int sc = !strcmp(cap.key().c_str(), "lock") && !strcmp(at.key().c_str(), "lock") ? 6
                 : c.capability == cap.key().c_str()                                    ? 4
                                                                                        : 2;
        if (c.component == comp.key().c_str()) sc++;
        if (sc > best) {
          best = sc;
          lockComp = comp.key().c_str();
          lockCap = cap.key().c_str();
          lockAttr = at.key().c_str();
        }
      }
    }
  }
  if (!best) {
    row.add("none");
    row.add(seen);
    Log::printf("도어락 잠금 상태 속성을 못 찾음: %.120s", seen.c_str());
    return -3;
  }
  row.add(lockComp + "/" + lockCap + "." + lockAttr);
  Log::printf("도어락 잠금 상태: %s/%s.%s", lockComp.c_str(), lockCap.c_str(), lockAttr.c_str());
  return 200;
}

// 다른 사람 문 열기가 기다리면 상태 조회를 그만둔다 (다른 작업은 잠깐 기다리게 둔다)
static bool unlockWaiting() {
  Job n;
  return xQueuePeek(q, &n, 0) == pdTRUE && (n.type == JobType::Unlock || n.type == JobType::TestUnlock);
}

// 문 열기 성공 뒤 잠금 상태를 읽어 실제로 열린 시각을 잰다.
// 호출 한도를 아끼려고 바로·2초·5초·10초 뒤 네 번만 읽는다. 열림 값의 SmartThings 시각(timestamp)이 요청 뒤면 그 시각을 실제 열림으로 본다
static const uint16_t LOCK_POLL_GAP_MS[] = {0, 2000, 3000, 5000};
static void pollLock(const StConf& c, uint32_t t0, int64_t reqEpochMs, LockPoll& lp, JsonArray out) {
  String auth = "Bearer " + Store::getTokens().access;
  String key = c.deviceId + "/" + c.component + "/" + c.capability;
  if (lockKey != key) {
    if (lockMissMs && millis() - lockMissMs < 3600000UL) return;
    int code = findLock(c, auth, out);
    if (code != 200) {
      if (code != 401 && code > 0) lockMissMs = millis() ? millis() : 1;
      return;
    }
    lockKey = key;
    lockMissMs = 0;
  }
  String path = "/v1/devices/" + c.deviceId + "/components/" + lockComp + "/capabilities/" + lockCap + "/status";
  String first;
  int fails = 0;
  for (int i = 0; i < (int)(sizeof(LOCK_POLL_GAP_MS) / sizeof(LOCK_POLL_GAP_MS[0])) && millis() - t0 < 30000; i++) {
    if (i) vTaskDelay(pdMS_TO_TICKS(LOCK_POLL_GAP_MS[i]));
    netAliveMs = millis();
    if (unlockWaiting() || stBlockedSec()) break;
    String resp;
    int code = apiRequest("GET", path, "", nullptr, auth, resp);
    JsonArray row = out.add<JsonArray>();
    row.add(millis() - t0);
    JsonDocument doc;
    char vb[24] = "";
    const char* v = nullptr;
    if (code == 200 && !deserializeJson(doc, resp)) {
      JsonVariant jv = doc[lockAttr]["value"];
      if (!jv.isNull()) {
        strlcpy(vb, jv.as<String>().c_str(), sizeof(vb));
        v = vb;
      }
    }
    if (!v) {
      row.add(code);
      if (code == 200) row.add(resp.substring(0, 60));
      if (code == 404 || code == 422) lockKey = "";  // 위치가 바뀜 → 다음에 다시 찾음
      if (code == 404 || code == 422 || ++fails >= 3) break;
      continue;
    }
    int64_t tsMs = parseIsoMs(doc[lockAttr]["timestamp"] | "");
    row.add(v);
    row.add(tsMs ? (int32_t)(tsMs - reqEpochMs) : 0);  // 요청 시작 기준 값의 시각 (ms)
    strlcpy(lp.val, v, sizeof(lp.val));
    lp.ts = (uint32_t)(tsMs / 1000);
    bool unlocked = !strncmp(v, "unlocked", 8);
    bool fresh = tsMs && reqEpochMs && tsMs >= reqEpochMs - 2000;  // 시계 차이 2초 허용
    if (i == 0) first = v;
    bool changed = i > 0 && first != v;
    if ((unlocked && fresh) || changed) {
      if (i > 0) lp.changeMs = (int32_t)(millis() - t0);
      if (fresh) lp.atMs = (int32_t)(tsMs - reqEpochMs);
      break;
    }
  }
}

static void doUnlock(const Job& j) {
  StConf c = Store::getSt();
  StTokens t = Store::getTokens();
  uint32_t t0 = millis();
  int64_t reqEpochMs = epochMsNow();
  int code;
  String resp;
  if (t.access.isEmpty()) {
    code = -1;
    resp = "토큰 없음 (SmartThings 인증 필요)";
  } else {
    String body = buildCommand(c);
    String path = "/v1/devices/" + c.deviceId + "/commands";
    code = apiRequest("POST", path, body, "application/json", "Bearer " + t.access, resp);
    if (code == 401 && refreshTokens("401 응답")) {
      t = Store::getTokens();
      code = apiRequest("POST", path, body, "application/json", "Bearer " + t.access, resp);
    }
    // 일시 오류(5xx·429·전송 실패)는 첫 시도가 4초 안에 끝났을 때만 한 번 더 (오래 걸린 실패를 되풀이하지 않게)
    bool transient = code <= 0 || code == 429 || code >= 500;
    if (transient && millis() - t0 < 4000) {
      Log::printf("문 열기 HTTP %d — 다시 시도", code);
      vTaskDelay(pdMS_TO_TICKS(500));
      code = apiRequest("POST", path, body, "application/json", "Bearer " + t.access, resp, false);
    }
  }
  bool reused = apiReused;
  uint32_t httpMs = millis() - t0;
  uint32_t totalMs = millis() - j.detectMs;
  bool ok = code >= 200 && code < 300;

  JsonDocument tr;
  tr["ev"] = "unlock";
  tr["who"] = j.who;
  tr["test"] = j.type == JobType::TestUnlock;
  tr["code"] = code;
  tr["http"] = httpMs;
  tr["total"] = totalMs;
  tr["warm"] = reused;  // 열려 있던 연결을 그대로 썼는가
  if (!ok) tr["resp"] = resp.substring(0, 200);
  LockPoll lp;
  if (ok && !stBlockedSec()) pollLock(c, t0, reqEpochMs, lp, tr["lock"].to<JsonArray>());
  {
    SLock l;
    S.cmdCode = code;
    S.cmdHttpMs = httpMs;
    S.cmdTotalMs = totalMs;
    S.cmdAtEpoch = epochNow();
    S.cmdAtMs = millis();
    strlcpy(S.cmdWho, j.who, sizeof(S.cmdWho));
    strlcpy(S.cmdBody, resp.c_str(), sizeof(S.cmdBody));
    Log::utf8Fix(S.cmdBody);
    strlcpy(S.lockVal, lp.val, sizeof(S.lockVal));
    S.lockChangeMs = lp.changeMs;
    S.lockTs = lp.ts;
    S.lockAtMs = lp.atMs;
  }
  tr["lockChange"] = lp.changeMs;
  tr["lockAt"] = lp.atMs;  // 요청 시작 → 도어락이 실제로 열린 시각 (SmartThings 기록, -1 = 모름)
  if (lp.val[0]) tr["lockVal"] = lp.val;
  Trace::add(tr, !ok);
  Log::printf("문 열기%s [%s] HTTP %d — 요청 %lums, 감지 후 %lums", j.type == JobType::TestUnlock ? "(테스트)" : "",
              j.who, code, (unsigned long)httpMs, (unsigned long)totalMs);
  if (!ok) Log::printf("응답: %.200s", errText(resp, 200).c_str());

  if (j.type == JobType::Unlock && !ok) {  // 실패만 알림. 열림은 로그에만
    char m[160];
    snprintf(m, sizeof(m), "%s 귀가 감지 — 문 열기 실패 (HTTP %d) %.80s", j.who, code, code > 0 ? errText(resp, 80).c_str() : "");
    sendNotify(m);
  }
}

static void doCheck() {
  StConf c = Store::getSt();
  StTokens t = Store::getTokens();
  String resp;
  int code = -1;
  if (t.access.isEmpty()) {
    resp = "토큰 없음";
  } else {
    code = apiRequest("GET", "/v1/devices/" + c.deviceId + "/status", "", nullptr, "Bearer " + t.access, resp);
    if (code == 401 && refreshTokens("401 응답")) {
      t = Store::getTokens();
      code = apiRequest("GET", "/v1/devices/" + c.deviceId + "/status", "", nullptr, "Bearer " + t.access, resp);
    }
  }
  SLock l;
  S.checkAtMs = millis();
  S.checkCode = code;
  strlcpy(S.checkBody, resp.c_str(), sizeof(S.checkBody));
  Log::utf8Fix(S.checkBody);
}

// ---------------------------------------------------------------- 폰 위치 (presenceSensor)

// "2026-10-07T05:12:33.123Z" → epoch (UTC). 실패하면 0
static uint32_t parseIso(const char* s) {
  int Y, M, D, h, m, sec;
  if (!s || sscanf(s, "%4d-%2d-%2dT%2d:%2d:%2d", &Y, &M, &D, &h, &m, &sec) != 6 || Y < 2020) return 0;
  Y -= M <= 2;  // 그레고리력 날짜 → 1970-01-01 기준 일수
  int era = Y / 400, yoe = Y - era * 400;
  int doy = (153 * (M + (M > 2 ? -3 : 9)) + 2) / 5 + D - 1;
  int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  int64_t days = (int64_t)era * 146097 + doe - 719468;
  return (uint32_t)(days * 86400 + h * 3600 + m * 60 + sec);
}

static void doPresence(const Job& j) {
  StTokens t = Store::getTokens();
  String path = String("/v1/devices/") + j.text + "/components/main/capabilities/presenceSensor/status";
  String resp;
  int code = apiRequest("GET", path, "", nullptr, "Bearer " + t.access, resp);
  if (code == 401 && refreshTokens("401 응답")) {
    t = Store::getTokens();
    code = apiRequest("GET", path, "", nullptr, "Bearer " + t.access, resp);
  }

  int8_t val = -1;
  uint32_t since = 0;
  char err[sizeof(Pres::err)] = "";
  if (code == 200) {
    JsonDocument doc;
    if (deserializeJson(doc, resp)) {
      strlcpy(err, "응답을 읽지 못함", sizeof(err));
    } else {
      const char* v = doc["presence"]["value"] | "";
      if (!strcmp(v, "present")) val = 1;
      else if (!strcmp(v, "not present")) val = 0;
      else strlcpy(err, "위치 값 없음 — 폰 위치 기기 ID가 맞는지 확인", sizeof(err));
      since = parseIso(doc["presence"]["timestamp"] | "");
    }
  } else if (code == 403 || code == 404) {
    snprintf(err, sizeof(err), "HTTP %d — 이 토큰으로 볼 수 없는 기기 (ID 확인)", code);
  } else if (code > 0) {
    snprintf(err, sizeof(err), "HTTP %d %s", code, errText(resp, 120).c_str());
    Log::utf8Fix(err);
  } else {
    snprintf(err, sizeof(err), "HTTP %d", code);
  }

  int slot = j.slot;
  int8_t prevVal;
  bool prevErr;
  {
    SLock l;
    presBusy[slot] = false;
    if (j.gen != presGen[slot]) return;  // 조회 중에 ID가 바뀜
    Pres& p = PR[slot];
    prevVal = p.val;
    prevErr = p.err[0] != 0;
    p.tryMs = millis();
    p.code = code;
    strlcpy(p.err, err, sizeof(p.err));
    if (val >= 0) {
      p.val = val;
      p.since = since;
      p.okMs = millis();
      if (val == 0) {
        p.awaySeenMs = millis();
        p.awaySince = since;
        if (p.awayRun < 255) p.awayRun++;
      } else {
        p.awayRun = 0;
      }
    }
  }
  if ((val >= 0 && val != prevVal) || (val < 0 && !prevErr)) {
    JsonDocument tr;
    tr["ev"] = "pres";
    tr["who"] = j.who;
    tr["slot"] = slot;
    tr["val"] = val;
    tr["since"] = since;
    tr["code"] = code;
    if (err[0]) tr["err"] = err;
    Trace::add(tr);
  }
  if (val >= 0 && val != prevVal) {
    String at = since ? Log::stamp(since, 0) : String("시각 모름");
    Log::printf("[%s] SmartThings 위치: %s (%s부터)", j.who, val ? "집" : "외출", at.c_str());
  } else if (val < 0 && !prevErr) {
    Log::printf("[%s] SmartThings 위치 조회 실패: %s", j.who, err);
  }
}

// ---------------------------------------------------------------- 알림 (ntfy 등 HTTP POST)

// ntfy 접근 토큰 (설정했을 때만). 토큰이 있으면 토픽 이름을 알아도 읽기·쓰기를 못 한다
static void ntfyAuth(HTTPClient& http) {
  String t = Store::ntfyToken();
  if (t.length()) http.addHeader("Authorization", "Bearer " + t);
}

static void sendNotify(const char* msg, const char* click) {
  String url = Store::ntfyUrl();
  if (url.isEmpty()) return;
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(6000);
  NetworkClientSecure sc;
  NetworkClient plain;
  bool began;
  if (url.startsWith("https://")) {
    sc.setInsecure();  // 인증서 검증 생략 (CA 번들은 코어 버전별 API 차이·IRAM 부담)
    sc.setHandshakeTimeout(8);  // 기본 120초 — 멈추면 그동안 문 열기가 큐에서 기다린다
    began = http.begin(sc, url);
  } else {
    began = http.begin(plain, url);
  }
  if (!began) {
    Log::printf("알림 URL 오류");
    return;
  }
  http.addHeader("Title", "DoorKey");
  ntfyAuth(http);
  if (click && *click) http.addHeader("Click", click);  // ntfy: 알림을 누르면 이 주소를 연다
  http.addHeader("Content-Type", "text/plain; charset=utf-8");
  int code = http.POST((uint8_t*)msg, strlen(msg));
  http.end();
  if (code < 0 && Net::releaseTls()) {
    if (url.startsWith("https://") ? http.begin(sc, url) : http.begin(plain, url)) {
      http.addHeader("Title", "DoorKey");
      ntfyAuth(http);
      if (click && *click) http.addHeader("Click", click);
      http.addHeader("Content-Type", "text/plain; charset=utf-8");
      code = http.POST((uint8_t*)msg, strlen(msg));
      http.end();
    }
  }
  if (code < 200 || code >= 300) Log::printf("알림 전송 실패 (HTTP %d)", code);
}

// ntfy JSON 게시로 버튼 달린 알림. https://ntfy.sh/토픽 → 서버 https://ntfy.sh 에 {"topic":"토픽",...}
static void sendNotifyLabel(const char* msg, const char* ep, bool opened) {
  String url = Store::ntfyUrl();
  String cmd = Store::cmdUrl();
  if (url.isEmpty()) return;
  int qp = url.indexOf('?');
  if (qp >= 0) url.remove(qp);
  while (url.endsWith("/")) url.remove(url.length() - 1);
  int slash = url.lastIndexOf('/');
  if (cmd.isEmpty() || slash < 8) return sendNotify(msg, nullptr);  // 버튼을 못 달면 그냥 알림
  String server = url.substring(0, slash), topic = url.substring(slash + 1);

  JsonDocument d;
  d["topic"] = topic;
  d["title"] = "DoorKey 귀가";
  d["message"] = msg;
  d["tags"].add(opened ? "door" : "no_entry_sign");
  JsonArray acts = d["actions"].to<JsonArray>();
  static const char* const KO[] = {"일찍", "정상", "늦음"};
  static const char* const KE[] = {"early", "ok", "late"};
  static const char* const NO[] = {"열렸어야 함", "안 연 게 맞음"};
  static const char* const NE[] = {"miss", "right"};
  int n = opened ? 3 : 2;
  for (int i = 0; i < n; i++) {
    JsonObject a = acts.add<JsonObject>();
    a["action"] = "http";
    a["label"] = opened ? KO[i] : NO[i];
    a["url"] = cmd;
    a["method"] = "POST";
    a["body"] = String("label ") + ep + " " + (opened ? KE[i] : NE[i]);
    a["clear"] = true;
    String tok = Store::ntfyToken();
    if (tok.length()) a["headers"]["Authorization"] = "Bearer " + tok;  // 버튼이 명령 토픽에 쓸 때도 토큰 필요
  }
  String body;
  serializeJson(d, body);

  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(6000);
  NetworkClientSecure sc;
  NetworkClient plain;
  bool began;
  if (server.startsWith("https://")) {
    sc.setInsecure();
    sc.setHandshakeTimeout(8);
    began = http.begin(sc, server);
  } else {
    began = http.begin(plain, server);
  }
  if (!began) return;
  ntfyAuth(http);
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  http.end();
  if (code < 200 || code >= 300) Log::printf("귀가 평가 알림 전송 실패 (HTTP %d)", code);
}

// ---------------------------------------------------------------- Heartbeat

static uint32_t nextHbMs = 0;

// 설정된 URL을 GET. 응답이 2xx면 성공. 실패해도 로그는 첫 실패·복구 때만 남긴다
static void sendHeartbeat() {
  String url = Store::hbUrl();
  if (url.isEmpty()) return;
  // net 태스크만 살아 있고 loop(BLE 판정)가 멈췄는데 heartbeat가 계속 나가면 고장을 모른다
  static bool stuckLogged = false;
  if (millis() - loopAliveMs > 60000) {
    if (!stuckLogged) Log::printf("loop 멈춤 감지 (%lu초) — heartbeat 보내지 않음", (unsigned long)((millis() - loopAliveMs) / 1000));
    stuckLogged = true;
    return;
  }
  stuckLogged = false;
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(6000);
  NetworkClientSecure sc;
  NetworkClient plain;
  bool began;
  if (url.startsWith("https://")) {
    sc.setInsecure();
    sc.setHandshakeTimeout(8);
    began = http.begin(sc, url);
  } else {
    began = http.begin(plain, url);
  }
  int code = began ? http.GET() : -100;
  http.end();
  if (code < 0 && began && Net::releaseTls()) {
    began = url.startsWith("https://") ? http.begin(sc, url) : http.begin(plain, url);
    code = began ? http.GET() : -100;
    http.end();
  }
  bool ok = code >= 200 && code < 300;
  if (!ok) nextHbMs = millis() + 60000UL;  // 실패하면 1분 뒤 다시
  uint32_t fails;
  {
    SLock l;
    S.hbAtMs = millis();
    S.hbCode = code;
    fails = ok ? 0 : S.hbFails + 1;
    bool wasFailing = S.hbFails > 0;
    S.hbFails = fails;
    if (!ok && fails == 1) Log::printf("Heartbeat 전송 실패 (HTTP %d)", code);
    if (ok && wasFailing) Log::printf("Heartbeat 전송 복구");
  }
}

static void heartbeatLoop() {
  if ((int32_t)(millis() - nextHbMs) < 0) return;
  nextHbMs = millis() + HB_INTERVAL_SEC * 1000UL;
  sendHeartbeat();
}

// ---------------------------------------------------------------- ntfy 명령 토픽

static uint32_t nextCmdMs = 0;
static uint32_t cmdPollMs() { return (anyAway ? CMD_POLL_AWAY_SEC : CMD_POLL_SEC) * 1000UL; }

static void setCmdLast(const char* s) {
  SLock l;
  strlcpy(S.ntfyLast, s, sizeof(S.ntfyLast));
  Log::utf8Fix(S.ntfyLast);
}

// 명령 한 건 실행. 문 열기는 일부러 받지 않는다 (토픽 이름만 알면 누구나 보낼 수 있으므로)
static void runCmd(const String& msg) {
  String c = msg;
  c.trim();
  c.toLowerCase();
  Log::printf("ntfy 명령: %s", c.c_str());
  if (c == "update") {
    Ota::check();
    Ota::Info i = Ota::info();
    if (i.st == Ota::St::Available) {
      char m[120];
      snprintf(m, sizeof(m), "DoorKey v%s 설치 시작 (현재 %s) — 끝나면 재부팅", i.latest, FW_VERSION);
      sendNotify(m);
      setCmdLast("update → 설치 중");
      api->stop();
      Ota::install();  // 성공하면 재부팅하므로 아래로 내려오면 실패
      i = Ota::info();
      snprintf(m, sizeof(m), "DoorKey 설치 실패: %s", i.err);
      sendNotify(m);
      setCmdLast("update → 설치 실패");
    } else if (i.st == Ota::St::Latest) {
      sendNotify("DoorKey " FW_VERSION " — 이미 최신 버전");
      setCmdLast("update → 최신");
    } else if (i.latest[0] && strcmp(i.latest, FW_VERSION) == 0) {
      // 방금 확인은 실패했지만 앞서 확인한 최신 버전이 지금 버전과 같다
      char m[160];
      snprintf(m, sizeof(m), "DoorKey " FW_VERSION " — 이미 최신 버전 (방금 확인은 실패: %s)", i.err);
      sendNotify(m);
      setCmdLast("update → 최신 (확인 실패)");
    } else {
      char m[140];
      snprintf(m, sizeof(m), "DoorKey 업데이트 확인 실패: %s", i.err);
      sendNotify(m);
      setCmdLast("update → 확인 실패");
    }
  } else if (c == "check") {
    Ota::check();
    Ota::Info i = Ota::info();
    char m[200];
    if (i.st == Ota::St::Available) snprintf(m, sizeof(m), "DoorKey 새 버전 v%s 있음 (현재 %s) — 'update'를 보내면 설치", i.latest, FW_VERSION);
    else if (i.st == Ota::St::Latest) snprintf(m, sizeof(m), "DoorKey %s — 최신 버전", FW_VERSION);
    else if (i.latest[0] && strcmp(i.latest, FW_VERSION) == 0)
      snprintf(m, sizeof(m), "DoorKey %s — 최신 버전 (방금 확인은 실패: %.80s)", FW_VERSION, i.err);
    else snprintf(m, sizeof(m), "DoorKey 업데이트 확인 실패: %s", i.err);
    sendNotify(m);
    setCmdLast("check");
  } else if (c == "reboot") {
    // 토픽 이름만 알면 누구나 보낼 수 있으므로, 반복 재부팅으로 판정 상태를 계속 초기화하지 못하게 막는다
    if (millis() < 10 * 60 * 1000UL) {
      sendNotify("DoorKey 재부팅 거부 — 켜진 지 10분이 안 됨");
      setCmdLast("reboot → 거부 (가동 10분 미만)");
      return;
    }
    sendNotify("DoorKey 재부팅");
    setCmdLast("reboot");
    delay(500);
    ESP.restart();
  } else if (c == "status") {
    char m[160];
    snprintf(m, sizeof(m), "DoorKey %s · http://%s · Wi-Fi %d dBm · 가동 %lu분", FW_VERSION, WiFi.localIP().toString().c_str(),
             WiFi.RSSI(), (unsigned long)(millis() / 60000));
    sendNotify(m);
    setCmdLast("status");
  } else {
    setCmdLast(("모르는 명령: " + c).c_str());
  }
}

// 토픽의 새 메시지를 가져온다 (poll=1: 쌓인 것만 받고 바로 끊음). 한 번에 여러 줄(JSON Lines)이 올 수 있다
static void pollCmd() {
  String url = Store::cmdUrl();
  if (url.isEmpty()) return;
  String since = Store::cmdSince();
  if (url.endsWith("/")) url.remove(url.length() - 1);
  // 처음(ID 없음)엔 최근 10분치. 확인 주기(15초~1분)보다 넉넉해야 그 사이에 온 메시지를 놓치지 않는다.
  // 한 번 처리하면 그 ID부터 읽으므로 같은 명령이 두 번 실행되지는 않는다
  url += "/json?poll=1&since=" + (since.isEmpty() ? String("10m") : since);

  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(8000);
  NetworkClientSecure sc;
  NetworkClient plain;
  bool began;
  if (url.startsWith("https://")) {
    sc.setInsecure();
    sc.setHandshakeTimeout(8);
    began = http.begin(sc, url);
  } else {
    began = http.begin(plain, url);
  }
  if (began) ntfyAuth(http);
  int code = began ? http.GET() : -100;
  String body = code == 200 ? http.getString() : String();
  http.end();
  if (code < 0 && began && Net::releaseTls()) {
    began = url.startsWith("https://") ? http.begin(sc, url) : http.begin(plain, url);
    if (began) ntfyAuth(http);
    code = began ? http.GET() : -100;
    body = code == 200 ? http.getString() : String();
    http.end();
  }
  {
    SLock l;
    S.ntfyAtMs = millis();
    S.ntfyCode = code;
  }
  if (code != 200) return;

  // 줄마다 {"id":..,"event":"message","message":".."}
  int pos = 0;
  String lastId;
  String pending;
  while (pos < (int)body.length()) {
    int nl = body.indexOf('\n', pos);
    if (nl < 0) nl = body.length();
    String line = body.substring(pos, nl);
    pos = nl + 1;
    line.trim();
    if (line.isEmpty()) continue;
    JsonDocument doc;
    if (deserializeJson(doc, line)) continue;
    const char* ev = doc["event"] | "";
    if (strcmp(ev, "message") != 0) continue;
    lastId = doc["id"] | "";
    String m = doc["message"] | "";
    m.trim();
    if (m.startsWith("label ")) {  // 귀가 평가 버튼: 쌓인 것을 모두 기록
      int sp = m.indexOf(' ', 6);
      JsonDocument tr;
      tr["ev"] = "label";
      tr["ep"] = sp > 0 ? m.substring(6, sp) : m.substring(6);
      tr["kind"] = sp > 0 ? m.substring(sp + 1) : String("");
      tr["at"] = doc["time"] | 0;  // 버튼을 누른 시각 (ntfy 서버 기준)
      Trace::add(tr, true);
      setCmdLast(("평가 기록: " + m.substring(6)).c_str());
      continue;
    }
    pending = m;  // 명령이 여러 개 쌓였으면 마지막 것만 실행
  }
  if (lastId.isEmpty()) {
    setCmdLast("새 메시지 없음");
    return;
  }
  Store::setCmdSince(lastId);  // 실행 전에 저장: 재부팅 명령이 반복되지 않도록
  if (pending.length()) runCmd(pending);
}

static void cmdLoop() {
  if ((int32_t)(millis() - nextCmdMs) < 0) return;
  nextCmdMs = millis() + cmdPollMs();
  pollCmd();
}

// ---------------------------------------------------------------- 주기 작업

static void refreshLoop() {
  bool broken;
  {
    SLock l;
    broken = S.authBroken;
  }
  if (broken || !nextRefreshMs || (int32_t)(millis() - nextRefreshMs) < 0) return;
  if (Store::getTokens().refresh.isEmpty()) {
    nextRefreshMs = 0;
    return;
  }
  refreshTokens("주기 갱신");
}

// 외출 중인 사람이 있으면 TLS 연결을 미리 열어둔다 → 귀가 시 핸드셰이크 생략
static void warmLoop() {
  bool connected = api->connected();
  if (warmWas && !connected) {
    warmLifeSum += (millis() - warmSinceMs) / 1000;
    warmLifeN++;
  }
  warmWas = connected;

  bool hasToken, broken;
  {
    SLock l;
    S.warm = connected;
    S.warmAvgLifeSec = warmLifeN ? (uint32_t)(warmLifeSum / warmLifeN) : 0;
    hasToken = S.hasToken;
    broken = S.authBroken;
  }
  bool prep = prepActive();
  bool want = (prep || (Store::params().keepWarm && anyAway)) && hasToken && !broken;
  if (!want) {
    if (connected) api->stop();  // 모두 집이면 닫아 다른 연결이 쓸 메모리를 비운다
    return;
  }
  if (connected && millis() - apiUsedMs < API_WARM_REFRESH_MS) return;
  if (millis() - lastWarmTryMs < (prep ? 5000 : 30000)) return;
  lastWarmTryMs = millis();

  uint32_t t0 = millis();
  api->stop();
  bool conn = api->connect(API_HOST, 443);
  if (!conn && tlsFailRetryInsecure()) conn = api->connect(API_HOST, 443);
  if (conn) {
    if (!tlsInsecureNow()) tlsVerified();
    warmSinceMs = millis();
    apiUsedMs = warmSinceMs;
    warmWas = true;
    warmFailLogged = false;
    SLock l;
    S.warmConnects++;
    S.lastTlsMs = millis() - t0;
  } else if (!warmFailLogged) {
    warmFailLogged = true;
    Log::printf("SmartThings 연결 유지 실패 (이후 30초마다 재시도)");
  }
}

static void handle(const Job& j) {
  switch (j.type) {
    case JobType::Unlock:
    case JobType::TestUnlock: doUnlock(j); break;
    case JobType::Exchange: doExchange(j.text); break;
    case JobType::Refresh:
      {
        SLock l;
        S.authBroken = false;
      }
      if (!refreshTokens("수동")) Log::printf("수동 갱신 실패");
      break;
    case JobType::Check: doCheck(); break;
    case JobType::Notify: sendNotify(j.text, j.link); break;
    case JobType::TestNotify: sendNotify("DoorKey 알림 테스트"); break;
    case JobType::UpdCheck: Ota::check(); break;
    case JobType::UpdInstall:
      api->stop();  // TLS 메모리 확보
      Ota::install();
      break;
    case JobType::Presence: doPresence(j); break;
    case JobType::Heartbeat:
      nextHbMs = millis() + HB_INTERVAL_SEC * 1000UL;
      sendHeartbeat();
      break;
    case JobType::CmdPoll:
      pollCmd();
      nextCmdMs = millis() + cmdPollMs();
      break;
    case JobType::NotifyLabel: sendNotifyLabel(j.text, j.who, j.slot != 0); break;
    case JobType::TraceUpload: Trace::uploadLoop(true); break;
  }
}

static void task(void*) {
  api = new NetworkClientSecure();
  api->setCACert(ST_ROOT_CAS);  // 확인 실패 처리는 tlsFailRetryInsecure()
  {
    SLock l;
    S.tlsPinned = Store::stTlsPinned();
  }
  api->setHandshakeTimeout(10);
  apiHttp = new HTTPClient();
  apiHttp->begin(*api, String("https://") + API_HOST + "/");  // 호스트를 먼저 기억시킨다: 처음 begin()은 호스트가 바뀐 것으로 보고 열린 연결을 끊는다
  {
    StTokens t = Store::getTokens();
    SLock l;
    S.hasToken = !t.refresh.isEmpty();
    S.expiresAt = t.expiresAt;
  }
  for (;;) {
    netAliveMs = millis();
    Job j;
    if (xQueueReceive(q, &j, pdMS_TO_TICKS(500)) == pdTRUE) {
      if (WiFi.isConnected()) {
        handle(j);
      } else if (j.type == JobType::Presence) {
        presBusy[j.slot] = false;  // 주기 조회라 조용히 건너뜀
      } else if (j.type == JobType::Unlock) {
        // 귀가 순간 Wi-Fi가 잠깐 끊겨 있으면 버리지 말고 최대 20초 재접속을 기다린다
        uint32_t w0 = millis();
        while (!WiFi.isConnected() && millis() - w0 < 20000) vTaskDelay(pdMS_TO_TICKS(250));
        if (WiFi.isConnected()) {
          Log::printf("Wi-Fi 재접속 %lums 기다린 뒤 문 열기", (unsigned long)(millis() - w0));
          handle(j);
        } else {
          Log::printf("Wi-Fi 끊김 — [%s] 문 열기 못 함", j.who);
          JsonDocument tr;
          tr["ev"] = "unlock";
          tr["who"] = j.who;
          tr["code"] = -200;  // Wi-Fi 없음
          tr["total"] = millis() - j.detectMs;
          Trace::add(tr, true);
        }
      } else {
        Log::printf("Wi-Fi 끊김 — 네트워크 작업 %d 건너뜀", (int)j.type);
      }
    }
    if (WiFi.isConnected()) {
      bool prep = prepActive();
      if (!prep) refreshLoop();
      warmLoop();
      if (!prep) heartbeatLoop();
      if (!prep) cmdLoop();
      if (!anyAway && !prep) Ota::periodic();  // 외출 중엔 업데이트 확인을 미룬다 (귀가 순간 문 열기와 겹치지 않게)
      if (uploadOk()) Trace::uploadLoop();     // 귀가 기록은 외출 중에도 주변이 조용하면 올린다
    }
    // 새벽 4시대, 모두 집에 있고 6시간 넘게 켜져 있으면 하루 한 번 재부팅 (조각난 내부 RAM 정리)
    if (!anyAway && millis() > 6UL * 3600 * 1000) {
      time_t now = time(nullptr);
      struct tm lt;
      if (now > 1700000000 && localtime_r(&now, &lt) && lt.tm_hour == 4) {
        Log::printf("새벽 정기 재부팅 (가동 %lu시간)", (unsigned long)(millis() / 3600000UL));
        if (WiFi.isConnected()) Trace::uploadLoop(true);  // 쌓인 기록 먼저 올리기
        if (WiFi.isConnected() && Store::params().autoUpdate) {
          api->stop();         // TLS 메모리 확보
          Ota::autoInstall();  // 설치되면 여기서 재부팅. 새 버전이 없거나 실패하면 아래 정기 재부팅으로
        }
        delay(500);
        ESP.restart();
      }
    }
  }
}

// ---------------------------------------------------------------- 외부 API

static bool push(const Job& j, bool front = false) {
  if (!q) return false;
  BaseType_t r = front ? xQueueSendToFront(q, &j, 0) : xQueueSend(q, &j, 0);
  if (r != pdTRUE) Log::printf("네트워크 큐 가득 참 — 요청 버림");
  return r == pdTRUE;
}

void arrivalBusy() { arrBusyMs = millis(); }

void prepareArrival() {
  prepMs = millis() | 1;
  arrivalBusy();
}

// 외출 중인 사람이 있으면 외출 중인 폰의 신호나 귀가 처리가 한동안 없고, 기다리는 작업도 없을 때만 올린다.
// 업로드가 도는 동안에는 문 열기 요청이 뒤에서 기다리기 때문
bool uploadOk() {
  if (prepActive()) return false;
  if (!anyAway) return true;
  uint32_t busy = arrBusyMs;  // 먼저 읽는다: loop 태스크가 사이에 갱신해도 차이가 음수가 되지 않게
  return millis() - busy > AWAY_UPLOAD_QUIET_MS && uxQueueMessagesWaiting(q) == 0;
}

bool requestUnlock(const char* who, uint32_t detectMs, bool test) {
  Job j = {};
  j.type = test ? JobType::TestUnlock : JobType::Unlock;
  j.detectMs = detectMs;
  strlcpy(j.who, who, sizeof(j.who));
  return push(j, true);  // 문 열기는 맨 앞으로
}

void requestCodeExchange(const String& code) {
  Job j = {};
  j.type = JobType::Exchange;
  strlcpy(j.text, code.c_str(), sizeof(j.text));
  push(j);
}

void requestRefresh() {
  Job j = {};
  j.type = JobType::Refresh;
  push(j);
}

void requestCheck() {
  Job j = {};
  j.type = JobType::Check;
  push(j);
}

void notify(const char* msg, const char* click) {
  Job j = {};
  j.type = JobType::Notify;
  strlcpy(j.link, click ? click : "", sizeof(j.link));
  strlcpy(j.text, msg, sizeof(j.text));
  Log::utf8Fix(j.text);  // 잘린 한글 글자 정리
  push(j);
}

void notifyLabel(const char* msg, const char* ep, bool opened) {
  Job j = {};
  j.type = JobType::NotifyLabel;
  j.slot = opened ? 1 : 0;
  strlcpy(j.text, msg, sizeof(j.text));
  Log::utf8Fix(j.text);
  strlcpy(j.who, ep, sizeof(j.who));
  push(j);
}

void requestTraceUpload() {
  Job j = {};
  j.type = JobType::TraceUpload;
  push(j);
}

void requestTestNotify() {
  Job j = {};
  j.type = JobType::TestNotify;
  push(j);
}

void requestHeartbeat() {
  Job j = {};
  j.type = JobType::Heartbeat;
  push(j);
}

void requestCmdPoll() {
  Job j = {};
  j.type = JobType::CmdPoll;
  push(j);
}

void requestUpdCheck() {
  Job j = {};
  j.type = JobType::UpdCheck;
  push(j);
}

void requestUpdInstall() {
  Job j = {};
  j.type = JobType::UpdInstall;
  push(j);
}

bool requestPresence(int slot, const char* name, const char* deviceId) {
  if (slot < 0 || slot >= MAX_DEVICES || !q || presBusy[slot] || !WiFi.isConnected()) return false;
  if (uxQueueSpacesAvailable(q) < 3) return false;  // 문 열기 자리를 남겨 둔다
  Job j = {};
  {
    SLock l;
    if (!S.hasToken || S.authBroken) return false;
    j.gen = presGen[slot];
  }
  j.type = JobType::Presence;
  j.slot = slot;
  strlcpy(j.who, name, sizeof(j.who));
  strlcpy(j.text, deviceId, sizeof(j.text));
  presBusy[slot] = true;
  if (xQueueSend(q, &j, 0) != pdTRUE) {
    presBusy[slot] = false;
    return false;
  }
  return true;
}

static void presClear(int slot) {
  memset(&PR[slot], 0, sizeof(Pres));
  PR[slot].val = -1;
  presGen[slot]++;
}

void presReset(int slot) {
  if (slot < 0 || slot >= MAX_DEVICES) return;
  if (!sMtx) return presClear(slot);  // Net::begin 전
  SLock l;
  presClear(slot);
}

void presNewEpisode(int slot) {
  if (slot < 0 || slot >= MAX_DEVICES || !sMtx) return;
  SLock l;
  PR[slot].awayRun = 0;
}

Pres pres(int slot) {
  SLock l;
  return PR[slot];
}

void setAnyAway(bool v) { anyAway = v; }

void loopAlive() { loopAliveMs = millis(); }
uint32_t taskAliveMs() { return netAliveMs; }
bool isAnyAway() { return anyAway; }

Status status() {
  stBlockedSec();  // 남은 시간 갱신
  SLock l;
  return S;
}

void begin() {
  memset(&S, 0, sizeof(S));
  S.lockChangeMs = -1;
  S.lockAtMs = -1;
  for (int i = 0; i < MAX_DEVICES; i++) presClear(i);
  sMtx = xSemaphoreCreateMutex();
  q = xQueueCreate(8, sizeof(Job));
  // loop(웹 서버)와 같은 우선순위 → TLS 계산 중에도 번갈아 실행돼 웹이 멈추지 않음
  xTaskCreatePinnedToCore(task, "net", 16384, nullptr, 1, nullptr, 1);
}

}  // namespace Net
