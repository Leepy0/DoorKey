#pragma once
// PC 시험용: Presence.cpp가 쓰는 만큼만 흉내 낸다. 시계는 시험이 돌린다 (host.h)
#include <math.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <algorithm>
#include <string>
using std::max;
using std::min;

struct String : std::string {
  using std::string::string;
  String() {}
  String(const std::string& s) : std::string(s) {}
  String(int v) : std::string(std::to_string(v)) {}
  bool isEmpty() const { return empty(); }
};

uint32_t millis();
time_t fakeTime(time_t*);
#define time(x) fakeTime(x)
inline void rgbLedWrite(int, int, int, int) {}

#if !defined(__GLIBC__) || __GLIBC__ < 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ < 38)
inline size_t strlcpy(char* d, const char* s, size_t n) {
  size_t l = strlen(s);
  if (n) {
    size_t k = l < n - 1 ? l : n - 1;
    memcpy(d, s, k);
    d[k] = 0;
  }
  return l;
}
#endif
