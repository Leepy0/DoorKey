#pragma once
#include <Arduino.h>

// 웹 UI (단일 페이지). 탭: 현황 · 폰 · 문 열기 · 연결 · 관리. 시험: node tools/webui-test/run.mjs
static const char INDEX_HTML[] PROGMEM = R"HTML(<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DoorKey</title>
<script>
// 화면 테마: 이 브라우저에만 저장 (자동 = 폰·PC 설정을 따름). 깜빡임이 없게 가장 먼저 적용
const TQ=matchMedia("(prefers-color-scheme:dark)");
function getTheme(){try{return localStorage.getItem("dk_theme")||"auto"}catch(e){return"auto"}}
function applyTheme(){const t=getTheme();document.documentElement.dataset.theme=t=="auto"?(TQ.matches?"dark":"light"):t}
TQ.addEventListener("change",applyTheme);applyTheme();
</script>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css" media="print" onload="this.media='all'">
<style>
/* 토큰: 중립 회색 + 강조 1색(파랑) + 상태 3색. 간격은 4의 배수, 글자 12·14·16·20, 굵기 400·600 */
:root{color-scheme:light;--bg:oklch(0.966 0.003 248);--card:oklch(1 0 0);--fg:oklch(0.237 0.020 258);--fg2:oklch(0.430 0.028 256);--mute:oklch(0.500 0.025 256);--line:oklch(0.900 0.006 248);--edge:oklch(0.640 0.015 250);--field:oklch(0.985 0.002 248);--chip:oklch(0.945 0.004 248);--off:oklch(0.640 0.015 250);
 --acc:oklch(0.540 0.190 258);--acc-t:oklch(0.510 0.185 258);--acc-w:oklch(0.959 0.020 250);--on-acc:oklch(1 0 0);
 --ok:oklch(0.460 0.120 154);--warn:oklch(0.500 0.120 56);--warn-w:oklch(0.960 0.035 70);--bad:oklch(0.540 0.200 24);--bad-t:oklch(0.510 0.190 24);--bad-w:oklch(0.950 0.030 18);--on-bad:oklch(1 0 0);
 --scrim:oklch(0 0 0 / .56);--press:oklch(0 0 0 / .16);--toast:oklch(0.237 0.020 258);--on-toast:oklch(1 0 0);
 --sh:0 8px 24px oklch(0.155 0.060 261 / .16);--ease:cubic-bezier(.22,.61,.36,1)}
:root[data-theme=dark]{color-scheme:dark;--bg:oklch(0.220 0.012 285);--card:oklch(0.280 0.014 285);--fg:oklch(0.980 0 0);--fg2:oklch(0.840 0.004 286);--mute:oklch(0.740 0.009 286);--line:oklch(0.380 0.018 285);--edge:oklch(0.600 0.015 286);--field:oklch(0.240 0.012 285);--chip:oklch(0.350 0.018 285);--off:oklch(0.560 0.018 286);
 --acc:oklch(0.550 0.190 258);--acc-t:oklch(0.780 0.110 258);--acc-w:oklch(0.340 0.060 267);
 --ok:oklch(0.790 0.150 154);--warn:oklch(0.830 0.140 74);--warn-w:oklch(0.350 0.050 70);--bad:oklch(0.550 0.200 24);--bad-t:oklch(0.780 0.120 21);--bad-w:oklch(0.350 0.070 21);
 --scrim:oklch(0 0 0 / .65);--press:oklch(1 0 0 / .14);--toast:oklch(0.919 0.001 286);--on-toast:oklch(0.247 0.013 285)}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:var(--bg);color:var(--fg);font:400 16px/1.5 "Pretendard Variable",Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",Roboto,sans-serif;font-variant-numeric:tabular-nums;word-break:keep-all;overflow-wrap:anywhere}
b,h1,h2,h3{font-weight:600}
header{position:sticky;top:0;z-index:5;background:var(--card);border-bottom:1px solid var(--line)}
.top{display:flex;align-items:center;gap:8px;padding:12px 16px 4px;max-width:672px;margin:0 auto}
.top h1{font-size:20px;margin:0}
nav{display:flex;max-width:672px;margin:0 auto;padding:0 8px}
nav button{flex:1;background:none;border:0;border-bottom:4px solid transparent;color:var(--mute);min-height:48px;padding:4px 0 0;font:inherit;font-weight:600;white-space:nowrap;cursor:pointer}
nav button[aria-current=page]{color:var(--fg);border-color:var(--acc)}
main{max-width:672px;margin:0 auto;padding:16px 16px 96px}
.card{background:var(--card);border-radius:16px;padding:20px;margin-bottom:12px}
.card h2{font-size:20px;line-height:1.4;margin:0 0 8px}
.card h3{font-size:16px;margin:32px 0 0}
.card h3:first-child{margin-top:0}
.sec{font-size:14px;font-weight:600;color:var(--mute);margin:24px 4px 8px}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sp{flex:1}.mt{margin-top:16px}.mt8{margin-top:8px}
.mute{color:var(--mute)}.small{font-size:14px}
.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;word-break:break-all}
.badge{display:inline-flex;align-items:center;min-height:24px;font-size:14px;font-weight:600;padding:0 8px;border-radius:8px;background:var(--chip);color:var(--fg2);white-space:nowrap}
.badge.warn{background:var(--warn-w);color:var(--fg)}.badge.bad{background:var(--bad);color:var(--on-bad)}
.b-away{color:var(--acc-t);background:var(--acc-w)}
.c-ok{color:var(--ok)}.c-acc{color:var(--acc-t)}.c-warn{color:var(--warn)}.c-bad{color:var(--bad-t)}.c-mute{color:var(--mute)}
canvas{width:100%;height:96px;display:block;border-radius:8px;background:var(--field)}
/* 버튼: 48px. 파랑 주 버튼은 화면마다 하나 */
button.b,a.b{display:inline-flex;align-items:center;justify-content:center;background:var(--chip);color:var(--fg);border:0;border-radius:8px;min-height:48px;padding:0 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
button.b:active:not(:disabled),a.b:active{background-image:linear-gradient(var(--press),var(--press))}
button.p{background:var(--acc);color:var(--on-acc)}
button.d{color:var(--bad-t)}
button.dd{background:var(--bad);color:var(--on-bad)}
button.w{width:100%}
button:disabled{opacity:.4;cursor:default}
button.busy{cursor:progress}
button.busy::after{content:"…"}
:is(button,a,summary,input,select,textarea):focus-visible{outline:2px solid var(--acc-t);outline-offset:2px}
label{display:block;font-size:14px;font-weight:600;color:var(--fg2);margin:16px 0 4px}
input,select,textarea{width:100%;min-height:48px;padding:0 12px;border:1px solid var(--edge);border-radius:8px;background:var(--field);color:var(--fg);font:inherit}
input.mono,textarea.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px}
input::placeholder,textarea::placeholder{color:var(--mute)}
input[aria-invalid=true]{border-color:var(--bad);box-shadow:0 0 0 1px var(--bad)}
textarea{padding:12px}
input[type=file]{padding:8px 12px;min-width:0}
/* 스위치 행: 제목·설명 왼쪽, 스위치 오른쪽. 행 전체가 눌린다 */
.sw{display:flex;align-items:center;gap:16px;min-height:48px;margin:0;color:var(--fg);font-size:16px;cursor:pointer}
.sw>span{flex:1}.sw small{display:block;font-size:14px;font-weight:400;color:var(--mute)}
.sw input{appearance:none;-webkit-appearance:none;flex:none;width:52px;height:32px;min-height:0;padding:0;border:0;border-radius:16px;background:var(--off);position:relative;margin:0;cursor:pointer}
.sw input::after{content:"";position:absolute;top:4px;left:4px;width:24px;height:24px;border-radius:50%;background:#fff;transition:transform .2s var(--ease)}
.sw input:checked{background:var(--acc)}
.sw input:checked::after{transform:translateX(20px)}
.sw input:disabled{opacity:.4}
.sw.mt,.sw+.sw,.fld+.sw,.sw+.fld{margin-top:16px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
.help{font-size:14px;color:var(--mute);margin-top:4px}
.err{font-size:14px;color:var(--bad-t);font-weight:600;margin-top:4px}
.banner{display:flex;align-items:center;gap:12px;flex-wrap:wrap;border-radius:16px;padding:12px 16px;margin-bottom:12px;background:var(--warn-w)}
.banner>span{flex:1 1 200px}
.banner.bad{background:var(--bad-w)}.banner.info{background:var(--acc-w)}
.banner .b{background:var(--card)}
details{margin-top:8px}
summary{cursor:pointer;min-height:48px;display:flex;align-items:center;gap:8px;font-weight:600;color:var(--fg2);list-style:none}
summary::-webkit-details-marker{display:none}
summary::before{content:"";width:8px;height:8px;border-right:2px solid;border-bottom:2px solid;transform:rotate(-45deg);transition:transform .2s var(--ease);margin:0 4px}
details[open]>summary::before{transform:rotate(45deg)}
.kv{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:8px 16px}
.kv>div:nth-child(odd){color:var(--mute)}
.log{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-all;height:50vh;overflow:auto;background:var(--field);border-radius:8px;padding:12px}
.hide{display:none!important}
ol.steps{padding-left:24px;margin:8px 0;font-size:14px;color:var(--fg2)}ol.steps li{margin:8px 0}
/* 오래된 데이터 */
.age{font-size:14px;color:var(--mute);white-space:nowrap}
.age.bad{color:var(--bad-t);font-weight:600}
.stalebar{background:var(--bad);color:var(--on-bad);padding:12px 16px;font-size:14px;font-weight:600}
body.stale .live{opacity:.45}
.savebar{position:fixed;left:0;right:0;bottom:0;z-index:4;background:var(--card);border-top:1px solid var(--line);box-shadow:var(--sh);padding:12px 16px calc(12px + env(safe-area-inset-bottom))}
.savebar .row{max-width:640px;margin:0 auto}
dialog{border:0;border-radius:16px;padding:24px;width:min(400px,calc(100vw - 32px));background:var(--card);color:var(--fg);box-shadow:var(--sh)}
dialog::backdrop{background:var(--scrim)}
dialog h2{font-size:20px;margin:0 0 8px}
dialog p{margin:0 0 20px;color:var(--fg2)}
dialog .row button{flex:1}
.toast{position:fixed;z-index:9;left:50%;bottom:96px;transform:translate(-50%,8px);background:var(--toast);color:var(--on-toast);padding:12px 20px;border-radius:8px;box-shadow:var(--sh);opacity:0;transition:opacity .2s var(--ease),transform .2s var(--ease);pointer-events:none;width:max-content;max-width:calc(100vw - 32px)}
.toast.on{opacity:1;transform:translate(-50%,0)}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important}}
</style></head><body>
<header>
 <div class="top"><h1>DoorKey</h1><span id="health" class="badge">연결 중…</span><span class="sp"></span><span id="age" class="age"></span></div>
 <div id="staleBar" class="stalebar hide" role="alert"></div>
 <nav id="nav" aria-label="메뉴"></nav>
