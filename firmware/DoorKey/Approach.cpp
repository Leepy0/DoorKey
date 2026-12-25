#include "Approach.h"

namespace Approach {

void add(Track& t, uint32_t ms, int8_t rssi) {
  uint32_t gap = 0;
  if (t.n) {
    Pk& last = t.pk[(t.head + Track::N - 1) % Track::N];
    gap = ms - last.ms;
    if (gap < SAME_MS) {
      if (rssi > last.rssi) last.rssi = rssi;
      return;
    }
    if (gap > FORGET_MS) t.n = 0;
  }
  if (!t.n) {
    t.firstMs = ms;
    t.visits = 0;
  }
  if (!t.n || gap > LINGER_MS) {
    t.visitMs = ms;
    if (t.visits < 255) t.visits++;
  }
  t.pk[t.head] = {ms, rssi};
  t.head = (t.head + 1) % Track::N;
  if (t.n < Track::N) t.n++;
}

bool lingering(const Track& t, uint32_t now) {
  return t.n && now - t.firstMs > LINGER_MS && now - t.at(t.n - 1).ms <= FORGET_MS;
}

bool staying(const Track& t, uint32_t now) {
  if (!lingering(t, now) || now - t.firstMs <= STAY_MS) return false;
  // 들락거림은 묶음이 끝난 뒤에 센다. 막 시작한 묶음은 지금 귀가하는 신호일 수 있다
  bool ended = now - t.at(t.n - 1).ms > LINGER_MS;
  return ended ? t.visits >= STAY_VISITS : now - t.visitMs > STAY_MS;
}

bool recent(const Track& t, uint32_t now, int arrive) {
  for (int i = t.n - 1; i >= 0; i--) {
    if (now - t.at(i).ms > WIN_MS) return false;
    if (t.at(i).rssi >= arrive - WEAK_DB) return true;
  }
  return false;
}

static int8_t mid3(int8_t a, int8_t b, int8_t c) {
  int8_t hi = a > b ? a : b, lo = a > b ? b : a;
  return c > hi ? hi : c < lo ? lo : c;
}

Out judge(const Track& t, uint32_t now, const Ctx& c) {
  Out o;
  o.suspect = c.suspect;
  if (!t.n) return o;
  bool three = t.n >= 3 && now - t.at(t.n - 3).ms <= NEAR_MS;
  o.level = three ? mid3(t.at(t.n - 1).rssi, t.at(t.n - 2).rssi, t.at(t.n - 3).rssi) : t.at(t.n - 1).rssi;

  int n = 0;
  uint32_t t0 = 0;
  float sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (int i = 0; i < t.n; i++) {
    const Pk& p = t.at(i);
    if (now - p.ms > WIN_MS || p.rssi < c.arrive - WEAK_DB) continue;
    if (!n++) t0 = p.ms;
    if (o.best < c.arrive && p.rssi >= c.arrive) o.hold = now - p.ms;
    if (p.rssi > o.best) o.best = p.rssi;
    float x = (p.ms - t0) / 1000.0f;
    sx += x;
    sy += p.rssi;
    sxx += x * x;
    sxy += x * p.rssi;
  }
  o.n = (uint8_t)n;
  float den = n * sxx - sx * sx;
  if (n >= 2 && den > 0) o.slope = (n * sxy - sx * sy) / den;  // 최소제곱 기울기

  if (o.best < c.arrive) return o;  // 기준을 넘은 신호는 꼭 있어야 한다
  if (c.suspect) {
    if (three && o.level >= c.arrive + NEAR_DB) o.by = By::Near;
  } else if (c.confirm > 1) {
    if (n >= c.confirm) o.by = By::Count;
  } else if (n >= 2) {
    o.by = By::Pair;
  } else if (c.pal) {
    o.by = By::Pal;
  } else if (c.stHome) {
    o.by = By::St;
  }
  return o;
}

const char* byName(By b) {
  switch (b) {
    case By::Pair: return "pair";
    case By::Pal: return "pal";
    case By::St: return "st";
    case By::Count: return "count";
    case By::Near: return "near";
    default: return "";
  }
}

}  // namespace Approach
