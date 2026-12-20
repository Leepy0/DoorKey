#pragma once
#include <Arduino.h>

// 웹 UI (단일 페이지). 수정 후 다시 업로드하면 반영된다.
static const char INDEX_HTML[] PROGMEM = R"HTML(<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DoorKey</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css" media="print" onload="this.media='all'">
<style>
/* 색: 단일 강조색(파랑) + 차가운 회색 */
:root{--bg:oklch(0.966 0.003 248);--card:oklch(1 0 0);--fg:oklch(0.237 0.020 258);--fg2:oklch(0.460 0.028 256);--mute:oklch(0.155 0.060 261 / .58);--line:oklch(0.930 0.005 248);--field:oklch(0.966 0.003 248);--off:oklch(0.874 0.009 248);
 --acc:oklch(0.620 0.191 258);--acc-t:oklch(0.620 0.191 258);--acc-w:oklch(0.959 0.020 250);--on-acc:oklch(1 0 0);
 --ok:oklch(0.493 0.143 154);--ok-w:oklch(0.955 0.035 154);--warn:oklch(0.600 0.150 56);--warn-w:oklch(0.960 0.035 60);--bad:oklch(0.641 0.208 21);--bad-t:oklch(0.560 0.200 21);--bad-w:oklch(0.940 0.040 18);--on-bad:oklch(1 0 0);
 --chip:oklch(0.966 0.003 248);--weak:oklch(0.985 0.002 248);--scrim:oklch(0 0 0 / .56);--press:oklch(0 0 0 / .26);--toast:oklch(0.237 0.020 258);--on-toast:oklch(1 0 0);
 --sh3:0 12px 32px oklch(0.155 0.060 261 / .10),0 2px 6px oklch(0.155 0.060 261 / .06);--sht:0 8px 24px oklch(0.155 0.060 261 / .16);--ease:cubic-bezier(.22,.61,.36,1)}
