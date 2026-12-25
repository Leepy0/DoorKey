#pragma once
#include <string.h>
#include <map>
#include <string>
// 메모리에만 저장한다. 재부팅 시험에서는 그대로 남는다
struct Preferences {
  static std::map<std::string, std::string>& mem() {
    static std::map<std::string, std::string> m;
    return m;
  }
  bool begin(const char*, bool) { return true; }
  void end() {}
  bool isKey(const char* k) { return mem().count(k) > 0; }
  void remove(const char* k) { mem().erase(k); }
  size_t putBytes(const char* k, const void* v, size_t n) {
    mem()[k] = std::string((const char*)v, n);
    return n;
  }
  size_t getBytes(const char* k, void* v, size_t n) {
    std::string& s = mem()[k];
    if (s.size() != n) return 0;
    memcpy(v, s.data(), n);
    return n;
  }
};