</header>
<main>
 <div id="banners"></div>

 <!-- 현황: 지금 문이 열릴 상태인지, 누가 집에 있는지 -->
 <section id="t-home">
  <div class="card live"><label class="sw"><span><b>자동 열기</b><small id="autoTxt">불러오는 중…</small></span><input type="checkbox" id="autoSw" role="switch" disabled></label></div>
  <div id="devCards" class="live"><div class="card mute">불러오는 중…</div></div>
  <div class="card live"><h2>문 열기</h2><div id="lastCmd" class="small mute">불러오는 중…</div>
   <button class="b p w mt" onclick="openDoor(this)">지금 문 열기</button></div>
  <div class="card live"><h2>연결</h2><div id="linkBox" class="kv"></div></div>
 </section>

 <!-- 폰: 한 사람의 설정은 한 카드에 -->
 <section id="t-phone" class="hide">
  <div id="devList" class="live"><div class="card mute">불러오는 중…</div></div>
  <div class="card"><h2>새 폰 등록</h2>
   <label for="enName">이름</label>
   <div class="row"><input id="enName" placeholder="예: 내 폰" maxlength="12" style="flex:1"><button class="b" id="enBtn" onclick="enroll(this)">등록 시작</button></div>
   <div id="enBox" class="hide mt"><div id="enMsg" class="banner" role="status"></div><button class="b" id="enCancel" onclick="post('/api/enroll/cancel',{},this)">등록 취소</button></div>
   <details><summary>등록 방법</summary><ol class="steps">
    <li>등록 시작을 누르면 2분 동안 폰의 블루투스 목록에 <b>DoorKey</b>라는 키보드로 보입니다.</li>
    <li><b>아이폰</b>: 설정 › Bluetooth › 기타 기기 › DoorKey › 페어링</li>
    <li><b>갤럭시</b>: 설정 › 연결 › 블루투스 › 스캔 › DoorKey › 등록</li>
    <li>등록된 폰 카드의 <b>블루투스 정보</b>에 나온 폰 주소가 실제 폰과 같은지 확인하세요 (아이폰: 설정 › 일반 › 정보, 갤럭시: 설정 › 휴대전화 정보 › 상태 정보). 다르면 다른 폰이 끼어든 것이니 삭제하세요.</li>
    <li>끝나면 폰의 블루투스 목록에서 DoorKey를 지워도 됩니다.</li></ol></details></div>
 </section>

 <!-- 문 열기: 판정 규칙 전부 -->
 <section id="t-rule" class="hide"><div id="pForm"><div class="card mute">불러오는 중…</div></div></section>

 <!-- 연결: 바깥 서비스와 Wi-Fi -->
 <section id="t-conn" class="hide">
  <div class="card"><h2>SmartThings</h2><div id="stState" class="kv live"></div>
   <div class="row mt"><button class="b" onclick="post('/api/st/check',{},this)">연결 확인</button><button class="b" onclick="post('/api/pres/check',{},this)">폰 위치 조회</button></div>
   <details><summary>연결 상세</summary><div id="stMore" class="kv live"></div>
    <div class="row mt"><button class="b" onclick="post('/api/st/refresh',{},this)">토큰 갱신</button></div></details>
   <details id="authBox"><summary>인증 다시 하기</summary>
    <ol class="steps"><li>인증 페이지를 열어 삼성 계정으로 로그인하고 집을 고른 뒤 허용합니다.</li><li>이동한 페이지의 주소 전체를 아래에 붙여 넣고 토큰을 발급합니다.</li></ol>
    <a id="authLink" class="b" target="_blank" rel="noopener">인증 페이지 열기</a>
    <label for="sCode">이동한 페이지의 주소 (또는 code 값)</label><textarea id="sCode" rows="3" class="mono"></textarea>
    <div class="row mt"><button class="b" onclick="sendCode(this)">토큰 발급</button></div></details>
   <details><summary>앱 정보와 문 열기 명령</summary>
    <div class="help">처음 설치하거나 도어락을 바꿀 때만 고칩니다. 만드는 방법은 README를 보세요.</div>
    <label for="sCid">Client ID</label><input id="sCid" class="mono" autocomplete="off">
    <label for="sCsec">Client Secret</label><input id="sCsec" class="mono" autocomplete="off">
    <label for="sRedir">Redirect URI</label><input id="sRedir" class="mono">
    <label for="sDev">도어락 Device ID</label><input id="sDev" class="mono">
    <div class="grid"><div><label for="sComp">Component</label><input id="sComp" class="mono"></div>
    <div><label for="sCap">Capability</label><input id="sCap" class="mono"></div>
    <div><label for="sCmd">Command</label><input id="sCmd" class="mono"></div>
    <div><label for="sArgs">Arguments (JSON)</label><input id="sArgs" class="mono"></div></div>
    <div class="help">도어락을 직접 부를 수 없으면 가상 스위치를 거치세요: Capability는 switch, Command는 on.</div>
    <div class="row mt"><button class="b" onclick="saveSt(this)">저장</button></div></details></div>

  <div class="card"><h2>텔레그램 봇</h2><div id="botState" class="kv live"></div>
   <label class="sw mt"><span><b>귀가할 때마다 평가 묻기</b><small>일찍·정상·늦음 버튼이 달린 메시지를 보냅니다. 알림과 명령 주소가 둘 다 있어야 합니다.</small></span><input type="checkbox" id="labelAsk" role="switch" disabled></label>
   <div class="row mt"><button class="b" onclick="post('/api/ntfy/test',{},this)">알림 테스트</button><button class="b" onclick="post('/api/trace/upload',{},this)">기록 지금 올리기</button></div>
   <details id="botBox"><summary>봇 주소</summary>
    <div class="help">봇 서버 주소입니다. 비우면 그 기능을 끕니다. 주소에 비밀값이 들어 있으니 남에게 보여 주지 마세요.</div>
    <label for="ntfy">알림 보내기</label><input id="ntfy" class="mono" placeholder="https://….workers.dev/ntfy/비밀경로" autocomplete="off">
    <label for="cmd">명령 받기</label><input id="cmd" class="mono" placeholder="https://….workers.dev/cmd/비밀경로" autocomplete="off">
    <div class="help">상태, 업데이트, 재부팅 명령만 받습니다. 문 열기 명령은 받지 않습니다.</div>
    <label for="trace">귀가 기록 올리기</label><input id="trace" class="mono" placeholder="https://….workers.dev/trace?k=비밀값" autocomplete="off">
    <label for="ntfyTok">접근 토큰 (ntfy.sh를 직접 쓸 때만)</label><input id="ntfyTok" class="mono" autocomplete="off">
    <div class="row mt"><button class="b" onclick="saveBot(this)">저장</button></div></details></div>

  <div class="card"><h2>꺼짐 감시</h2><div id="hbState" class="small mute live"></div>
   <div class="help">DoorKey가 꺼지거나 인터넷이 끊기면 healthchecks.io가 대신 알려 줍니다.</div>
   <details><summary>감시 주소</summary><label for="hb">Ping URL</label><input id="hb" class="mono" placeholder="https://hc-ping.com/…" autocomplete="off">
    <div class="help">5분마다 호출합니다. healthchecks.io에서 Period 5분, Grace 10분으로 만드세요. 비우면 끕니다.</div>
    <div class="row mt"><button class="b" onclick="saveHb(this)">저장</button></div></details></div>

  <div class="card"><h2>Wi-Fi</h2><div id="wifiState" class="small mute live"></div>
   <details id="wifiBox"><summary>Wi-Fi 바꾸기</summary><label for="wSsid">이름 (2.4GHz만)</label><input id="wSsid" autocomplete="off"><label for="wPass">비밀번호</label><input id="wPass" type="password" autocomplete="off">
    <div class="row mt"><button class="b" onclick="saveWifi(this)">저장하고 재부팅</button></div></details></div>
 </section>

 <!-- 관리: 기기 자체 -->
 <section id="t-sys" class="hide">
  <div class="card"><h2>펌웨어</h2><div id="updBox" class="kv live"></div>
   <div class="row mt"><button class="b p hide" id="updBtn" onclick="doUpd(this)">설치</button><button class="b" onclick="post('/api/upd/check',{},this)">새 버전 확인</button></div>
   <label class="sw mt"><span><b>새벽에 자동 설치</b><small>새벽 4시대에 모두 집에 있으면 새 버전을 설치합니다. 같은 버전은 한 번만 시도하고, 이상하면 이전 버전으로 되돌립니다.</small></span><input type="checkbox" id="autoUpdate" role="switch" disabled></label>
   <details><summary>파일로 설치</summary><div class="help">릴리스의 DoorKey.bin 또는 빌드의 _ota.bin만 됩니다. _full.bin은 USB 전용입니다.</div>
    <div class="row mt8"><input type="file" id="fwFile" accept=".bin" aria-label="펌웨어 파일" style="flex:1"><button class="b" onclick="doOta(this)">업로드</button></div>
    <div id="otaMsg" class="small mute mt8" role="status"></div></details></div>

  <div class="card"><div class="row"><h2 style="margin:0">로그</h2><span class="sp"></span><button class="b" onclick="copyText(logLines.join('\n'))">복사</button></div>
   <div id="log" class="log mt8" tabindex="0" aria-label="로그">불러오는 중…</div>
   <details id="trBox"><summary>날짜별 귀가 기록 파일</summary><div id="traceState" class="small mute live"></div><div id="traceFiles" class="kv mt8"></div></details></div>

  <div class="card"><h2>화면</h2><label for="theme">밝기</label><select id="theme"><option value="auto">자동 (폰·PC 설정)</option><option value="light">밝게</option><option value="dark">어둡게</option></select></div>

  <div class="card"><h2>관리자 비밀번호</h2><label for="aPass">새 비밀번호 (6자 이상)</label>
   <div class="row"><input id="aPass" type="password" autocomplete="new-password" style="flex:1"><button class="b" onclick="saveAdmin(this)">변경</button></div></div>

  <div class="card"><h2>백업과 복원</h2>
   <div class="help">폰, 문 열기 규칙, 연결 주소를 담습니다. SmartThings 인증은 빠집니다. 폰의 신원 키가 들어 있으니 안전한 곳에 보관하세요.</div>
   <div class="row mt"><a class="b" href="/api/export" download="doorkey-backup.json">백업 내보내기</a></div>
   <label for="impFile">백업 파일로 복원</label>
   <div class="row"><input type="file" id="impFile" accept=".json" style="flex:1"><button class="b" onclick="doImport(this)">가져오기</button></div></div>

  <div class="card"><h2>기기 정보</h2><div id="sysInfo" class="kv live"></div>
   <details><summary>메모리와 블루투스 수신</summary><div id="sysMore" class="kv live"></div></details>
   <div class="row mt"><button class="b" onclick="doReboot(this)">재부팅</button></div></div>

  <div class="card" style="margin-top:32px"><h2>설정 초기화</h2>
   <div class="help">폰, 인증, 규칙, Wi-Fi를 모두 지웁니다. 되돌릴 수 없으니 먼저 백업을 내보내세요.</div>
   <div class="row mt"><button class="b d" onclick="doFactory(this)">설정 초기화…</button></div></div>
 </section>