/* 다크: 회색·파랑·빨강은 원 팔레트, 초록·주황·옅은 배경·글자용 밝은 파랑/빨강은 대비 맞춘 추정값 */
@media (prefers-color-scheme:dark){:root{--bg:oklch(0.247 0.013 285);--card:oklch(0.297 0.016 285);--fg:oklch(1 0 0);--fg2:oklch(0.818 0.004 286);--mute:oklch(0.701 0.009 286);--line:oklch(0.361 0.019 285);--field:oklch(0.361 0.019 285);--off:oklch(0.425 0.020 286);
 --acc:oklch(0.630 0.192 258);--acc-t:oklch(0.740 0.130 258);--acc-w:oklch(0.300 0.062 267);--ok:oklch(0.740 0.150 154);--ok-w:oklch(0.320 0.050 154);--warn:oklch(0.816 0.158 74);--warn-w:oklch(0.330 0.050 70);--bad:oklch(0.639 0.209 21);--bad-t:oklch(0.740 0.150 21);--bad-w:oklch(0.330 0.070 21);
 --chip:oklch(0.361 0.019 285);--weak:oklch(0.247 0.013 285);--scrim:oklch(0 0 0 / .65);--toast:oklch(0.919 0.001 286);--on-toast:oklch(0.247 0.013 285)}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 "Pretendard Variable",Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",Roboto,sans-serif;letter-spacing:-.005em;font-variant-numeric:tabular-nums}
header{position:sticky;top:0;z-index:5;background:var(--card)}
.top{display:flex;align-items:center;gap:8px;padding:12px 20px 4px;flex-wrap:wrap}
.top h1{font-size:20px;font-weight:700;letter-spacing:-.015em;margin:0 8px 0 0}
nav{display:flex;overflow-x:auto;padding:0 12px;border-bottom:1px solid var(--line);scrollbar-width:none}
nav button{background:none;border:0;border-bottom:2.5px solid transparent;color:var(--mute);min-height:48px;padding:0 10px;font:inherit;font-size:15px;font-weight:600;white-space:nowrap;cursor:pointer;transition:color .2s var(--ease)}
nav button.on{color:var(--fg);border-color:var(--acc)}
main{max-width:640px;margin:0 auto;padding:16px 16px 64px}
.card{background:var(--card);border-radius:24px;padding:24px;margin-bottom:12px}
.card h2{font-size:18px;font-weight:600;letter-spacing:-.01em;margin:0 0 12px}
.chip{display:inline-flex;align-items:center;gap:6px;background:var(--chip);border-radius:999px;padding:4px 12px;font-size:12px;font-weight:500;color:var(--fg2)}
.chip.ok{color:var(--ok)}.chip.warn{color:var(--warn)}.chip.bad{color:var(--bad-t)}
.dot{width:6px;height:6px;border-radius:50%;background:currentColor}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sp{flex:1}
.mt{margin-top:16px}
.mute{color:var(--mute);font-size:13px}
.small{font-size:13px}
.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;letter-spacing:0}
.badge{display:inline-flex;align-items:center;height:22px;font-size:12px;font-weight:600;padding:0 8px;border-radius:6px;background:var(--chip)}
.b-home{color:var(--ok);background:var(--ok-w)}.b-away{color:var(--acc-t);background:var(--acc-w)}.b-unseen,.b-unknown{color:var(--fg2)}
.card h3{font-size:13px;color:var(--mute);margin:24px 0 0;font-weight:600}
.c-ok{color:var(--ok)}.c-acc{color:var(--acc-t)}.c-warn{color:var(--warn)}.c-bad{color:var(--bad-t)}.c-mute{color:var(--mute)}
canvas{width:100%;height:72px;display:block;margin:12px 0 8px;border-radius:12px;background:var(--weak)}
/* 버튼: 48px, 보조는 회색, 파랑 주 버튼은 탭마다 하나. 누름은 검정 26% 덮개 */
button.b{background:var(--chip);color:var(--fg);border:0;border-radius:14px;min-height:48px;padding:0 20px;font:inherit;font-size:15px;font-weight:600;cursor:pointer;transition:background-color .12s var(--ease)}
button.b:active:not(:disabled){background-image:linear-gradient(var(--press),var(--press))}
button.p{background:var(--acc);color:var(--on-acc)}
button.s{min-height:44px;border-radius:12px;padding:0 14px}
.nw{white-space:nowrap;display:inline-flex;gap:8px}
button.d{color:var(--bad-t)}
button.dd{background:var(--bad);color:var(--on-bad)}
button:disabled{opacity:.3;cursor:default}
button.busy{cursor:progress}
button.busy::after{content:"";display:inline-block;width:6px;height:6px;margin-left:8px;vertical-align:1px;background:radial-gradient(circle closest-side,currentColor 92%,transparent) 0 0/6px 6px repeat-x;animation:dots .9s steps(3,jump-none) infinite}
@keyframes dots{from{width:6px}to{width:18px}}
label{display:block;font-size:13px;font-weight:500;color:var(--fg2);margin:16px 0 8px}
input,select,textarea{width:100%;min-height:48px;padding:0 14px;border:1px solid var(--line);border-radius:12px;background:var(--field);color:var(--fg);font:inherit;font-size:15px;transition:border-color .2s var(--ease),background-color .2s var(--ease)}
input:focus,select:focus,textarea:focus{outline:0;background:var(--card);border-color:var(--acc);box-shadow:0 0 0 .5px var(--acc)}
input::placeholder,textarea::placeholder{color:var(--mute);opacity:.7}
textarea{padding:12px 14px}
input[type=file]{padding:10px 14px}
input[type=checkbox]{width:22px;height:22px;min-height:0;padding:0;margin:0;accent-color:var(--acc);flex:none;box-shadow:none}
label.ck{display:flex;align-items:center;gap:10px;min-height:48px;margin:0;color:var(--fg);font-size:15px;font-weight:400;cursor:pointer}
/* 자동 열기 스위치 44×26 */
.sw{display:flex;align-items:center;gap:8px;min-height:48px;margin:0;color:var(--fg);font-size:15px;font-weight:600;cursor:pointer}
.sw input{appearance:none;-webkit-appearance:none;width:44px;height:26px;min-height:0;padding:0;border:0;border-radius:999px;background:var(--off);position:relative;margin:0;cursor:pointer;transition:background .2s var(--ease)}
.sw input::after{content:"";position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:50%;background:#fff;transition:transform .2s var(--ease)}
.sw input:checked{background:var(--acc)}
.sw input:checked::after{transform:translateX(18px)}
.sw input:focus{box-shadow:none;background:var(--off)}
.sw input:checked:focus{background:var(--acc)}
.sw input:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
@media (max-width:520px){.grid{grid-template-columns:1fr}.card{padding:20px;border-radius:20px}}
.help{font-size:13px;color:var(--mute);margin-top:6px}
.banner{border-radius:16px;padding:14px 16px;margin-bottom:12px;font-size:15px;font-weight:500;background:var(--warn-w);color:var(--fg)}
.banner.bad{background:var(--bad-w)}
.banner.info{background:var(--acc-w)}
details summary{cursor:pointer;min-height:48px;display:flex;align-items:center;font-weight:500}
.kv{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 16px;font-size:15px}
.kv div{min-width:0;overflow-wrap:anywhere;word-break:keep-all}
.kv div:nth-child(odd){color:var(--mute);white-space:nowrap}
.kv .mono{word-break:break-all}
.log{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-all;max-height:65vh;overflow:auto;background:var(--weak);border-radius:12px;padding:12px 14px}
.hide{display:none}
ol.steps{padding-left:20px;margin:8px 0}ol.steps li{margin:6px 0}
.dev{padding:12px 0;border-bottom:1px solid var(--line)}
.dev:last-child{border-bottom:0}
/* 연결 상태·오래된 데이터 */
.age{font-size:12px;color:var(--mute);white-space:nowrap}
.age.bad{color:var(--bad-t);font-weight:600}
.stalebar{background:var(--bad);color:var(--on-bad);padding:10px 20px;font-size:14px;font-weight:500}
body.stale main,body.stale .chips,body.stale .sw{opacity:.45;filter:grayscale(1)}
.dev button.d{margin-left:auto}
/* 확인 대화상자 */
dialog{border:0;border-radius:20px;padding:24px;width:min(400px,calc(100vw - 32px));background:var(--card);color:var(--fg);box-shadow:var(--sh3)}
dialog::backdrop{background:var(--scrim)}
dialog h2{font-size:18px;font-weight:700;margin:0 0 8px}
dialog p{margin:0 0 20px;color:var(--fg2)}
dialog .row button{flex:1}
.toast{position:fixed;left:50%;bottom:24px;transform:translate(-50%,8px);background:var(--toast);color:var(--on-toast);padding:14px 20px;border-radius:14px;font-size:15px;font-weight:500;box-shadow:var(--sht);opacity:0;transition:opacity .2s var(--ease),transform .2s var(--ease);pointer-events:none;max-width:calc(100vw - 32px)}
.toast.on{opacity:1;transform:translate(-50%,0)}
</style></head><body>
<header>
 <div class="top"><h1>DoorKey</h1>
  <span class="row chips">
   <span id="cWifi" class="chip"><span class="dot"></span>Wi-Fi</span>
   <span id="cBle" class="chip"><span class="dot"></span>BLE</span>
   <span id="cSt" class="chip"><span class="dot"></span>SmartThings</span>
  </span>
  <span class="sp"></span>
  <span id="age" class="age">연결 중…</span>
  <label class="sw"><input type="checkbox" id="autoSw" role="switch"><span>자동 열기</span></label>
 </div>
 <div id="staleBar" class="stalebar hide"></div>
 <nav id="nav"></nav>
</header>
<main>
 <div id="banners"></div>

 <section id="t-home">
  <div id="devCards"></div>
  <div class="card"><h2>마지막 문 열기</h2><div id="lastCmd" class="mute">아직 연 적 없음</div>
   <div class="row mt"><button class="b" onclick="testUnlock(this)">문 열기 테스트</button></div></div>
 </section>

 <section id="t-dev" class="hide">
  <div class="card"><h2>새 폰 등록</h2>
   <div class="row"><input id="enName" placeholder="이름 (예: 아름 아이폰)" maxlength="12" style="flex:1"><button class="b p" id="enBtn" onclick="enroll(this)">등록 시작</button></div>
   <div id="enBox" class="hide mt"><div id="enMsg" class="banner"></div><button class="b" onclick="post('/api/enroll/cancel',{},this)">등록 취소</button></div>
   <ol class="steps mute small">
    <li>등록 시작을 누르면 2분 동안 폰의 블루투스 목록에 <b>DoorKey</b>라는 키보드로 보입니다.</li>
    <li><b>아이폰</b>: 설정 › Bluetooth › 기타 기기 › DoorKey › 페어링</li>
    <li><b>갤럭시</b>: 설정 › 연결 › 블루투스 › 스캔 › DoorKey › 등록</li>
    <li>등록이 끝나면 폰의 블루투스 목록에서 DoorKey를 <b>삭제</b>해도 됩니다. 신원 키(IRK)는 이미 저장됐습니다.</li>
    <li>아래 목록의 <b>폰 주소</b>가 폰의 블루투스 주소와 같은지 확인하세요. (아이폰: 설정 › 일반 › 정보 / 갤럭시: 설정 › 휴대전화 정보 › 상태 정보) 다르면 다른 폰이 끼어든 것이니 삭제하세요.</li>
   </ol></div>
  <div class="card"><h2>등록된 폰</h2><div id="devList"></div></div>
  <div class="card"><h2>갤럭시 비컨 앱</h2><div id="appDiag" class="mute">감지된 비컨 없음</div>
   <div class="help">DoorKey 비컨 앱을 켠 갤럭시가 등록된 폰으로 해석되면 "해석됨"으로 표시됩니다.</div></div>
  <div class="card"><h2>IRK 직접 추가</h2>
   <div class="help">다른 DoorKey에서 내보낸 폰을 옮길 때 씁니다. 보통은 위의 등록을 쓰세요.</div>
   <div class="grid"><div><label>이름</label><input id="mName" maxlength="12"></div>
   <div><label>IRK (16진수 32자)</label><input id="mIrk" class="mono" placeholder="00112233445566778899aabbccddeeff"></div></div>
   <div class="row mt"><button class="b" onclick="addManual(this)">추가</button></div></div>
 </section>

 <section id="t-set" class="hide">
  <div class="card"><h2>판정 설정</h2>
   <div class="help">현황 탭의 그래프와 '최대 공백'을 보면서 맞추세요. 점선 두 개가 귀가·이탈 기준입니다.</div>
   <div id="pForm"></div>
   <div class="row mt"><button class="b p" onclick="saveParams(this)">저장</button></div></div>
 </section>

 <section id="t-st" class="hide">
  <div class="card"><h2>상태</h2><div id="stState" class="kv"></div>
   <div class="row mt"><button class="b" onclick="post('/api/st/check',{},this)">연결 확인</button><button class="b" onclick="post('/api/st/refresh',{},this)">토큰 갱신</button><button class="b" onclick="testUnlock(this)">문 열기 테스트</button></div></div>
  <div class="card"><h2>1. OAuth 앱 정보</h2>
   <div class="help">SmartThings CLI로 만든 OAuth-In 앱의 값입니다. 만드는 방법은 README를 보세요.</div>
   <label>Client ID</label><input id="sCid" class="mono">
   <label>Client Secret</label><input id="sCsec" class="mono" placeholder="(저장됨 — 바꿀 때만 입력)">
   <label>Redirect URI</label><input id="sRedir" class="mono">
   <div class="row mt"><button class="b" onclick="saveSt(this)">저장</button></div></div>
  <div class="card"><h2>2. 인증</h2>
   <div class="row"><a id="authLink" target="_blank" rel="noopener"><button class="b">SmartThings 인증 페이지 열기</button></a></div>
   <label>인증 뒤 이동한 페이지의 주소(또는 code 값)를 붙여넣으세요</label>
   <textarea id="sCode" rows="3" class="mono"></textarea>
   <div class="row mt"><button class="b p" onclick="sendCode(this)">토큰 발급</button></div></div>
  <div class="card"><h2>3. 문 열기 명령</h2>
   <div class="grid"><div><label>Device ID</label><input id="sDev" class="mono"></div>
   <div><label>Component</label><input id="sComp" class="mono"></div>
   <div><label>Capability</label><input id="sCap" class="mono"></div>
   <div><label>Command</label><input id="sCmd" class="mono"></div></div>
   <label>Arguments (JSON 배열)</label><input id="sArgs" class="mono">
   <div class="help">도어락을 직접 부를 수 없으면 가상 스위치를 거치세요: Device ID = 가상 스위치, Capability = switch, Command = on</div>
   <div class="row mt"><button class="b" onclick="saveSt(this)">저장</button></div></div>
  <div class="card"><h2>4. 폰 위치로 외출 확인</h2>
   <div class="help">위치 기기 ID를 넣은 폰은 블루투스가 끊긴 뒤 SmartThings 위치가 '외출'로 바뀌어야 외출로 봅니다. 집 안에서 신호만 끊긴 경우에는 문이 열리지 않습니다. 비워 두면 블루투스만으로 판단합니다.</div>
   <div id="presList" class="mt"></div>
   <label class="ck mt"><input type="checkbox" id="p_presFallback"> SmartThings를 조회하지 못하면 블루투스만으로 판단</label>
   <div class="help">끄면(기본) 조회가 안 되는 동안은 외출로 바꾸지 않아 귀가해도 문이 열리지 않고, 대신 알림을 보냅니다.</div>
   <div class="row mt"><button class="b" onclick="savePres(this)">저장</button><button class="b" onclick="post('/api/pres/check',{},this)">지금 조회</button></div>
   <details class="mt"><summary class="mute">위치 기기 ID 찾는 법</summary><ol class="steps mute small">
    <li>폰의 SmartThings 앱에서 이 폰의 위치 사용을 켜고, 앱 위치 권한을 '항상 허용'으로 둡니다.</li>
    <li>my.smartthings.com/advanced › Devices에서 폰 이름의 기기를 엽니다. (Capability에 presenceSensor가 있는 기기)</li>
    <li>Device ID(8-4-4-4-12자리)를 복사해 위 칸에 붙여넣고 저장합니다. 칸 아래에 '집' 또는 '외출'이 나오면 정상입니다.</li></ol></details></div>
 </section>

 <section id="t-sys" class="hide">
  <div class="card"><h2>정보</h2><div id="sysInfo" class="kv"></div></div>
  <div class="card"><h2>알림 (ntfy 등)</h2>
   <label>POST URL</label><input id="ntfy" class="mono" placeholder="https://ntfy.sh/내-비밀-토픽">
   <label class="mt">접근 토큰 (선택)</label><input id="ntfyTok" class="mono" placeholder="tk_… (ntfy 계정에서 토픽을 잠갔을 때)" autocomplete="off">
   <div class="help">토큰이 없으면 토픽 이름을 아는 사람은 누구나 알림을 읽고(귀가 시각) 명령을 보낼 수 있습니다. 긴 무작위 토픽 이름을 쓰거나, ntfy 계정에서 토픽을 예약하고 토큰을 넣으세요. 알림·명령 토픽 둘 다에 씁니다.</div>
   <div class="help">꼭 알아야 할 것만 보냅니다: 문 열기 실패, SmartThings 인증 만료, 위치 조회 불가로 문을 못 여는 상태, 업데이트 되돌림, 네트워크 연결 시 웹 UI 주소. ntfy 앱에서 같은 토픽을 구독하세요. 비우면 보내지 않습니다.</div>
   <div class="row mt"><button class="b" onclick="saveNtfy(this)">저장</button><button class="b" onclick="post('/api/ntfy/test',{},this)">테스트</button></div></div>
  <div class="card"><h2>Heartbeat (살아 있음 확인)</h2>
   <label>Ping URL</label><input id="hb" class="mono" placeholder="https://hc-ping.com/…">
   <div class="help">5분마다 이 주소를 호출합니다. healthchecks.io에서 체크를 만들고(Period 5분, Grace 10분) Ping URL을 넣으면, DoorKey가 꺼지거나 Wi-Fi가 끊겼을 때 healthchecks.io가 알려 줍니다. 비우면 끕니다.</div>
   <div id="hbState" class="mute small mt"></div>
   <div class="row mt"><button class="b" onclick="saveHb(this)">저장</button></div></div>
  <div class="card"><h2>ntfy로 명령 받기</h2>
   <label>명령 토픽 URL</label><input id="cmd" class="mono" placeholder="https://ntfy.sh/내-비밀-명령-토픽">
   <div class="help">이 토픽에 <b>update</b>(새 버전 설치), <b>check</b>(확인만), <b>status</b>, <b>reboot</b>를 보내면 15초(외출 중엔 1분) 안에 실행하고 결과를 알림 토픽으로 답합니다. 알림 토픽과 다른, 추측하기 어려운 이름을 쓰세요. 토픽을 아는 사람은 누구나 보낼 수 있으므로 문 열기 명령은 없습니다.</div>
   <div id="cmdState" class="mute small mt"></div>
   <div class="row mt"><button class="b" onclick="saveCmd(this)">저장</button></div></div>
  <div class="card"><h2>귀가 기록 (Google Drive)</h2>
   <label>업로드 URL (Apps Script 웹 앱)</label><input id="trace" class="mono" placeholder="https://script.google.com/macros/s/…/exec?k=비밀값">
   <div class="help">귀가·외출·로그를 기기에 하루 한 파일로 남기고(재부팅해도 유지), 이 주소가 있으면 15분마다 Drive로 올립니다. 외출 중인 사람이 있으면 미룹니다. 설치는 README의 '귀가 기록' 참고. 비우면 기기에만 저장합니다.</div>
   <div id="traceState" class="mute small mt"></div>
   <div class="row mt"><button class="b" onclick="saveTrace(this)">저장</button><button class="b" onclick="post('/api/trace/upload',{},this)">지금 올리기</button><button class="b" onclick="loadTraceFiles(this)">파일 목록</button></div>
   <div id="traceFiles" class="kv mt"></div></div>
  <div class="card"><h2>Wi-Fi</h2>
   <div class="grid"><div><label>SSID (2.4GHz)</label><input id="wSsid"></div><div><label>비밀번호</label><input id="wPass" type="password"></div></div>
   <div class="row mt"><button class="b" onclick="saveWifi(this)">저장 후 재부팅</button></div></div>
  <div class="card"><h2>관리자 비밀번호</h2>
   <input id="aPass" type="password" placeholder="새 비밀번호 (6자 이상)">
   <div class="row mt"><button class="b" onclick="saveAdmin(this)">변경</button></div></div>
  <div class="card"><h2>백업 / 복원</h2>
   <div class="help">등록된 폰(IRK)·판정 설정·SmartThings 앱 정보를 담습니다 (토큰 제외). IRK가 들어 있으니 안전한 곳에 보관하세요.</div>
   <div class="row mt"><a href="/api/export" download="doorkey-backup.json"><button class="b">내보내기</button></a>
   <input type="file" id="impFile" accept=".json" style="flex:1"><button class="b" onclick="doImport(this)">가져오기</button></div></div>
  <div class="card"><h2>펌웨어 업데이트</h2><div id="updBox" class="kv"></div>
   <div class="row mt"><button class="b" onclick="post('/api/upd/check',{},this)">지금 확인</button><button class="b p hide" id="updBtn" onclick="doUpd(this)">설치</button></div>
   <div class="help">1시간마다 새 버전을 확인합니다 (외출 중인 사람이 있을 때는 건너뜀). 새 버전이 있으면 여기와 화면 위에 표시됩니다. 서명이 맞는 펌웨어만 설치하며, 새 버전이 제대로 동작하지 않으면 이전 버전으로 되돌립니다.</div>
   <details class="mt"><summary class="mute">파일로 직접 올리기</summary>
    <div class="help">릴리스의 DoorKey.bin 또는 Actions 빌드의 _ota.bin (_full.bin은 USB 전용)</div>
    <div class="row mt"><input type="file" id="fwFile" accept=".bin" style="flex:1"><button class="b" onclick="doOta(this)">업로드</button></div>
    <div id="otaMsg" class="mute small"></div></details></div>
  <div class="card"><h2>재부팅</h2>
   <div class="help">약 20초 동안 귀가 감지와 웹 화면이 멈춥니다.</div>
   <div class="row mt"><button class="b" onclick="doReboot(this)">재부팅</button></div></div>
  <div class="card"><h2>설정 초기화</h2>
   <div class="help">등록된 폰·SmartThings 인증·판정 설정을 모두 지웁니다. 되돌릴 수 없으니 먼저 백업을 내보내세요.</div>
   <div class="row mt"><button class="b d" onclick="doFactory(this)">설정 초기화…</button></div></div>
 </section>

 <section id="t-log" class="hide">
  <div class="card"><div class="row"><h2 style="margin:0">로그</h2><span class="sp"></span><button class="b" onclick="copyLog()">복사</button></div>
  <div id="log" class="log mt"></div></div>
 </section>
</main>
<dialog id="dlg"><form method="dialog">
 <h2 id="dlgT"></h2><p id="dlgM"></p>
 <div id="dlgTypeBox" class="hide"><label id="dlgTypeL" for="dlgType"></label><input id="dlgType" autocomplete="off"></div>
 <div class="row mt"><button value="cancel" class="b" id="dlgNo">취소</button><button value="ok" class="b" id="dlgYes"></button></div>
</form></dialog>
<div id="toast" class="toast"></div>
<script>
const TABS=[["home","현황"],["dev","폰"],["set","설정"],["st","SmartThings"],["sys","시스템"],["log","로그"]];
const ST={home:"재실",away:"외출",unseen:"미감지",unknown:"미확인"};
const STALE_SEC=6;  // 이 시간 넘게 응답이 없으면 화면을 흐리게 (BLE와 무선 공유라 2~3초 지연은 정상)
let tab="home",S=null,CFG=null,logId=0,logLines=[],lastOk=0,inflight=false;
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function toast(m){const t=$("toast");t.textContent=m;t.classList.add("on");clearTimeout(t._h);t._h=setTimeout(()=>t.classList.remove("on"),3000)}
function ago(s){if(s<0||s==null)return"—";if(s<60)return s+"초 전";if(s<3600)return Math.floor(s/60)+"분 전";if(s<86400)return Math.floor(s/3600)+"시간 전";return Math.floor(s/86400)+"일 전"}
function dur(s){if(s<60)return s+"초";if(s<3600)return Math.floor(s/60)+"분";return Math.floor(s/3600)+"시간 "+Math.floor(s%3600/60)+"분"}
// 요청마다 시간 제한 (ESP가 꺼져 있을 때 요청이 쌓이지 않게)
async function api(url,body,ms=4000){const ac=new AbortController(),tm=setTimeout(()=>ac.abort(),ms);
 const o=body===undefined?{signal:ac.signal}:{method:"POST",headers:{"Content-Type":"application/json","X-DoorKey":"1"},body:JSON.stringify(body),signal:ac.signal};
 try{const r=await fetch(url,o);let j={};try{j=await r.json()}catch(e){}if(!r.ok||j.ok===false){throw new Error(j.err||("HTTP "+r.status))}return j}finally{clearTimeout(tm)}}
function errText(e){if(e.name==="AbortError")return"응답 없음 — DoorKey 전원과 Wi-Fi를 확인하세요";if(e instanceof TypeError)return"DoorKey에 연결할 수 없음 — 같은 Wi-Fi인지 확인하세요";return"실패: "+e.message}
// 누르는 즉시 버튼을 잠그고 진행 표시. hold(ms)만큼 완료 후에도 잠가 연타 방지
async function post(url,body,btn,hold){if(btn){if(btn.disabled)return;btn.disabled=true;btn.classList.add("busy")}
 try{const j=await api(url,body||{},8000);toast(j.msg||"완료");refresh();return j}catch(e){toast(errText(e))}
 finally{if(btn){btn.classList.remove("busy");if(hold)setTimeout(()=>btn.disabled=false,hold);else btn.disabled=false}}}
// 확인 대화상자: 동사형 버튼, 기본 포커스는 취소, Esc = 취소. type을 주면 그 단어를 입력해야 실행
function ask({title,msg,ok,danger=true,type}){return new Promise(res=>{const d=$("dlg"),y=$("dlgYes"),ti=$("dlgType");
 $("dlgT").textContent=title;$("dlgM").textContent=msg;y.textContent=ok;y.className="b "+(danger?"dd":"p");
 $("dlgTypeBox").classList.toggle("hide",!type);ti.value="";
 if(type){$("dlgTypeL").textContent=`실행하려면 "${type}"를 입력하세요`;y.disabled=true;ti.oninput=()=>y.disabled=ti.value.trim()!==type}else{y.disabled=false;ti.oninput=null}
 d.returnValue="cancel";d.onclose=()=>res(d.returnValue==="ok");d.showModal();$("dlgNo").focus()})}

function buildNav(){$("nav").innerHTML=TABS.map(([k,v])=>`<button data-k="${k}" class="${k==tab?"on":""}">${v}</button>`).join("");
 $("nav").querySelectorAll("button").forEach(b=>b.onclick=()=>{tab=b.dataset.k;buildNav();TABS.forEach(([k])=>$("t-"+k).classList.toggle("hide",k!=tab));if(tab=="set"||tab=="st"||tab=="sys")loadCfg();render()})}

function chip(el,cls,txt){el.className="chip "+cls;el.innerHTML='<span class="dot"></span>'+txt}

function render(){if(!S)return;
 chip($("cWifi"),S.ap?"warn":(S.rssi?"ok":"bad"),S.ap?"설정 AP":("Wi-Fi "+(S.rssi||"")));
 chip($("cBle"),S.ble.scanning?"ok":(S.enroll.st=="waiting"||S.enroll.st=="connected"?"warn":"bad"),"BLE "+S.ble.rate+"/s");
 const st=S.st;chip($("cSt"),st.broken?"bad":(st.hasToken?"ok":"warn"),st.broken?"ST 재인증 필요":(st.hasToken?"ST 연결":"ST 인증 필요"));
 const sw=$("autoSw");if(document.activeElement!==sw&&!sw.disabled)sw.checked=S.auto;
 let b="";if(S.defaultPass)b+='<div class="banner bad">관리자 비밀번호가 기본값입니다. 시스템 탭에서 바꾸세요.</div>';
 if(st.broken)b+='<div class="banner bad">SmartThings 인증이 만료됐습니다. SmartThings 탭에서 다시 인증하세요.</div>';
 else if(!st.hasToken)b+='<div class="banner">SmartThings 인증 전입니다. 문을 열 수 없습니다.</div>';
 if(!S.auto)b+='<div class="banner">자동 열기가 꺼져 있습니다. 귀가해도 문을 열지 않습니다.</div>';
 const u=S.upd;if(u){if(u.rolled)b+=`<div class="banner bad">직전 업데이트가 정상 동작하지 않아 이전 버전으로 되돌렸습니다 (${esc(u.rolled)}).</div>`;
  if(u.st=="downloading")b+=`<div class="banner info">펌웨어 v${esc(u.latest)} 받는 중 ${u.progress}% — 끝나면 재부팅합니다.</div>`;
  else if(u.st=="available")b+=`<div class="banner info">새 펌웨어 v${esc(u.latest)}가 있습니다. 시스템 탭에서 설치하세요.</div>`;
  if(u.verifying)b+='<div class="banner info">새 펌웨어 동작 확인 중입니다 (약 1분 30초).</div>'}
 $("banners").innerHTML=b;
 if(tab=="home")renderHome();if(tab=="dev")renderDev();if(tab=="st")renderSt();if(tab=="sys")renderSys()}

function renderHome(){const box=$("devCards");
 if(!S.devices.length){box.innerHTML='<div class="card mute">등록된 폰이 없습니다. 폰 탭에서 등록하세요.</div>';}
 else{ if(box.children.length!=S.devices.length||box.dataset.k!=S.devices.map(d=>d.slot).join()){box.dataset.k=S.devices.map(d=>d.slot).join();
  box.innerHTML=S.devices.map(d=>`<div class="card" id="dc${d.slot}"><div class="row"><b class="nm"></b><span class="badge st"></span><span class="sp"></span>
  <span class="nw"><button class="b s" onclick="post('/api/device/state',{slot:${d.slot},away:true},this)">외출로</button><button class="b s" onclick="post('/api/device/state',{slot:${d.slot},away:false},this)">재실로</button></span></div>
  <canvas></canvas><div class="mute small l1"></div><div class="small l2"></div><div class="small l3"></div></div>`).join("")}
  S.devices.forEach(d=>{const c=$("dc"+d.slot);c.querySelector(".nm").textContent=d.name+(d.enabled?"":" (비활성)");
   const s=c.querySelector(".st");s.className="badge st b-"+d.st;s.textContent=ST[d.st]+" · "+dur(d.stFor);
   c.querySelector(".l1").textContent=(d.seenAgo<0?"아직 감지된 적 없음":`마지막 감지 ${ago(d.seenAgo)} · ${d.rssi} dBm (평균 ${d.ema}) · 광고 간격 ${d.itv}ms · 최대 공백 ${d.maxGap}초`)+(d.exitPeak>-127&&d.st!="home"?` · 사라지기 직전 ${d.exitPeak} dBm`:"");
   c.querySelector(".l2").textContent=d.event||"";c.querySelector(".l3").innerHTML=presLine(d);spark(c.querySelector("canvas"),d.spark)})}
 const m=S.st.cmd,okc=m.code>=200&&m.code<300;$("lastCmd").innerHTML=m.code?`<b>${esc(m.who)}</b> · <b class="${okc?"c-ok":"c-bad"}">${okc?"열림":"실패"} (HTTP ${m.code})</b> · 요청 ${m.http}ms · 감지 후 ${m.total}ms · ${ago(m.ago)}<div class="mono mute">${esc(m.body)}</div>`:"아직 연 적 없음"}

function spark(cv,v){const dpr=window.devicePixelRatio||1,w=cv.clientWidth,h=cv.clientHeight;if(!w)return;cv.width=w*dpr;cv.height=h*dpr;const g=cv.getContext("2d");g.scale(dpr,dpr);
 const lo=-105,hi=-35,y=r=>h-(r-lo)/(hi-lo)*h,x=i=>i/(v.length-1)*(w-8)+4,css=getComputedStyle(document.body);
 g.font="10px sans-serif";
 [[S.params.arriveRssi,"귀가","--ok",0],[S.params.exitRssi,"이탈","--warn",1]].forEach(([r,t,c,right])=>{g.strokeStyle=css.getPropertyValue(c);g.globalAlpha=.6;g.setLineDash([4,4]);g.beginPath();g.moveTo(0,y(r));g.lineTo(w,y(r));g.stroke();g.setLineDash([]);g.fillStyle=g.strokeStyle;const lb=t+" "+r;g.fillText(lb,right?w-g.measureText(lb).width-4:4,y(r)-3);g.globalAlpha=1});
 g.fillStyle=css.getPropertyValue("--acc");v.forEach((r,i)=>{if(r>-127){g.beginPath();g.arc(x(i),y(Math.max(lo,Math.min(hi,r))),2.5,0,7);g.fill()}})}

function renderDev(){const e=S.enroll,busy=e.st=="waiting"||e.st=="connected";if(!$("enBtn").classList.contains("busy"))$("enBtn").disabled=busy;
 $("enBox").classList.toggle("hide",e.st=="idle");$("enMsg").className="banner"+(e.st=="failed"?" bad":"");
 $("enMsg").textContent=(busy?`[${e.name}] 남은 ${e.left}초 — `:`[${e.name}] `)+e.msg;
 const L=$("devList");const key=S.devices.map(d=>d.slot+d.name+d.enabled+(d.bkey||"")).join("|");
 // 삭제는 저장과 다른 줄·반대편에 둬서 잘못 누르지 않게
 if(L.dataset.k!==key){L.dataset.k=key;L.innerHTML=S.devices.length?S.devices.map(d=>`<div class="dev">
  <div class="row"><input value="${esc(d.name)}" maxlength="12" style="flex:1;min-width:120px" id="nm${d.slot}">
  <label class="ck"><input type="checkbox" id="en${d.slot}" ${d.enabled?"checked":""}> 사용</label>
  <button class="b" onclick="updDev(${d.slot},this)">저장</button></div>
  <div class="row"><span class="mono mute">${d.idAddr?"폰 주소 "+esc(d.idAddr)+" · ":""}IRK ${esc(d.irk)}</span><span class="sp"></span>
  <button class="b d" onclick="delDev(${d.slot},this)">삭제…</button></div>
  <div class="row"><span class="small">${d.bkey?`비컨 키 <span class="mono" style="user-select:all">${esc(d.bkey)}</span> — 갤럭시 앱에 넣어야 귀가 때 열림`:'<span class="mute">비컨 키 없음 (갤럭시 앱을 쓰면 만들어 넣으세요: 녹음한 신호로 못 열게 함)</span>'}</span><span class="sp"></span>
  ${d.bkey?`<button class="b" onclick="copyKey('${d.bkey}')">복사</button><button class="b" onclick="bkey(${d.slot},false,this)">키 해제…</button>`:`<button class="b" onclick="bkey(${d.slot},true,this)">비컨 키 만들기</button>`}</div></div>`).join(""):'<div class="mute">없음</div>'}
 const a=S.ble.app;$("appDiag").innerHTML=a.ago<0?"감지된 비컨 없음":`${ago(a.ago)} · ${a.rssi} dBm · `+(a.slot>=0?`<b class="c-ok">해석됨 (${esc(a.name)})</b>`+({1:' · <b class="c-ok">시간 코드 맞음</b>',"-1":' · <b class="c-bad">시간 코드 틀림 — 앱의 키·폰 시계 확인</b>',"-2":' · <span class="c-warn">ESP 시각 미동기</span>'}[a.tag]||(S.devices.some(d=>d.slot==a.slot&&d.bkey)?' · <b class="c-bad">시간 코드 없음 — 앱 업데이트·키 입력 필요</b>':'')):'<b class="c-warn">등록되지 않은 폰 — 먼저 등록하세요</b>')}

function renderSt(){const s=S.st;$("stState").innerHTML=[
 ["인증",s.broken?"만료됨 — 아래 2번에서 다시 인증":(s.hasToken?"완료":"아직 안 함")],
 ["액세스 토큰 만료",s.expIn<0?"—":dur(s.expIn)+" 후"],["마지막 갱신",s.refAgo<0?"이번 부팅엔 없음":ago(s.refAgo)+" (HTTP "+s.refCode+")"],
 ["연결 유지",(s.warm?"연결됨":"끊김")+` · 연결 ${s.warmN}회 · 평균 유지 ${s.warmLife}초 · TLS ${s.tls}ms`],
 ["API 호출",(s.calls?`오늘 ${s.calls.today}회`+(s.calls.yday?` · 어제 ${s.calls.yday}회`:""):"—")+(s.calls&&s.calls.block?`<br><b class="c-bad">HTTP ${s.calls.blockCode} 한도 초과 — 주기 조회 ${dur(s.calls.block)} 쉼</b><br><span class="mono">${esc(s.calls.blockMsg)}</span>`:"")],
 ["연결 확인",(s.check.code?`HTTP ${s.check.code} · ${ago(s.check.ago)}`:"아직 안 함")+(s.check.body?`<br><span class="mono">${esc(s.check.body)}</span>`:"")],
 ["인증서 확인",s.tlsFailed?'<b class="c-bad">실패 — 연결 거부 중 (가로채기 의심 또는 인증서 변경)</b>':s.tlsPin?'<span class="c-ok">확인됨</span>':s.tlsInsecure?'<span class="c-warn">내장 목록으로 확인 못 함 — 확인 없이 연결 중</span>':"아직 연결 안 함"],
 ["오류",esc(s.err)||"—"]].map(([k,v])=>`<div>${k}</div><div>${v}</div>`).join("");renderPres()}

// SmartThings 폰 위치
const PRES_STALE=3900,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function fmtT(e){if(!e)return"";const t=new Date(e*1000),p=n=>String(n).padStart(2,"0");return`${p(t.getMonth()+1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`}
// SmartThings 탭의 ID 칸 아래 한 줄: 조회 결과
function presText(d){const p=d.pres;
 if(!d.presId)return["c-mute","블루투스만으로 판단"];
 if(!p||(p.ok<0&&p.try<0))return["c-mute","조회 중…"];
 if(p.ok<0)return["c-bad","조회 실패 — "+(p.err||"HTTP "+p.code)];
 let s="SmartThings 위치: "+(p.val==1?"집":"외출")+(p.since?` (${fmtT(p.since)}부터)`:"")+" · "+ago(p.ok)+" 확인";
 if(p.ok>PRES_STALE)return["c-warn",s+" — 오래됨"+(p.err?` (${p.err})`:"")];
 return[p.val==1?"c-ok":"c-acc",s]}
// 현황 카드 셋째 줄: 상태에 따라 지금 무엇을 기다리는지
function presLine(d){const fb=CFG&&CFG.params.presFallback;
 if(d.st=="unseen"){const C={ble:["c-mute","사라지기 직전 신호가 약해 집 안으로 봅니다 — 귀가해도 열지 않음"],
   waiting:["c-mute","외출 확인 중 — SmartThings 위치가 아직 '집'"],partial:["c-acc","외출 확인 중 — SmartThings '외출' 1회, 한 번 더 확인하면 외출"],
   stale:fb?["c-warn","SmartThings를 조회하지 못해 블루투스만으로 판단"]:["c-warn","SmartThings를 조회하지 못해 외출로 바꾸지 않음 — 귀가해도 열지 않음"]}[d.chk];
  if(!C)return"";return`<b class="${C[0]}">${esc(C[1])}</b>`+(d.presId&&d.pres?`<br><span class="${presText(d)[0]}">${esc(presText(d)[1])}</span>`:"")}
 if(d.st=="away")return`<b class="c-acc">귀가하면 문을 엽니다</b>`+(d.presId&&d.pres?`<br><span class="${presText(d)[0]}">${esc(presText(d)[1])}</span>`:"");
 if(d.presId&&d.pres){const[c,t]=presText(d);return`<span class="${c}">${esc(t)}</span>`}return""}
function renderPres(){const L=$("presList");
 if(!S.devices.length){L.dataset.k="";L.innerHTML='<div class="mute">등록된 폰이 없습니다. 폰 탭에서 먼저 등록하세요.</div>';return}
 const key=S.devices.map(d=>d.slot+":"+d.name+":"+d.presId).join("|");
 if(L.dataset.k!==key){L.dataset.k=key;L.innerHTML=S.devices.map(d=>`<div class="dev"><label for="pi${d.slot}">${esc(d.name)} — 위치 기기 ID</label>
  <input id="pi${d.slot}" class="mono" value="${esc(d.presId)}" placeholder="비우면 블루투스만으로 판단" autocomplete="off" spellcheck="false" autocapitalize="off"><div class="small" id="pr${d.slot}"></div></div>`).join("")}
 S.devices.forEach(d=>{const e=$("pr"+d.slot);if(e){const[c,t]=presText(d);e.className="small "+c;e.textContent=t}})}
function savePres(btn){const items=S.devices.map(d=>{const e=$("pi"+d.slot);return{slot:d.slot,id:e?e.value.trim():""}});
 const bad=items.find(i=>i.id&&!UUID.test(i.id));if(bad){const d=S.devices.find(x=>x.slot==bad.slot);$("pi"+bad.slot).focus();return toast(`${d.name}: ID는 8-4-4-4-12자리 형식이어야 합니다`)}
 post("/api/pres",{items,presFallback:$("p_presFallback").checked},btn)}

function renderSys(){$("sysInfo").innerHTML=[["IP",S.ip],["Wi-Fi",S.ssid+(S.rssi?` (${S.rssi} dBm)`:"")],["가동",dur(S.uptime)],["힙",`${Math.round(S.heap/1024)}KB (최소 ${Math.round(S.minHeap/1024)}KB · 최대 블록 ${Math.round((S.maxBlk||0)/1024)}KB)`],["PSRAM",Math.round(S.psram/1024)+"KB"],
 ["BLE 광고",`${S.ble.adv} (RPA ${S.ble.rpa}, 캐시 ${S.ble.hit}, 누락 ${S.ble.drop})`],["펌웨어",S.fw]].map(([k,v])=>`<div>${k}</div><div>${esc(v)}</div>`).join("");
 const u=S.upd||{},UST={idle:"확인 전",checking:"확인 중…",available:"새 버전 있음",latest:"최신 버전입니다",downloading:`받는 중 ${u.progress}%`,error:"오류"};
 $("updBox").innerHTML=[["현재 버전",S.fw],["최신 릴리스",u.latest||"—"],["마지막 확인",u.checkedAgo<0?"—":ago(u.checkedAgo)],["상태",(UST[u.st]||u.st)+(u.st=="error"&&u.err?" — "+u.err:"")],...(u.notes&&u.st=="available"?[["변경 내용",u.notes]]:[])].map(([k,v])=>`<div>${k}</div><div>${esc(v)}</div>`).join("");
 const h=S.st.hb||{};$("hbState").textContent=!h.on?"꺼짐":h.ago<0?"아직 보내지 않음":`마지막 전송 ${ago(h.ago)} · `+(h.code>=200&&h.code<300?"성공":`실패 (HTTP ${h.code}, 연속 ${h.fails}회)`);
 const cm=S.st.ntfyCmd||{};$("cmdState").textContent=!cm.on?"꺼짐":cm.ago<0?"아직 확인하지 않음":`마지막 확인 ${ago(cm.ago)}`+(cm.code==200?"":` · 실패 (HTTP ${cm.code})`)+(cm.last?` · ${cm.last}`:"");
 const tr=S.st.trace||{};$("traceState").textContent=!tr.mounted?"저장소(FATFS)를 쓸 수 없음 — Partition Scheme 확인":`파일 ${tr.files}개 · ${tr.usedKB}/${tr.totalKB}KB · 이번 부팅 ${tr.lines}줄`+(tr.dropped?` (버림 ${tr.dropped})`:"")+(!tr.on?" · 업로드 꺼짐":` · 미업로드 ${(tr.pending/1024).toFixed(1)}KB`+(tr.ago<0?" · 아직 올리지 않음":` · 마지막 ${ago(tr.ago)} ${tr.msg}`));
 const ub=$("updBtn");ub.classList.toggle("hide",u.st!="available");if(u.st=="available"&&!ub.classList.contains("busy"))ub.textContent=`v${u.latest} 설치`}

const PF=[["귀가 — 외출 중인 폰이 현관에 왔는가"],
 ["arriveRssi","귀가 기준 신호 (dBm)","외출 중 이 값 이상으로 잡히면 귀가. 엘리베이터 앞에서 잰 값보다 5~10 낮게."],
 ["confirmCount","귀가 확인 횟수","5초 안에 이만큼 잡혀야 귀가. 1이 가장 빠름."],
 ["미감지 — 폰이 사라졌는가"],
 ["absentSec","미감지 판정 (초)","이 시간 동안 안 잡히면 미감지. 집 안에서 생기는 '최대 공백'보다 넉넉히 길게."],
 ["외출 — 정말 나갔는가 (위치 기기 ID가 없는 폰에만 적용)"],
 ["exitRssi","이탈 기준 신호 (dBm)","사라지기 직전 최대 신호가 이 값 이상이면 현관을 지나 나간 것으로 봅니다. 그보다 약하면 집 안에서 끊긴 것으로 봅니다."],
 ["exitWindowSec","이탈 판정 구간 (초)","사라지기 전 이 시간 동안의 최대 신호를 봅니다. 최대 300."],
 ["문 열기 제한"],
 ["minAwaySec","최소 외출 (초)","이보다 짧은 외출은 귀가해도 열지 않습니다."],
 ["unlockDelaySec","문 열기 지연 (초)","귀가로 확정한 뒤 이만큼 기다렸다가 엽니다. 엘리베이터 문이 열리자마자 풀려 버린다면 엘리베이터에서 현관까지 걷는 시간으로 맞추세요. 0~30."],
 ["cooldownSec","다시 열기 간격 (초)","문을 연 뒤 이 시간 안에는 다시 열지 않습니다. 둘이 같이 올 때 한 번만 열립니다."],
 ["activeFrom","허용 시작 (시)","0~23"],["activeTo","허용 종료 (시)","1~24. 0~24면 항상 허용"],
 ["requireNewAddr","재생 공격 방지","외출 전에 보던 블루투스 주소가 다시 나타나면 열지 않습니다. 폰 주소는 약 15분마다 바뀌므로 그보다 짧은 외출은 안 열릴 수 있습니다.","b"],
 ["requireStHome","아이폰: SmartThings '집' 확인 후 열기","비컨 키가 없는 폰(아이폰)은 녹음한 신호를 재생하면 열릴 수 있습니다. 켜면 귀가 신호 뒤 SmartThings 위치가 '집'으로 바뀌어야 엽니다(최대 5분 대기). 더 안전하지만 늦게 열릴 수 있습니다. 위치 기기 ID가 있는 폰에만 적용.","b"],
 ["기타"],
 ["keepWarm","연결 미리 유지","외출 중인 사람이 있으면 SmartThings 연결을 열어 둬 문이 더 빨리 열립니다.","b"],
 ["labelAsk","귀가 평가 알림","귀가할 때마다 '일찍 / 정상 / 늦음'(열지 않았으면 '열렸어야 함 / 맞음') 버튼이 달린 알림을 보냅니다. 누른 값은 귀가 기록에 남아 설정을 맞추는 데 씁니다. 버튼은 알림 URL과 명령 토픽이 둘 다 있어야 동작합니다.","b"]];
function renderParams(){$("pForm").innerHTML=PF.map(([k,t,h,ty])=>t===undefined?`<h3>${k}</h3>`:ty=="b"?`<div><label class="ck"><input type="checkbox" id="p_${k}" ${CFG.params[k]?"checked":""}> ${t}</label><div class="help">${h}</div></div>`
 :`<div><label>${t}</label><input id="p_${k}" type="number" inputmode="numeric" value="${CFG.params[k]}"><div class="help">${h}</div></div>`).join("");
 $("p_presFallback").checked=!!CFG.params.presFallback}
async function loadCfg(){try{CFG=await api("/api/config");renderParams();const s=CFG.st;$("sCid").value=s.clientId;$("sCsec").value="";$("sCsec").placeholder=s.hasSecret?"(저장됨 — 바꿀 때만 입력)":"";$("sRedir").value=s.redirect;
 $("sDev").value=s.deviceId;$("sComp").value=s.component;$("sCap").value=s.capability;$("sCmd").value=s.command;$("sArgs").value=s.args;$("ntfy").value=CFG.ntfy;$("ntfyTok").value="";$("ntfyTok").placeholder=CFG.hasNtfyToken?"(저장됨 — 바꿀 때만 입력, 지우려면 '-' 입력)":"tk_… (ntfy 계정에서 토픽을 잠갔을 때)";$("hb").value=CFG.hb||"";$("cmd").value=CFG.cmd||"";$("trace").value=CFG.trace||"";$("wSsid").value=CFG.wifiSsid;authLink()}catch(e){toast("설정 읽기 실패 — "+errText(e))}}
function authLink(){const cid=$("sCid").value.trim(),r=$("sRedir").value.trim();$("authLink").href=`https://api.smartthings.com/oauth/authorize?client_id=${encodeURIComponent(cid)}&response_type=code&redirect_uri=${encodeURIComponent(r)}&scope=${encodeURIComponent("r:devices:* x:devices:*")}`}
["sCid","sRedir"].forEach(i=>$(i).addEventListener("input",authLink));
function saveParams(btn){const o={};PF.forEach(([k,t,,ty])=>{if(t===undefined)return;const e=$("p_"+k);o[k]=ty=="b"?e.checked:parseInt(e.value,10)});post("/api/params",o,btn)}
function saveSt(btn){post("/api/st",{clientId:$("sCid").value.trim(),clientSecret:$("sCsec").value.trim(),redirect:$("sRedir").value.trim(),deviceId:$("sDev").value.trim(),component:$("sComp").value.trim(),capability:$("sCap").value.trim(),command:$("sCmd").value.trim(),args:$("sArgs").value.trim()||"[]"},btn)}
function sendCode(btn){const c=$("sCode").value.trim();if(!c)return toast("인증 후 이동한 페이지 주소를 붙여넣으세요");post("/api/st/code",{code:c},btn).then(j=>{if(j)$("sCode").value=""})}
async function testUnlock(btn){if(await ask({title:"현관문 열기",msg:"지금 현관문이 실제로 열립니다. 도어락의 자동 잠금이 켜져 있는지 확인하세요.",ok:"현관문 열기"}))post("/api/st/test",{},btn,5000)}
function enroll(btn){post("/api/enroll",{name:$("enName").value.trim()},btn)}
async function bkey(s,on,btn){if(!on&&!await ask({title:"비컨 키 해제",msg:"이 폰은 시간 코드 없이도 귀가로 판단합니다 (녹음한 신호 재생에 취약해짐).",ok:"해제"}))return;
 const j=await post("/api/device/bkey",{slot:s,on},btn);if(j&&j.key){copyKey(j.key);toast("키를 만들었습니다 — 갤럭시 앱의 '비컨 키'에 붙여넣으세요 (복사됨)")}}
function copyText(t){if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(t).then(()=>toast("복사됨"),()=>copyOld(t));return}copyOld(t)}
function copyOld(t){const a=document.createElement("textarea");a.value=t;a.setAttribute("readonly","");a.style.position="fixed";a.style.opacity="0";document.body.appendChild(a);a.select();let ok=false;try{ok=document.execCommand("copy")}catch(e){}a.remove();toast(ok?"복사됨":"복사 실패 — 길게 눌러 선택하세요")}
function copyKey(k){copyText(k)}
function updDev(s,btn){post("/api/device/update",{slot:s,name:$("nm"+s).value.trim(),enabled:$("en"+s).checked},btn)}
async function delDev(s,btn){const d=S.devices.find(x=>x.slot==s),n=d?d.name:"기기";
 if(await ask({title:n+" 삭제",msg:"이 폰의 신원 키(IRK)가 지워져 귀가를 감지하지 못하게 됩니다. 다시 쓰려면 블루투스 페어링부터 다시 등록해야 합니다.",ok:n+" 삭제"}))post("/api/device/delete",{slot:s},btn)}
