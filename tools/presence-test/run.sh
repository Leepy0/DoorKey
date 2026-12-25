#!/bin/sh
# 귀가 판정(펌웨어 Presence.cpp·Approach.cpp)을 PC에서 시험한다.  tools/presence-test/run.sh [-v]
set -e
cd "$(dirname "$0")"
V=7.4.2   # .github/workflows/build.yml의 ARDUINOJSON_VER와 같게
C="${XDG_CACHE_HOME:-$HOME/.cache}/doorkey-test"
mkdir -p "$C/$V"
[ -s "$C/$V/ArduinoJson.h" ] || curl -fsSL -o "$C/$V/ArduinoJson.h" "https://github.com/bblanchon/ArduinoJson/releases/download/v$V/ArduinoJson-v$V.h"
F=../../firmware/DoorKey
g++ -std=c++17 -g -Wall -Wextra -Wno-unused-parameter -Wno-unused-function -Wno-format-truncation -fsanitize=address,undefined \
  -Istub -I"$C/$V" -I"$F" -o "$C/presence-test" test.cpp "$F/Presence.cpp" "$F/Approach.cpp"
"$C/presence-test" "$@"