</main>
<div id="saveBar" class="savebar hide"><div class="row"><b id="saveTxt" role="status"></b><span class="sp"></span><button class="b" onclick="renderParams()">되돌리기</button><button class="b p" onclick="saveParams(this)">저장</button></div></div>
<dialog id="dlg" aria-labelledby="dlgT"><form method="dialog">
 <h2 id="dlgT"></h2><p id="dlgM"></p>
 <div id="dlgTypeBox" class="hide"><label id="dlgTypeL" for="dlgType"></label><input id="dlgType" autocomplete="off"></div>
 <div class="row mt"><button value="cancel" class="b" id="dlgNo">취소</button><button value="ok" class="b" id="dlgYes"></button></div>
</form></dialog>
<div id="toast" class="toast" role="status"></div>
<script>
const TABS=[["home","현황"],["phone","폰"],["rule","문 열기"],["conn","연결"],["sys","관리"]];
const ST={home:"재실",away:"외출",unseen:"미감지",unknown:"미확인"};
const STALE_SEC=6;  // 이 시간 넘게 응답이 없으면 화면을 흐리게 (BLE와 무선 공유라 2~3초 지연은 정상)
let tab="home",S=null,CFG=null,logId=0,logLines=[],lastOk=0,inflight=false,dirty=false,cmdBadAt=0;
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const put=(el,h)=>{if(el._h!==h){el._h=h;el.innerHTML=h}};  // 바뀐 때만 다시 그린다 (누르는 중인 버튼·포커스가 사라지지 않게)
const kv=(el,rows)=>put(el,rows.map(([k,v])=>`<div>${k}</div><div>${v}</div>`).join(""));  // v는 HTML (바깥 값은 esc)
const good=c=>c>=200&&c<300;
function toast(m){const t=$("toast");t.textContent=m;t.classList.add("on");clearTimeout(t._t);t._t=setTimeout(()=>t.classList.remove("on"),3500)}
function dur(s){if(s<60)return s+"초";if(s<3600)return Math.floor(s/60)+"분";if(s<86400)return Math.floor(s/3600)+"시간 "+Math.floor(s%3600/60)+"분";return Math.floor(s/86400)+"일 "+Math.floor(s%86400/3600)+"시간"}
function ago(s){if(s<0||s==null)return"—";if(s<60)return s+"초 전";if(s<3600)return Math.floor(s/60)+"분 전";if(s<86400)return Math.floor(s/3600)+"시간 전";return Math.floor(s/86400)+"일 전"}
function fmtT(e){if(!e)return"";const t=new Date(e*1000),p=n=>String(n).padStart(2,"0");return`${t.getMonth()+1}/${t.getDate()} ${p(t.getHours())}:${p(t.getMinutes())}`}
// 요청마다 시간 제한 (ESP가 꺼져 있을 때 요청이 쌓이지 않게)
async function api(url,body,ms=4000){const ac=new AbortController(),tm=setTimeout(()=>ac.abort(),ms);
 const o=body===undefined?{signal:ac.signal}:{method:"POST",headers:{"Content-Type":"application/json","X-DoorKey":"1"},body:JSON.stringify(body),signal:ac.signal};
 try{const r=await fetch(url,o);let j={};try{j=await r.json()}catch(e){}if(!r.ok||j.ok===false)throw new Error(j.err||("HTTP "+r.status));return j}finally{clearTimeout(tm)}}
function errText(e){if(e.name==="AbortError")return"응답 없음 — DoorKey 전원과 Wi-Fi를 확인하세요";if(e instanceof TypeError)return"DoorKey에 연결할 수 없음 — 같은 Wi-Fi인지 확인하세요";return"실패: "+e.message}
// 요청을 차례로 보낸다. 하나라도 실패하면 거기서 멈추고 알린다. 누르는 즉시 버튼을 잠그고, hold(ms)만큼 뒤까지 잠가 연타를 막는다
async function run(list,btn,msg,hold){if(btn){if(btn.disabled)return;btn.disabled=true;btn.classList.add("busy")}
 try{let j;for(const[u,b]of list)j=await api(u,b||{},8000);toast(msg||j.msg||"완료");refresh();return j}catch(e){toast(errText(e))}
 finally{if(btn){btn.classList.remove("busy");if(hold)setTimeout(()=>btn.disabled=false,hold);else btn.disabled=false}}}