function addManual(btn){post("/api/device/add",{name:$("mName").value.trim(),irk:$("mIrk").value.trim()},btn)}
function saveNtfy(btn){const t=$("ntfyTok").value.trim();post("/api/ntfy",{url:$("ntfy").value.trim(),token:t||"*"},btn)}
function saveHb(btn){post("/api/hb",{url:$("hb").value.trim()},btn)}
function saveCmd(btn){post("/api/cmd",{url:$("cmd").value.trim()},btn)}
function saveTrace(btn){post("/api/trace",{url:$("trace").value.trim()},btn)}
async function loadTraceFiles(btn){try{const a=await api("/api/trace/files",undefined,8000);$("traceFiles").innerHTML=a.length?a.map(f=>`<div><a href="/api/trace/file?d=${f.d}" download="doorkey-${f.d}.jsonl">${f.d}</a></div><div>${(f.size/1024).toFixed(1)}KB${f.up<f.size?` · 미업로드 ${((f.size-f.up)/1024).toFixed(1)}KB`:""}</div>`).join(""):"<div>기록 없음</div><div></div>"}catch(e){toast("목록 읽기 실패 — "+errText(e))}}
async function saveWifi(btn){if(await ask({title:"Wi-Fi 변경",msg:"저장 후 재부팅합니다. SSID나 비밀번호가 틀리면 DoorKey-Setup AP에 접속해 다시 설정해야 합니다.",ok:"저장 후 재부팅",danger:false}))post("/api/wifi",{ssid:$("wSsid").value,pass:$("wPass").value},btn)}
function saveAdmin(btn){const p=$("aPass").value;if(p.length<6)return toast("비밀번호는 6자 이상이어야 합니다");post("/api/admin",{pass:p},btn).then(j=>{if(j){$("aPass").value="";toast("변경됨 — 새 비밀번호로 다시 로그인")}})}
async function doImport(btn){const f=$("impFile").files[0];if(!f)return toast("백업 파일(.json)을 먼저 고르세요");let o;try{o=JSON.parse(await f.text())}catch(e){return toast("백업 파일 형식이 아닙니다 (JSON 오류)")}
 if(await ask({title:"백업 가져오기",msg:"등록된 폰, 판정 설정, SmartThings 앱 정보가 백업 파일 내용으로 바뀝니다. 지금 등록된 폰은 지워집니다.",ok:"덮어쓰기"}))post("/api/import",o,btn)}
