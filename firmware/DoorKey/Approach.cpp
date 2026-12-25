#include "Approach.h"

namespace Approach {

void add(Track& t, uint32_t ms, int8_t rssi) {
  if (t.n) {
    Pk& last = t.pk[(t.head + Track::N - 1) % Track::N];
    uint32_t gap = ms - last.ms;
    if (gap < SAME_MS) {
      if (rssi > last.rssi) last.rssi = rssi;
      return;
    }
    if (gap > FORGET_MS) t.n = 0;
  }
  if (!t.n) t.firstMs = ms;
  t.pk[t.head] = {ms, rssi};
  t.head = (t.head + 1) % Track::N;
  if (t.n < Track::N) t.n++;
}

bool lingering(const Track& t, uint32_t now) {
  return t.n && now - t.firstMs > LINGER_MS && now - t.at(t.n - 1).ms <= FORGET_MS;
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
  o.linger = lingering(t, now);
  Pk w[Track::N];
  int n = 0;
  for (int i = 0; i < t.n; i++) {
    const Pk& p = t.at(i);
    if (now - p.ms > WIN_MS || p.rssi < c.arrive - WEAK_DB) continue;
    w[n++] = p;
    if (o.best < c.arrive && p.rssi >= c.arrive) o.hold = now - p.ms;
    if (p.rssi > o.best) o.best = p.rssi;
  }
  o.n = (uint8_t)n;
  if (!n) return o;
  o.level = n >= 3 ? mid3(w[n - 1].rssi, w[n - 2].rssi, w[n - 3].rssi) : w[n - 1].rssi;
  if (n >= 2) {  // 최소제곱 기울기
    float mx = 0, my = 0, sxx = 0, sxy = 0;
    for (int i = 0; i < n; i++) {
      mx += (w[i].ms - w[0].ms) / 1000.0f;
      my += w[i].rssi;
    }
    mx /= n;
    my /= n;
    for (int i = 0; i < n; i++) {
      float x = (w[i].ms - w[0].ms) / 1000.0f - mx;
      sxx += x * x;
      sxy += x * (w[i].rssi - my);
    }
    if (sxx > 0) o.slope = sxy / sxx;
  }

  if (o.best < c.arrive) return o;  // 기준을 넘은 신호는 꼭 있어야 한다
  if (o.linger || c.doubt) {
    if (n >= TREND_N && (o.level >= c.arrive + NEAR_DB || (o.level >= c.arrive + TREND_DB && o.slope >= TREND_SLOPE)))
      o.by = By::Trend;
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
    case By::Trend: return "trend";
    default: return "";
  }
}

}  // namespace Approach