const post=(url,body,btn,hold)=>run([[url,body]],btn,"",hold);
// 확인 대화상자: 동사형 버튼, 기본 포커스는 취소, Esc = 취소. type을 주면 그 단어를 입력해야 실행
function ask({title,msg,ok,danger=true,type}){return new Promise(res=>{const d=$("dlg"),y=$("dlgYes"),ti=$("dlgType");
 $("dlgT").textContent=title;$("dlgM").textContent=msg;y.textContent=ok;y.className="b "+(danger?"dd":"p");
 $("dlgTypeBox").classList.toggle("hide",!type);ti.value="";
 if(type){$("dlgTypeL").textContent=`실행하려면 "${type}"를 입력하세요`;y.disabled=true;ti.oninput=()=>y.disabled=ti.value.trim()!==type}else{y.disabled=false;ti.oninput=null}
 // 입력칸에서 Enter를 누르면 첫 버튼(취소)이 눌리므로, 조건이 맞을 때만 실행으로 돌린다
 ti.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();if(!y.disabled)y.click()}};
 d.returnValue="cancel";d.onclose=()=>res(d.returnValue==="ok");d.showModal();$("dlgNo").focus()})}

function go(k,box){if(!TABS.some(t=>t[0]==k))k="home";const moved=tab!=k;tab=k;if(location.hash!="#"+k)history.pushState(null,"","#"+k);
 $("nav").querySelectorAll("button").forEach(b=>b.dataset.k==k?b.setAttribute("aria-current","page"):b.removeAttribute("aria-current"));
 TABS.forEach(([t])=>$("t-"+t).classList.toggle("hide",t!=k));
 if(!CFG||(!dirty&&(k=="rule"||k=="conn"||k=="sys")))loadCfg();
 render();saveBar();if(moved)scrollTo(0,0);
 if(box){$(box).open=true;$(box).scrollIntoView({block:"center"})}
 if(k=="sys"){const L=$("log");L.scrollTop=L.scrollHeight}}
$("nav").innerHTML=TABS.map(([k,v])=>`<button data-k="${k}">${v}</button>`).join("");
$("nav").onclick=e=>{const k=e.target.dataset.k;if(k)go(k)};
addEventListener("popstate",()=>go(location.hash.slice(1)));

// ---------------------------------------------------------------- 확인할 일 (배너와 위쪽 표시)
// [수준, 문구, 버튼, 탭, 펼칠 칸]. info는 알림일 뿐이라 개수에 넣지 않는다
function issues(){const a=[],st=S.st,c=st.calls||{},u=S.upd||{};
 if(S.ap)a.push(["bad","집 Wi-Fi에 연결되지 않아 설정용 Wi-Fi로 켜져 있습니다.","Wi-Fi 설정","conn","wifiBox"]);
 if(S.defaultPass)a.push(["bad","관리자 비밀번호가 처음 값 그대로입니다.","바꾸기","sys"]);
 const stBad=st.broken||!st.hasToken||c.block>0||st.tlsFailed;
 if(st.broken)a.push(["bad","SmartThings 인증이 만료돼 문을 열 수 없습니다.","다시 인증","conn","authBox"]);
 else if(!st.hasToken)a.push(["bad","SmartThings 인증 전이라 문을 열 수 없습니다.","인증하기","conn","authBox"]);
 if(st.tlsFailed)a.push(["bad","SmartThings 서버를 확인하지 못해 연결을 막았습니다. 문이 열리지 않습니다.","자세히","conn"]);
 if(c.block)a.push(["bad",`SmartThings 호출이 막혔습니다 (HTTP ${c.blockCode}). 문이 안 열릴 수 있습니다. ${dur(c.block)} 뒤 다시 조회합니다.`,"자세히","conn"]);
 if(!S.ble.scanning&&!enrolling())a.push(["bad","블루투스 수신이 멈춰 귀가를 감지하지 못합니다. 5분 넘게 이어지면 스스로 재부팅합니다.","기기 정보","sys"]);
 if(!stBad)S.devices.filter(d=>d.enabled&&d.chk=="stale").forEach(d=>a.push(["warn",`${d.name}의 위치를 조회하지 못해 외출을 확인할 수 없습니다.`,"위치 설정","phone"]));
 S.devices.filter(d=>d.enabled&&d.st=="away"&&d.tagRej>=3).forEach(d=>a.push(["warn",`${d.name}의 귀가 신호를 받았지만 앱 시간 코드가 맞지 않아 열지 않았습니다.`,"폰 설정","phone"]));
 if(!S.auto)a.push(["warn","자동 열기가 꺼져 있어 귀가해도 문을 열지 않습니다."]);
 const cm=st.ntfyCmd||{};if(cm.on&&cm.ago>=0&&cm.code!=200)cmdBadAt=cmdBadAt||Date.now();else cmdBadAt=0;
 if(cmdBadAt&&Date.now()-cmdBadAt>60000)a.push(["warn","텔레그램 봇의 명령을 받지 못하고 있습니다.","봇 설정","conn"]);
 if(st.hb&&st.hb.on&&st.hb.fails>=3)a.push(["warn",`꺼짐 감시 신호를 ${st.hb.fails}번 연달아 보내지 못했습니다.`,"자세히","conn"]);
 if(st.trace&&!st.trace.mounted)a.push(["warn","기록 저장소를 쓸 수 없어 귀가 기록이 남지 않습니다.","자세히","sys","trBox"]);
 if(u.rolled)a.push(["warn",`직전 업데이트가 정상 동작하지 않아 이전 버전으로 되돌렸습니다 (${u.rolled}).`]);
 if(u.st=="downloading")a.push(["info",`펌웨어 v${u.latest} 받는 중 ${u.progress}%. 끝나면 재부팅합니다.`]);
 else if(u.st=="available")a.push(["info",`새 펌웨어 v${u.latest}가 있습니다.`,"보기","sys"]);
 if(u.verifying)a.push(["info","새 펌웨어가 정상인지 확인하는 중입니다 (켜진 뒤 10분쯤)."]);
 return a}
const LV={bad:"⛔ ",warn:"⚠ ",info:"ⓘ "};

function render(){if(!S)return;
 const a=issues(),n=a.filter(i=>i[0]!="info").length,h=$("health");
 h.className="badge"+(a.some(i=>i[0]=="bad")?" bad":n?" warn":"");h.textContent=n?`⚠ 확인 ${n}건`:"✓ 정상";
 // 다른 탭에서는 문을 못 여는 문제만 보여 준다
 put($("banners"),a.filter(i=>tab=="home"||i[0]=="bad").map(([l,m,b,t,x])=>`<div class="banner ${l}"><span>${LV[l]}${esc(m)}</span>${b&&t!=tab?`<button class="b" onclick="go('${t}'${x?`,'${x}'`:""})">${b}</button>`:""}</div>`).join(""));
 if(tab=="home")renderHome();if(tab=="phone")renderPhone();if(tab=="conn")renderConn();if(tab=="sys")renderSys()}

// ---------------------------------------------------------------- 현황
function hoursTxt(p){return p.activeFrom==0&&p.activeTo==24?"하루 종일":p.activeFrom<p.activeTo?`${p.activeFrom}시~${p.activeTo}시에만`:`${p.activeFrom}시~다음 날 ${p.activeTo}시에만`}
function renderHome(){const sw=$("autoSw");if(!sw._busy){sw.disabled=false;sw.checked=S.auto}
 $("autoTxt").textContent=S.auto?(blocked()?`켜져 있지만 ${blocked()}`:"귀가하면 문을 엽니다"+(CFG?` · ${hoursTxt(CFG.params)}`:"")):"꺼짐 — 귀가해도 문을 열지 않습니다";
 const box=$("devCards"),key=S.devices.map(d=>d.slot).join()||"none";
 if(box.dataset.k!==key){box.dataset.k=key;box.innerHTML=S.devices.length?S.devices.map(d=>`<div class="card" id="dc${d.slot}"><div class="row"><h2 class="nm" style="margin:0"></h2><span class="sp"></span><span class="st badge"></span></div>
  <div class="l1 mt8"></div><div class="l2 small mute"></div>
  <details ontoggle="render()"><summary>신호와 수동 변경</summary><canvas role="img" aria-label="최근 60초 신호 세기"></canvas><div class="help l3"></div>
  <div class="row mt"><button class="b" onclick="post('/api/device/state',{slot:${d.slot},away:false},this)">재실로 바꾸기</button><button class="b" onclick="post('/api/device/state',{slot:${d.slot},away:true},this)">외출로 바꾸기</button></div></details></div>`).join("")
  :`<div class="card"><h2>등록된 폰이 없습니다</h2><div class="mute">폰을 등록해야 귀가를 알아보고 문을 엽니다.</div><button class="b mt" onclick="go('phone')">폰 등록하기</button></div>`}
 S.devices.forEach(d=>{const c=$("dc"+d.slot),q=s=>c.querySelector(s);q(".nm").textContent=d.name;
  const s=q(".st");s.className="st badge"+(d.enabled&&d.st=="away"?" b-away":"");s.textContent=d.enabled?`${ST[d.st]} · ${dur(d.stFor)}`:"사용 안 함";
  put(q(".l1"),d.enabled?nowLine(d):'<span class="c-mute">이 폰으로는 문을 열지 않습니다</span>');
  q(".l2").textContent=d.seenAgo<0?"블루투스로 아직 감지된 적 없음":`블루투스 ${ago(d.seenAgo)} 감지 · ${d.rssi} dBm`;
  if(q("details").open){spark(q("canvas"),d.spark,d);
   q(".l3").textContent=[d.event,`평균 ${d.ema} dBm`,`수신 간격 ${(d.itv/1000).toFixed(1)}초`,`집에 있을 때 가장 길게 끊긴 시간 ${d.maxGap}초`,d.exitPeak>-127&&d.st!="home"?`사라지기 직전 ${d.exitPeak} dBm`:""].filter(Boolean).join(" · ")}});
 const m=S.st.cmd;put($("lastCmd"),m.code?`마지막: ${m.who=="테스트"?"웹에서 직접":esc(m.who)} · ${ago(m.ago)} · <b class="${good(m.code)?"c-ok":"c-bad"}">${good(m.code)?"✓ 열림":"✕ 실패"}</b>`+(good(m.code)?` · 감지 후 ${(m.total/1000).toFixed(1)}초`:`<div class="mono mt8">HTTP ${m.code} ${esc(m.body)}</div>`):"켜진 뒤 아직 연 적 없음");
 const st=S.st;kv($("linkBox"),[["Wi-Fi",S.ap?'<span class="c-bad">✕ 설정용 Wi-Fi</span>':S.rssi?`✓ ${S.rssi} dBm`:'<span class="c-bad">✕ 끊김</span>'],
  ["블루투스",S.ble.scanning?`✓ 초당 ${S.ble.rate}건 수신`:enrolling()?"폰 등록 중":'<span class="c-bad">✕ 멈춤</span>'],["SmartThings",stTxt(st)],
  ["텔레그램 봇",cmdTxt(st.ntfyCmd||{})]])}