function doOta(btn){const f=$("fwFile").files[0];if(!f)return toast("_ota.bin 파일을 먼저 고르세요");btn.disabled=true;btn.classList.add("busy");const fd=new FormData();fd.append("fw",f);const x=new XMLHttpRequest();
 const done=m=>{$("otaMsg").textContent=m;btn.disabled=false;btn.classList.remove("busy")};
 x.upload.onprogress=e=>{$("otaMsg").textContent="업로드 "+Math.round(e.loaded/e.total*100)+"%"};
 x.onload=()=>done(x.status==200&&x.responseText.includes("true")?"완료 — 재부팅합니다":"실패: "+x.responseText);x.onerror=()=>done("업로드 실패 — 연결이 끊겼습니다");x.open("POST","/update");x.setRequestHeader("X-DoorKey","1");x.send(fd)}
async function doUpd(btn){const u=S.upd;if(await ask({title:`v${u.latest} 설치`,msg:`다운로드와 설치에 1분 정도 걸리고 끝나면 재부팅합니다. 그동안 귀가 감지와 문 열기가 멈춥니다. 새 버전이 정상 동작하지 않으면 자동으로 이전 버전(v${S.fw})으로 돌아갑니다.`+(u.notes?` 변경 내용: ${u.notes}`:""),ok:`v${u.latest} 설치`,danger:false}))post("/api/upd/install",{},btn)}
async function doReboot(btn){if(await ask({title:"재부팅",msg:"약 20초 동안 귀가 감지와 웹 화면이 멈춥니다.",ok:"재부팅",danger:false}))post("/api/reboot",{},btn)}
async function doFactory(btn){if(await ask({title:"설정 초기화",msg:"등록된 폰, SmartThings 인증·앱 정보, 판정 설정, 알림 URL, 관리자 비밀번호, Wi-Fi가 모두 지워지고 재부팅합니다. 되돌릴 수 없습니다.",ok:"모두 지우고 초기화",type:"초기화"}))post("/api/factory",{},btn)}
function copyLog(){copyText(logLines.join("\n"))}
$("autoSw").onchange=e=>post("/api/params",{autoEnabled:e.target.checked},e.target);