// SmartThings 문제로 문을 못 여는 상태면 그 문구 (빈 글자 = 정상)
const blocked=()=>{const s=S.st;return s.broken||!s.hasToken||s.tlsFailed?"SmartThings 문제로 지금은 문을 열 수 없습니다":s.calls&&s.calls.block?"SmartThings 호출이 막혀 문이 안 열릴 수 있습니다":""};
const enrolling=()=>S.enroll.st=="waiting"||S.enroll.st=="connected";
function stTxt(s){return s.broken?'<span class="c-bad">✕ 인증 만료</span>':!s.hasToken?'<span class="c-bad">✕ 인증 전</span>':s.tlsFailed?'<span class="c-bad">✕ 서버 확인 실패</span>':s.calls&&s.calls.block?'<span class="c-bad">✕ 호출 막힘</span>':"✓ 인증됨"}
function cmdTxt(c){return!c.on?"꺼짐":c.ago<0?"확인 전":c.code==200?`✓ ${ago(c.ago)} 확인`:`<span class="c-warn">⚠ 연결 실패 (HTTP ${c.code})</span>`}
// SmartThings 폰 위치 조회 결과 한 줄
const PRES_STALE=3900,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function presText(d){const p=d.pres;
 if(!d.presId)return["c-mute","위치 기기 없음 — 블루투스만으로 판단"];
 if(!p||(p.ok<0&&p.try<0))return["c-mute","위치 조회 중…"];
 if(p.ok<0)return["c-warn","⚠ 위치 조회 실패 — "+(p.err||"HTTP "+p.code)];
 const s=`SmartThings 위치 ${p.val==1?"집":"외출"}`+(p.since?` (${fmtT(p.since)}부터)`:"")+` · ${ago(p.ok)} 확인`;
 return p.ok>PRES_STALE?["c-warn","⚠ "+s+" — 오래됨"+(p.err?` (${p.err})`:"")]:["c-mute",s]}
// 지금 돌아오면 문이 열리는지, 아니면 무엇을 기다리는지
function nowLine(d){const fb=CFG&&CFG.params.presFallback,[pc,pt]=presText(d),sub=d.presId?`<div class="small ${pc}">${esc(pt)}</div>`:"";
 if(d.stWait)return`<b>귀가 감지 — SmartThings 위치가 '집'이 되면 엽니다</b>`+sub;
 if(d.st=="away")return S.auto?(blocked()?`<span class="c-warn">⚠ ${blocked()}</span>`:`<b>돌아오면 문을 엽니다</b>`)+sub:`자동 열기가 꺼져 있어 열지 않습니다`+sub;
 if(d.st=="unseen")return({ble:"사라지기 직전 신호가 약해 집 안에 있는 것으로 봅니다",waiting:"외출인지 확인 중 — SmartThings 위치가 아직 '집'입니다",partial:"외출인지 확인 중 — 한 번 더 확인하면 외출로 바꿉니다",
  stale:fb?"위치를 조회하지 못해 블루투스만으로 판단합니다":`<span class="c-warn">⚠ 위치를 조회하지 못해 돌아와도 열지 않습니다</span>`}[d.chk]||"")+sub;
 if(d.st=="unknown")return"켜진 뒤 아직 확인하지 못했습니다"+sub;
 return"집에 있습니다"+sub}
// 이탈 기준은 블루투스로 외출을 판단하는 폰에만 쓰인다
const usesExit=d=>!d.presId||!!(CFG&&CFG.params.presFallback);
function spark(cv,v,d){const dpr=window.devicePixelRatio||1,w=cv.clientWidth,h=cv.clientHeight;if(!w)return;cv.width=w*dpr;cv.height=h*dpr;const g=cv.getContext("2d");g.scale(dpr,dpr);
 const lo=-105,hi=-35,y=r=>h-(r-lo)/(hi-lo)*h,x=i=>i/(v.length-1)*(w-8)+4,css=getComputedStyle(document.documentElement);g.font="12px sans-serif";
 [[S.params.arriveRssi,"귀가 기준","--fg2",0],...(usesExit(d)?[[S.params.exitRssi,"이탈 기준","--mute",1]]:[])].forEach(([r,t,c,right])=>{g.strokeStyle=g.fillStyle=css.getPropertyValue(c);g.setLineDash(right?[2,4]:[8,4]);g.beginPath();g.moveTo(0,y(r));g.lineTo(w,y(r));g.stroke();g.setLineDash([]);const lb=t+" "+r;g.fillText(lb,right?w-g.measureText(lb).width-4:4,y(r)-4)});
 g.fillStyle=css.getPropertyValue("--acc-t");v.forEach((r,i)=>{if(r>-127){g.beginPath();g.arc(x(i),y(Math.max(lo,Math.min(hi,r))),2.5,0,7);g.fill()}})}

// ---------------------------------------------------------------- 폰
function guard(d){const p=CFG&&CFG.params;
 if(d.bkey)return["비컨 앱의 시간 코드로 확인","녹음한 신호로는 열리지 않습니다. 아래 키를 갤럭시 비컨 앱에 넣어야 귀가 때 문이 열립니다."];
 if(p&&p.requireStHome&&d.presId)return["SmartThings 위치로 확인","귀가 신호 뒤 위치가 '집'이어야 엽니다. 갤럭시라면 비컨 키를 만들면 더 확실합니다."];
 return["⚠ 약함","녹음한 신호로 열릴 수 있습니다. 갤럭시는 비컨 키를 만들고, 아이폰은 위치 기기 ID를 넣으세요."]}
function beacon(d){const a=S.ble.app;if(a.slot!=d.slot||a.ago<0)return d.bkey?"비컨 앱 신호: 최근 받은 것 없음":"";
 return`비컨 앱 신호: ${ago(a.ago)} · ${a.rssi} dBm · `+({1:"✓ 시간 코드 맞음","-1":'<b class="c-bad">✕ 시간 코드 틀림 — 앱의 키와 폰 시계 확인</b>',"-2":'<span class="c-warn">⚠ DoorKey 시계를 맞추는 중</span>'}[a.tag]||(d.bkey?'<b class="c-bad">✕ 시간 코드 없음 — 앱에 키를 넣으세요</b>':"해석됨"))}
function renderPhone(){const e=S.enroll,busy=enrolling();if(!$("enBtn").classList.contains("busy"))$("enBtn").disabled=busy;
 $("enBox").classList.toggle("hide",e.st=="idle");$("enCancel").classList.toggle("hide",!busy);$("enMsg").className="banner "+(e.st=="failed"?"bad":"info");
 $("enMsg").textContent=(busy?`${e.name} · 남은 ${e.left}초 — `:`${e.name} — `)+e.msg;
 const L=$("devList"),key=S.devices.map(d=>[d.slot,d.name,d.bkey,d.presId].join("/")).join("|")||"none";
 if(L.dataset.k!==key){L.dataset.k=key;L.innerHTML=S.devices.length?S.devices.map(d=>`<div class="card">
  <h2>${esc(d.name)}</h2>
  <label class="sw"><span>이 폰으로 문 열기</span><input type="checkbox" role="switch" id="en${d.slot}" onchange="enableDev(${d.slot},this)"></label>
  <label for="nm${d.slot}">이름</label><input id="nm${d.slot}" value="${esc(d.name)}" maxlength="12">
  <label for="pi${d.slot}">SmartThings 위치 기기 ID</label><input id="pi${d.slot}" class="mono" value="${esc(d.presId)}" placeholder="비우면 블루투스만으로 판단" autocomplete="off" spellcheck="false" autocapitalize="off"><div class="help" id="pr${d.slot}"></div>
  <div class="row mt"><button class="b" onclick="savePhone(${d.slot},this)">저장</button></div>
  <h3>가짜 신호 막기</h3><div id="gd${d.slot}"></div>
  ${d.bkey?`<div class="mono mt8" style="user-select:all">${esc(d.bkey)}</div><div class="help" id="bc${d.slot}"></div><div class="row mt8"><button class="b" onclick="copyText('${esc(d.bkey)}')">키 복사</button><button class="b" onclick="bkey(${d.slot},false,this)">키 해제…</button></div>`
   :`<div class="help" id="bc${d.slot}"></div><div class="row mt8"><button class="b" onclick="bkey(${d.slot},true,this)">비컨 키 만들기 (갤럭시)</button></div>`}
  <details><summary>블루투스 정보와 삭제</summary><div class="kv small"><div>폰 주소</div><div class="mono">${esc(d.idAddr)||"—"}</div><div>신원 키 (IRK)</div><div class="mono">${esc(d.irk)}</div></div>
  <div class="row mt"><span class="sp"></span><button class="b d" onclick="delDev(${d.slot},this)">폰 삭제…</button></div></details></div>`).join("")
  +`<div class="card"><details style="margin:0"><summary>위치 기기 ID 찾는 법</summary><ol class="steps">
   <li>폰의 SmartThings 앱에서 이 폰의 위치 사용을 켜고, 앱의 위치 권한을 '항상 허용'으로 둡니다.</li>
   <li><a href="https://my.smartthings.com/advanced" target="_blank" rel="noopener" class="c-acc">my.smartthings.com/advanced</a> › Devices에서 폰 이름의 기기를 엽니다 (Capability에 presenceSensor가 있는 기기).</li>
   <li>Device ID를 복사해 위 칸에 넣고 저장합니다. 칸 아래에 '집' 또는 '외출'이 나오면 정상입니다.</li></ol></details></div>`:""}
 S.devices.forEach(d=>{const[c,t]=presText(d),p=$("pr"+d.slot);p.className="help "+c;p.textContent=t;const[g,m]=guard(d);put($("gd"+d.slot),`<div>${g}</div><div class="help">${m}</div>`);put($("bc"+d.slot),beacon(d));const en=$("en"+d.slot);if(!en._busy)en.checked=d.enabled})}
async function enableDev(s,t){const d=S.devices.find(x=>x.slot==s),v=t.checked;t.disabled=t._busy=true;const j=await post("/api/device/update",{slot:s,name:d.name,enabled:v});t.disabled=t._busy=false;if(j)d.enabled=v;else t.checked=!v}
function savePhone(s,btn){const d=S.devices.find(x=>x.slot==s),id=$("pi"+s).value.trim(),name=$("nm"+s).value.trim();
 if(!name){$("nm"+s).focus();return toast("이름을 넣으세요")}
 if(id&&!UUID.test(id)){$("pi"+s).focus();return toast("위치 기기 ID는 8-4-4-4-12자리 형식이어야 합니다")}
 const l=[["/api/device/update",{slot:s,name,enabled:d.enabled}]];if(id!==d.presId)l.push(["/api/pres",{items:[{slot:s,id}]}]);run(l,btn,"저장됨")}
function enroll(btn){const n=$("enName").value.trim();if(!n){$("enName").focus();return toast("이름을 먼저 넣으세요")}post("/api/enroll",{name:n},btn)}
async function bkey(s,on,btn){if(!on&&!await ask({title:"비컨 키 해제",msg:"이 폰은 시간 코드 없이도 귀가로 판단합니다. 녹음한 신호에 더 약해집니다.",ok:"키 해제"}))return;
 const j=await post("/api/device/bkey",{slot:s,on},btn);if(j&&j.key)toast("키를 만들었습니다 — 갤럭시 비컨 앱의 '비컨 키'에 넣으세요")}
async function delDev(s,btn){const d=S.devices.find(x=>x.slot==s),n=d?d.name:"폰";
 if(await ask({title:n+" 삭제",msg:"이 폰의 신원 키가 지워져 귀가를 감지하지 못합니다. 다시 쓰려면 블루투스 페어링부터 새로 해야 합니다.",ok:n+" 삭제"}))post("/api/device/delete",{slot:s},btn)}

// ---------------------------------------------------------------- 문 열기 규칙
// [키, 제목, 설명, 최소, 최대] 숫자 / [키, 제목, 설명] 스위치. 범위는 Store.cpp paramsFromJson과 같게
const RULES=[
 {t:"언제 열까",f:[
  ["activeFrom","시작 (시)","",0,23],["activeTo","끝 (시)","",1,24],
  ["minAwaySec","최소 외출 시간 (초)","이보다 짧게 나갔다 오면 열지 않습니다.",0,7200],
  ["cooldownSec","다시 열기 간격 (초)","문을 연 뒤 이 시간 안에는 또 열지 않습니다. 같이 들어올 때 한 번만 열립니다.",5,600]]},
 {t:"가짜 신호 막기",f:[
  ["requireStHome","SmartThings 위치가 '집'일 때만 열기","비컨 키가 없는 폰(아이폰)에 적용합니다. 최대 5분 기다립니다."],
  ["requireNewAddr","나가기 전과 같은 블루투스 주소면 열지 않기","폰 주소는 약 15분마다 바뀌어, 그보다 짧은 외출은 안 열릴 수 있습니다."]]},
 {t:"귀가 감지",f:[
  ["arriveRssi","귀가 기준 신호 (dBm)","이 값보다 세게 잡히면 귀가로 봅니다. 숫자가 작을수록(-90) 멀리서, 클수록(-70) 가까이 와야 열립니다.",-100,-30],
  ["confirmCount","확인 횟수","5초 안에 이만큼 잡혀야 귀가로 봅니다. 1이 가장 빠릅니다.",1,5],
  ["unlockDelaySec","문 열기 지연 (초)","귀가를 확인한 뒤 기다리는 시간입니다. 보통 0으로 둡니다.",0,30]]},
 {t:"외출 판단",f:[
  ["absentSec","미감지로 바꾸기까지 (초)","이만큼 신호가 없으면 외출인지 확인을 시작합니다. 현황 › 신호의 '가장 길게 끊긴 시간'보다 길게 두세요.",20,1800],
  ["presFallback","위치 조회가 안 되면 블루투스만으로 판단","끄면 조회가 안 되는 동안 외출로 바꾸지 않아, 돌아와도 문이 열리지 않습니다."]]},
 {t:"고급",adv:1,f:[
  ["exitRssi","이탈 기준 신호 (dBm)","사라지기 직전 신호가 이 값보다 셌으면 현관으로 나간 것으로 봅니다.",-100,-30],
  ["exitWindowSec","이탈 신호를 보는 구간 (초)","사라지기 전 이 시간 동안 가장 센 신호를 봅니다.",10,300],
  ["keepWarm","외출 중 SmartThings 연결 미리 열어 두기","켜 두면 문이 더 빨리 열립니다."]]}];
const PF=RULES.flatMap(g=>g.f),FD=Object.fromEntries(PF.map(f=>[f[0],f]));
const isNum=f=>f.length>3;
function secHint(k,v){return k.endsWith("Sec")&&v>=60?` = ${Math.floor(v/60)}분${v%60?` ${v%60}초`:""}`:""}
function fieldHtml(f){const[k,t,h,lo,hi]=f,v=CFG.params[k];
 return isNum(f)?`<div class="fld"><label for="p_${k}">${t}<span id="h_${k}" class="mute">${secHint(k,v)}</span></label><input id="p_${k}" type="number" inputmode="${lo<0?"text":"numeric"}" min="${lo}" max="${hi}" value="${v}" aria-describedby="e_${k}"><div class="err hide" id="e_${k}"></div>${h?`<div class="help">${h}</div>`:""}</div>`
 :`<label class="sw"><span><b>${t}</b><small>${h}</small></span><input type="checkbox" role="switch" id="p_${k}" ${v?"checked":""}></label>`}
function renderParams(){if(!CFG)return;
 $("pForm").innerHTML=RULES.map(g=>{let b=g.f.map(fieldHtml);
  if(g.f[0][0]=="activeFrom")b=[`<div class="grid">${b[0]}${b[1]}</div><div class="help" id="hrs"></div>`,...b.slice(2)];
  if(g.adv)return`<div class="card"><details id="advBox" style="margin:0"><summary>고급</summary><div class="help" id="advNote"></div>${b.join("")}</details></div>`;
  return`<div class="card"><h2>${g.t}</h2>${b.join("")}</div>`}).join("");saveBar()}