// 마지막 갱신 표시. 응답이 끊기면 본문을 흐리게 하고 경고
function age(){if(document.hidden)return;const el=$("age"),sb=$("staleBar");
 if(!lastOk){el.textContent="연결 중…";return}
 const s=Math.floor((Date.now()-lastOk)/1000),stale=s>=STALE_SEC;
 el.textContent=stale?"⚠ 연결 끊김":`갱신 ${s}초 전`;el.classList.toggle("bad",stale);
 document.body.classList.toggle("stale",stale);sb.classList.toggle("hide",!stale);
 if(stale)sb.textContent=`DoorKey 응답 없음 — 아래는 ${ago(s)} 데이터입니다. 전원과 Wi-Fi를 확인하세요. 자동으로 다시 연결합니다.`}
async function refresh(){if(inflight)return;inflight=true;
 try{S=await api("/api/status",undefined,5000);lastOk=Date.now();render();if(S.logId>logId)pullLog()}catch(e){}finally{inflight=false;age()}}
async function pullLog(){try{const r=await api("/api/log?since="+logId);r.forEach(e=>{logLines.push(e.t+"  "+e.m);logId=e.id});if(logLines.length>400)logLines=logLines.slice(-400);
 const L=$("log"),bottom=L.scrollHeight-L.scrollTop-L.clientHeight<30;L.textContent=logLines.join("\n");if(bottom)L.scrollTop=L.scrollHeight}catch(e){}}
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh()});
buildNav();loadCfg();refresh();setInterval(()=>{if(!document.hidden)refresh()},2000);setInterval(age,1000);
</script></body></html>)HTML";