function readParams(){const o={};PF.forEach(f=>{const e=$("p_"+f[0]);if(e)o[f[0]]=isNum(f)?(e.value.trim()===""?NaN:Number(e.value)):e.checked});return o}
function saveBar(){const has=CFG&&$("p_arriveRssi");let n=0;
 if(has){const o=readParams();PF.forEach(f=>{const k=f[0];if(o[k]!==CFG.params[k])n++;if(!isNum(f))return;
   const ok=Number.isInteger(o[k])&&o[k]>=f[3]&&o[k]<=f[4],e=$("e_"+k);e.classList.toggle("hide",ok);e.textContent=ok?"":`${f[3]}에서 ${f[4]} 사이의 정수를 넣으세요`;$("p_"+k).setAttribute("aria-invalid",!ok);$("h_"+k).textContent=ok?secHint(k,o[k]):""});
  $("hrs").textContent=o.activeFrom==o.activeTo?"시작과 끝이 같으면 하루 종일 엽니다. 시간대를 다시 확인하세요.":`${hoursTxt(o)} 엽니다. 0시~24시면 항상 엽니다.`;
  const ex=S&&S.devices.length&&!o.presFallback&&S.devices.every(d=>d.presId);$("advNote").textContent=ex?"이탈 신호 두 가지는 지금 쓰이지 않습니다. 모든 폰의 외출을 SmartThings 위치로 확인하고 있습니다.":""}
 $("saveBar").classList.toggle("hide",tab!="rule"||!n);$("saveTxt").textContent=`바꾼 설정 ${n}개`;return n}
$("pForm").addEventListener("input",saveBar);
async function saveParams(btn){const bad=PF.find(f=>isNum(f)&&$("p_"+f[0]).getAttribute("aria-invalid")=="true");
 if(bad){if($("advBox").contains($("p_"+bad[0])))$("advBox").open=true;$("p_"+bad[0]).focus();return toast(`${bad[1]} 값을 확인하세요`)}
 const o=readParams();if(await post("/api/params",o,btn)){Object.assign(CFG.params,o);saveBar()}}
// 스위치 하나짜리 설정은 누르는 즉시 저장하고, 실패하면 되돌린다
function instant(id,key){$(id).onchange=async e=>{const t=e.target,v=t.checked;t.disabled=t._busy=true;const j=await post("/api/params",{[key]:v});t.disabled=t._busy=false;if(j){if(CFG)CFG.params[key]=v;if(key=="autoEnabled")S.auto=v}else t.checked=!v;render()}}
instant("autoSw","autoEnabled");instant("labelAsk","labelAsk");instant("autoUpdate","autoUpdate");

// ---------------------------------------------------------------- 연결
function renderConn(){const s=S.st,c=s.calls||{},k=s.check||{},tr=s.trace||{},h=s.hb||{};
 kv($("stState"),[["상태",stTxt(s)],["오늘 호출",`${c.today||0}회`+(c.yday?` (어제 ${c.yday}회)`:"")],
  ...(c.block?[["호출 막힘",`<span class="c-bad">HTTP ${c.blockCode} · ${dur(c.block)} 뒤 다시 조회</span><div class="mono">${esc(c.blockMsg)}</div>`]]:[]),
  ["연결 확인",k.code?(good(k.code)?`✓ 정상 · ${ago(k.ago)}`:`<span class="c-bad">✕ HTTP ${k.code} · ${ago(k.ago)}</span><div class="mono">${esc(k.body)}</div>`):"이번에 켜진 뒤 안 함"]]);
 kv($("stMore"),[["토큰 만료",s.expIn<0?"—":dur(s.expIn)+" 뒤 (자동 갱신)"],["마지막 갱신",s.refAgo<0?"이번에 켜진 뒤 없음":`${ago(s.refAgo)} (HTTP ${s.refCode})`],
  ["미리 연결",(s.warm?"연결됨":"안 함")+` · ${s.warmN}회 · 평균 ${s.warmLife}초 유지`],["새 연결 시간",s.tls+"ms"],
  ["서버 인증서",s.tlsFailed?'<b class="c-bad">✕ 확인 실패 — 연결 막음 (가로채기 의심 또는 인증서 변경)</b>':s.tlsPin?"✓ 확인됨":s.tlsInsecure?'<span class="c-warn">⚠ 확인 없이 연결 중</span>':"아직 연결 안 함"],["마지막 오류",esc(s.err)||"없음"]]);
 const cm=s.ntfyCmd||{};kv($("botState"),[["알림",CFG?(CFG.ntfy?"켜짐":"꺼짐"):"—"],["명령",cmdTxt(cm)+(cm.on&&cm.last&&cm.last!="새 메시지 없음"?`<div class="small mute">${esc(cm.last)}</div>`:"")],
  ["귀가 기록",!tr.on?"꺼짐":(tr.ago<0?"아직 올리지 않음":`${good(tr.code)?"✓":'<span class="c-warn">⚠</span>'} ${ago(tr.ago)} · ${esc(tr.msg)}`)+(tr.pending?`<div class="small mute">남은 기록 ${(tr.pending/1024).toFixed(1)}KB</div>`:"")]]);
 put($("hbState"),!h.on?"꺼짐":h.ago<0?"아직 신호를 보내지 않음":good(h.code)?`✓ ${ago(h.ago)} 신호 보냄`:`<span class="c-warn">⚠ ${ago(h.ago)} 실패 (HTTP ${h.code}, 연속 ${h.fails}회)</span>`);
 $("wifiState").textContent=S.ap?"집 Wi-Fi에 연결되지 않음 — 설정용 Wi-Fi로 켜져 있음":`${S.ssid} · ${S.rssi} dBm · ${S.ip}`;
 if(!s.hasToken&&!$("authBox")._auto){$("authBox")._auto=1;$("authBox").open=true}}
function authLink(){$("authLink").href=`https://api.smartthings.com/oauth/authorize?client_id=${encodeURIComponent($("sCid").value.trim())}&response_type=code&redirect_uri=${encodeURIComponent($("sRedir").value.trim())}&scope=${encodeURIComponent("r:devices:* x:devices:*")}`}
["sCid","sRedir"].forEach(i=>$(i).addEventListener("input",authLink));
["t-rule","t-conn"].forEach(i=>$(i).addEventListener("input",()=>dirty=true));  // 입력 중인 칸을 다시 읽은 설정으로 덮어쓰지 않게
async function loadCfg(){let c;try{c=await api("/api/config")}catch(e){if(!CFG)$("pForm").innerHTML=`<div class="card"><h2>설정을 읽지 못했습니다</h2><div class="mute">${esc(errText(e))}</div><button class="b mt" onclick="loadCfg()">다시 시도</button></div>`;return}
 if(CFG&&dirty)return;  // 읽는 사이에 입력을 시작했으면 그대로 둔다
 CFG=c;const s=c.st;renderParams();
 $("sCid").value=s.clientId;$("sCsec").value="";$("sCsec").placeholder=s.hasSecret?"저장됨 — 바꿀 때만 입력":"";$("sRedir").value=s.redirect;$("sDev").value=s.deviceId;$("sComp").value=s.component;$("sCap").value=s.capability;$("sCmd").value=s.command;$("sArgs").value=s.args;
 $("ntfy").value=c.ntfy;$("cmd").value=c.cmd||"";$("trace").value=c.trace||"";$("hb").value=c.hb||"";$("ntfyTok").value="";$("ntfyTok").placeholder=c.hasNtfyToken?"저장됨 — 바꿀 때만 입력, 지우려면 -":"없음";$("wSsid").value=c.wifiSsid;
 ["labelAsk","autoUpdate"].forEach(k=>{if(!$(k)._busy){$(k).checked=!!c.params[k];$(k).disabled=false}});authLink();render()}
function saveSt(btn){post("/api/st",{clientId:$("sCid").value.trim(),clientSecret:$("sCsec").value.trim(),redirect:$("sRedir").value.trim(),deviceId:$("sDev").value.trim(),component:$("sComp").value.trim(),capability:$("sCap").value.trim(),command:$("sCmd").value.trim(),args:$("sArgs").value.trim()||"[]"},btn)}
function sendCode(btn){const c=$("sCode").value.trim();if(!c)return toast("인증 뒤 이동한 페이지의 주소를 붙여 넣으세요");post("/api/st/code",{code:c},btn).then(j=>{if(j)$("sCode").value=""})}
// 봇 주소 3개를 한 번에. 바뀐 것만 보낸다 (주소를 저장하면 기기가 바로 한 번 호출하므로)
async function saveBot(btn){if(!CFG)return toast("설정을 아직 읽지 못했습니다");const v=i=>$(i).value.trim(),n=v("ntfy"),c=v("cmd"),t=v("trace"),k=v("ntfyTok");
 if(c&&c==n)return toast("명령 주소는 알림 주소와 달라야 합니다");
 const L={ntfy:["/api/ntfy",{url:n,token:k||"*"}],cmd:["/api/cmd",{url:c}],trace:["/api/trace",{url:t}]},l=[];
 if(n!==CFG.ntfy||k)l.push("ntfy");if(c!==(CFG.cmd||""))l.push("cmd");if(t!==(CFG.trace||""))l.push("trace");
 if(!l.length)return toast("바뀐 주소가 없습니다");
 if(await run(l.map(x=>L[x]),btn,"저장됨")){CFG.ntfy=n;CFG.cmd=c;CFG.trace=t;if(k){CFG.hasNtfyToken=k!="-";$("ntfyTok").value="";$("ntfyTok").placeholder=k!="-"?"저장됨 — 바꿀 때만 입력, 지우려면 -":"없음"}render()}}
function saveHb(btn){post("/api/hb",{url:$("hb").value.trim()},btn)}
async function saveWifi(btn){if(!$("wSsid").value.trim())return toast("Wi-Fi 이름을 넣으세요");if(await ask({title:"Wi-Fi 바꾸기",msg:"저장하고 재부팅합니다. 이름이나 비밀번호가 틀리면 DoorKey-Setup Wi-Fi에 접속해 다시 설정해야 합니다.",ok:"저장하고 재부팅",danger:false}))post("/api/wifi",{ssid:$("wSsid").value,pass:$("wPass").value},btn)}

// ---------------------------------------------------------------- 관리
function renderSys(){const u=S.upd||{},UST={idle:"아직 확인 안 함",checking:"확인 중…",available:`새 버전 v${u.latest} 있음`,latest:"✓ 최신 버전",downloading:`받는 중 ${u.progress}%`,error:"⚠ 확인 실패"};
 kv($("updBox"),[["지금 버전","v"+esc(S.fw)],["상태",esc(UST[u.st]||u.st)+(u.st=="error"&&u.err?`<div class="small mute">${esc(u.err)}</div>`:"")],...(u.st=="available"&&u.notes?[["바뀐 점",esc(u.notes)]]:[]),["마지막 확인",u.checkedAgo<0?"—":ago(u.checkedAgo)]]);
 const ub=$("updBtn");ub.classList.toggle("hide",u.st!="available");if(!ub.classList.contains("busy"))ub.textContent=`v${u.latest} 설치`;
 const tr=S.st.trace||{};$("traceState").textContent=!tr.mounted?"저장소를 쓸 수 없습니다 — 펌웨어의 Partition Scheme을 확인하세요":`파일 ${tr.files}개 · ${tr.usedKB} / ${tr.totalKB}KB 사용`+(tr.dropped?` · 버린 줄 ${tr.dropped}개`:"");
 kv($("sysInfo"),[["주소",`${esc(S.ip)}`],["켜진 시간",dur(S.uptime)]]);
 kv($("sysMore"),[["메모리",`${Math.round(S.heap/1024)}KB 남음 (최소 ${Math.round(S.minHeap/1024)}KB, 가장 큰 빈칸 ${Math.round((S.maxBlk||0)/1024)}KB)`],["PSRAM",Math.round(S.psram/1024)+"KB 남음"],["블루투스 광고",`${S.ble.adv}건 (폰 주소 ${S.ble.rpa}, 캐시 ${S.ble.hit}, 누락 ${S.ble.drop})`]])}
$("trBox").ontoggle=async()=>{if(!$("trBox").open)return;const L=$("traceFiles");L.innerHTML="<div>불러오는 중…</div>";
 try{const a=await api("/api/trace/files",undefined,8000);L.innerHTML=a.length?a.map(f=>`<div><a class="c-acc" href="/api/trace/file?d=${esc(f.d)}" download="doorkey-${esc(f.d)}.jsonl">${esc(f.d)}</a></div><div>${(f.size/1024).toFixed(1)}KB${f.up<f.size?` · 안 올린 것 ${((f.size-f.up)/1024).toFixed(1)}KB`:""}</div>`).join(""):"<div>기록이 없습니다</div>"}
 catch(e){L.innerHTML=`<div>목록을 읽지 못했습니다</div><div>${esc(errText(e))}</div>`}};
$("theme").value=getTheme();$("theme").onchange=e=>{try{localStorage.setItem("dk_theme",e.target.value)}catch(x){}applyTheme();render()};
function saveAdmin(btn){const p=$("aPass").value;if(p.length<6)return toast("비밀번호는 6자 이상이어야 합니다");post("/api/admin",{pass:p},btn).then(j=>{if(j){$("aPass").value="";toast("변경됨 — 새 비밀번호로 다시 로그인하세요")}})}
async function doImport(btn){const f=$("impFile").files[0];if(!f)return toast("백업 파일(.json)을 먼저 고르세요");let o;try{o=JSON.parse(await f.text())}catch(e){return toast("백업 파일 형식이 아닙니다")}
 if(await ask({title:"백업 가져오기",msg:"폰, 문 열기 규칙, 연결 주소가 백업 파일 내용으로 바뀝니다. 지금 등록된 폰은 지워집니다.",ok:"덮어쓰기"})&&await post("/api/import",o,btn)){dirty=false;loadCfg()}}
function doOta(btn){const f=$("fwFile").files[0];if(!f)return toast("펌웨어 파일을 먼저 고르세요");btn.disabled=true;btn.classList.add("busy");const fd=new FormData();fd.append("fw",f);const x=new XMLHttpRequest();
 const done=m=>{$("otaMsg").textContent=m;btn.disabled=false;btn.classList.remove("busy")};
 x.upload.onprogress=e=>{$("otaMsg").textContent="업로드 "+Math.round(e.loaded/e.total*100)+"%"};
 x.onload=()=>done(x.status==200&&x.responseText.includes("true")?"완료 — 재부팅합니다":"실패: "+x.responseText);x.onerror=()=>done("업로드 실패 — 연결이 끊겼습니다");x.open("POST","/update");x.setRequestHeader("X-DoorKey","1");x.send(fd)}
async function doUpd(btn){const u=S.upd;if(await ask({title:`v${u.latest} 설치`,msg:`1분쯤 걸리고 끝나면 재부팅합니다. 그동안 귀가 감지와 문 열기가 멈춥니다. 새 버전이 이상하면 v${S.fw}로 되돌립니다.`,ok:`v${u.latest} 설치`,danger:false}))post("/api/upd/install",{},btn)}
async function doReboot(btn){if(await ask({title:"재부팅",msg:"약 20초 동안 귀가 감지와 웹 화면이 멈춥니다.",ok:"재부팅",danger:false}))post("/api/reboot",{},btn)}
async function doFactory(btn){if(await ask({title:"설정 초기화",msg:"등록된 폰, SmartThings 인증과 앱 정보, 문 열기 규칙, 연결 주소, 관리자 비밀번호, Wi-Fi가 모두 지워지고 재부팅합니다. 되돌릴 수 없습니다.",ok:"모두 지우고 초기화",type:"초기화"}))post("/api/factory",{},btn)}
async function openDoor(btn){if(await ask({title:"현관문 열기",msg:"지금 현관문이 실제로 열립니다.",ok:"현관문 열기"}))post("/api/st/test",{},btn,5000)}
function copyText(t){if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(t).then(()=>toast("복사됨"),()=>copyOld(t));return}copyOld(t)}
function copyOld(t){const a=document.createElement("textarea");a.value=t;a.setAttribute("readonly","");a.style.position="fixed";a.style.opacity="0";document.body.appendChild(a);a.select();let ok=false;try{ok=document.execCommand("copy")}catch(e){}a.remove();toast(ok?"복사됨":"복사 실패 — 길게 눌러 선택하세요")}

// ---------------------------------------------------------------- 갱신
// 응답이 끊기면 상태 표시를 흐리게 하고 경고
function age(){if(document.hidden)return;const el=$("age"),sb=$("staleBar"),t0=lastOk||T0,s=Math.floor((Date.now()-t0)/1000),stale=s>=STALE_SEC;
 el.textContent=!lastOk?"":stale?"":`${s}초 전 갱신`;if(stale){$("health").className="badge bad";$("health").textContent="⚠ 연결 끊김"}
 document.body.classList.toggle("stale",stale);sb.classList.toggle("hide",!stale);
 if(stale){const m=lastOk?`DoorKey 응답 없음 — 화면은 ${fmtT(lastOk/1000)} 상태입니다. 전원과 Wi-Fi를 확인하세요.`:"DoorKey가 응답하지 않습니다. 전원과 Wi-Fi를 확인하세요. 자동으로 다시 연결합니다.";if(sb.textContent!==m)sb.textContent=m}}
const T0=Date.now();
async function refresh(){if(inflight)return;inflight=true;
 let n=null;try{n=await api("/api/status",undefined,5000)}catch(e){}
 if(n){S=n;lastOk=Date.now();if(S.logId<logId){logId=0;logLines=[]}  // 재부팅하면 로그 번호가 처음부터 다시 센다
  if(!CFG)loadCfg();try{render()}catch(e){console.error(e)}if(S.logId>logId)try{await pullLog()}catch(e){}}
 inflight=false;age()}
async function pullLog(){const r=await api("/api/log?since="+logId);r.forEach(e=>{logLines.push(e.t+"  "+e.m);logId=e.id});if(logLines.length>400)logLines=logLines.slice(-400);
 const L=$("log"),bottom=L.scrollHeight-L.scrollTop-L.clientHeight<30;L.textContent=logLines.join("\n");if(bottom)L.scrollTop=L.scrollHeight}
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh()});
go(location.hash.slice(1));refresh();setInterval(()=>{if(!document.hidden)refresh()},2000);setInterval(age,1000);
</script></body></html>)HTML";
