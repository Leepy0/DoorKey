// 웹 UI 시험: node tools/webui-test/run.mjs [스크린샷 폴더]   (playwright 필요)
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { serve, state, page as html } from "./mock.mjs";
const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.argv[2], ctx = { s: state() }, { srv, url } = await serve(ctx), br = await chromium.launch();
let bad = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { bad++; console.log("✕", m); } };
const last = (p) => ctx.s.posts.filter((x) => x[0] === p).at(-1)?.[1];
const TABS = ["home", "phone", "rule", "conn", "sys"];
async function open({ hash = "", w = 390, dark = false, st } = {}) {
  ctx.s = state(); st?.(ctx.s);
  const c = await br.newContext({ viewport: { width: w, height: 844 }, deviceScaleFactor: shots ? 2 : 1, colorScheme: dark ? "dark" : "light" });
  await c.route(/jsdelivr/, (r) => r.abort());
  const p = await c.newPage();
  p.errs = [];
  p.on("pageerror", (e) => p.errs.push(e.message));
  p.on("console", (m) => m.type() === "error" && !/Failed to load|ERR_/.test(m.text()) && p.errs.push(m.text()));
  await p.goto(url + hash);
  await p.waitForFunction(() => S || T0 < Date.now() - 1500);
  await p.waitForTimeout(150);
  return p;
}
const T = {
  async "모든 탭: 오류·가로 넘침·빈 칸·이름 없는 입력칸·작은 버튼 없음"() {
    for (const [w, dark] of [[390, false], [320, true], [1200, false]]) {
      const p = await open({ w, dark });
      for (const t of TABS) {
        await p.click(`nav [data-k=${t}]`);
        await p.waitForTimeout(120);
        if (shots) await p.screenshot({ path: `${shots}/${t}-${w}${dark ? "-dark" : ""}.png`, fullPage: true });
        await p.$$eval("details", (e) => e.forEach((d) => (d.open = true)));
        await p.waitForTimeout(120);
        const r = await p.evaluate(() => ({
          over: document.documentElement.scrollWidth - innerWidth, txt: document.querySelector("main").innerText,
          noName: [...document.querySelectorAll("input,select,textarea")].filter((e) => e.offsetParent && !e.labels?.length && !e.ariaLabel).map((e) => e.id),
          small: [...document.querySelectorAll("button,a.b,summary,select,input:not([type=checkbox])")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 47.5).map((e) => e.outerHTML.slice(0, 60)),
        }));
        ok(r.over <= 0, `${t} ${w}: 가로 넘침 ${r.over}`);
        ok(!/undefined|NaN|\[object|불러오는 중/.test(r.txt), `${t} ${w}: 이상한 글자 ${r.txt.match(/.{0,20}(undefined|NaN|\[object|불러오는 중).{0,20}/)?.[0]}`);
        ok(!r.noName.length, `${t}: 이름 없는 입력칸 ${r.noName}`);
        ok(!r.small.length, `${t} ${w}: 48px보다 작은 버튼 ${r.small}`);
      }
      ok(!p.errs.length, `${w}: ${p.errs}`);
      await p.context().close();
    }
  },
  async "글자 대비 4.5:1 이상 (밝게·어둡게)"() {
    for (const dark of [false, true]) {
      const p = await open({ dark });
      const low = await p.evaluate(() => {
        const g = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
        const lum = (v) => { g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(v); g.fillRect(0, 0, 1, 1); const [r, G, b] = [...g.getImageData(0, 0, 1, 1).data].map((x) => ((x /= 255) <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * G + 0.0722 * b; };
        const pairs = [["fg", "card"], ["fg2", "card"], ["mute", "card"], ["mute", "bg"], ["mute", "field"], ["fg2", "chip"], ["ok", "card"], ["warn", "card"], ["bad-t", "card"], ["acc-t", "card"], ["bad-t", "chip"], ["acc-t", "acc-w"], ["on-acc", "acc"], ["on-bad", "bad"], ["fg", "warn-w"], ["fg", "bad-w"], ["fg", "acc-w"], ["on-toast", "toast"], ["edge", "card", 3], ["off", "card", 3]];
        return pairs.map(([a, b, m = 4.5]) => { const [x, y] = [lum("--" + a), lum("--" + b)].sort((p, q) => q - p), c = (x + 0.05) / (y + 0.05); return c < m ? `${a}/${b} ${c.toFixed(2)}` : 0; }).filter(Boolean);
      });
      ok(!low.length, `대비 부족 (${dark ? "어둡게" : "밝게"}): ${low}`);
      await p.context().close();
    }
  },
  async "규칙: 입력 범위가 펌웨어(Store.cpp)와 같다"() {
    const cpp = readFileSync(new URL("../../firmware/DoorKey/Store.cpp", import.meta.url), "utf8");
    const p = await open(), pf = await p.evaluate(() => PF);
    for (const [, k, lo, hi] of cpp.matchAll(/takeInt\(o, "(\w+)", n\.\w+, (-?\d+), (-?\d+)/g)) { const f = pf.find((x) => x[0] === k); ok(f && f[3] == lo && f[4] == hi, `${k} 범위 ${lo}~${hi} != ${f?.slice(3)}`); }
    for (const [, k] of cpp.matchAll(/takeBool\(o, "(\w+)"/g)) ok(pf.some((x) => x[0] === k) || html.includes(`"${k}"`), `${k}를 바꿀 곳이 화면에 없음`);
    await p.context().close();
  },
  async "규칙: 바꾼 것만 저장 막대에 세고, 틀린 값은 막고, 되돌린다"() {
    const p = await open({ hash: "#rule" });
    ok(await p.isHidden("#saveBar"), "처음엔 저장 막대가 없어야 함");
    await p.fill("#p_minAwaySec", "900"); await p.click("label:has(#p_requireNewAddr)");
    ok((await p.textContent("#saveTxt")) === "바꾼 설정 2개", await p.textContent("#saveTxt"));
    ok((await p.textContent("#h_minAwaySec")) === " = 15분", "초 → 분 표시");
    await p.fill("#p_arriveRssi", "-120"); await p.click("#saveBar .p");
    ok(!last("/api/params"), "범위 밖 값이 저장됨"); ok(await p.isVisible("#e_arriveRssi"), "오류 문구");
    await p.fill("#p_arriveRssi", ""); await p.click("#saveBar .p"); ok(!last("/api/params"), "빈 값이 저장됨");
    await p.fill("#p_arriveRssi", "-88"); await p.click("#saveBar .p"); await p.waitForSelector("#saveBar", { state: "hidden" });
    const o = last("/api/params"); ok(o.minAwaySec === 900 && o.arriveRssi === -88 && o.requireNewAddr === false && !("autoEnabled" in o), JSON.stringify(o));
    await p.fill("#p_cooldownSec", "60"); await p.click("#saveBar button:not(.p)"); ok((await p.inputValue("#p_cooldownSec")) === "30", "되돌리기");
    await p.fill("#p_cooldownSec", "61"); await p.click("nav [data-k=home]"); ok(await p.isHidden("#saveBar"), "다른 탭에선 숨김"); await p.click("nav [data-k=rule]"); await p.waitForTimeout(200);
    ok((await p.inputValue("#p_cooldownSec")) === "61", "탭을 오가도 입력이 남아야 함"); ok(!p.errs.length, p.errs + "");
    await p.context().close();
  },
  async "스위치: 바로 저장하고 실패하면 되돌린다"() {
    const p = await open();
    await p.click("label:has(#autoSw)"); await p.waitForTimeout(150);
    ok(last("/api/params")?.autoEnabled === false, "자동 열기 끄기"); ok((await p.innerText("#banners")).includes("자동 열기가 꺼져"), "꺼짐 배너");
    ctx.s.fail["/api/params"] = "시험 실패"; await p.click("label:has(#autoSw)"); await p.waitForTimeout(150); ok(!(await p.isChecked("#autoSw")), "실패했는데 켜짐");
    delete ctx.s.fail["/api/params"]; await p.click("nav [data-k=sys]"); await p.click("label:has(#autoUpdate)"); await p.waitForTimeout(150); ok(last("/api/params")?.autoUpdate === true, "자동 설치");
    await p.click("nav [data-k=conn]"); await p.click("label:has(#labelAsk)"); await p.waitForTimeout(150); ok(last("/api/params")?.labelAsk === false, "평가 묻기");
    ok(ctx.s.posts.every((x) => x[2] === "1"), "X-DoorKey 헤더"); await p.context().close();
  },
  async "폰: 한 카드에서 이름·위치 저장, 형식 검사, 사용 스위치, 삭제 확인"() {
    const p = await open({ hash: "#phone" }), id = "12345678-1234-1234-1234-123456789abc";
    await p.fill("#pi1", "abc"); await p.click("#devList .card:nth-child(2) button:has-text('저장')"); ok(!ctx.s.posts.length, "틀린 ID가 저장됨");
    await p.fill("#pi1", id); await p.fill("#nm1", "폰 C"); await p.click("#devList .card:nth-child(2) button:has-text('저장')"); await p.waitForTimeout(300);
    ok(last("/api/device/update")?.name === "폰 C" && last("/api/pres")?.items.length === 1 && last("/api/pres").items[0].id === id, JSON.stringify(ctx.s.posts));
    ok((await p.innerText("#devList .card:nth-child(2) h2")) === "폰 C", "이름 갱신");
    await p.click("label:has(#en0)"); await p.waitForTimeout(150); ok(last("/api/device/update").slot === 0 && last("/api/device/update").enabled === false, "사용 끄기");
    await p.click("#devList .card:nth-child(1) summary"); await p.click("#devList .card:nth-child(1) .d"); ok((await p.evaluate(() => document.activeElement.id)) === "dlgNo", "기본 포커스는 취소");
    await p.keyboard.press("Escape"); await p.waitForTimeout(100); ok(!last("/api/device/delete"), "Esc인데 삭제됨");
    await p.click("#devList .card:nth-child(1) .d"); await p.click("#dlgYes"); await p.waitForTimeout(100); ok(last("/api/device/delete")?.slot === 0, "삭제"); await p.context().close();
  },
  async "봇 주소: 바뀐 것만 보내고, 알림과 같은 명령 주소는 막는다"() {
    const p = await open({ hash: "#conn" }); await p.click("#botBox summary"); const save = "#botBox button";
    await p.click(save); ok(!ctx.s.posts.length, "바뀐 게 없는데 보냄");
    await p.fill("#cmd", ctx.s.config.ntfy); await p.click(save); ok(!ctx.s.posts.length, "같은 주소를 보냄");
    await p.fill("#cmd", "https://bot.example.com/cmd/y"); await p.click(save); await p.waitForTimeout(150); ok(ctx.s.posts.length === 1 && last("/api/cmd").url.endsWith("/y"), JSON.stringify(ctx.s.posts));
    await p.context().close();
  },
  async "문 열기: 확인을 눌러야만 보낸다"() {
    const p = await open(); await p.click("text=지금 문 열기"); await p.click("#dlgNo"); ok(!last("/api/st/test"), "취소했는데 열림");
    await p.click("text=지금 문 열기"); await p.click("#dlgYes"); await p.waitForTimeout(100); ok(ctx.s.posts.filter((x) => x[0] === "/api/st/test").length === 1, "한 번만 보냄"); await p.context().close();
  },
  async "초기화: 단어를 입력해야 실행, 입력칸 Enter도 조건을 지킨다"() {
    const p = await open({ hash: "#sys" }); await p.click("text=설정 초기화…"); ok(await p.isDisabled("#dlgYes"), "입력 전 비활성");
    await p.fill("#dlgType", "초기"); await p.keyboard.press("Enter"); ok(!last("/api/factory"), "틀린 단어로 실행됨");
    await p.fill("#dlgType", "초기화"); await p.keyboard.press("Enter"); await p.waitForTimeout(150); ok(!!last("/api/factory"), "실행 안 됨"); await p.context().close();
  },
  async "문제 상황: 배너와 개수, 버튼이 해당 칸을 연다"() {
    const p = await open({ st: (s) => { const t = s.status; t.defaultPass = true; t.st.broken = true; t.ble.scanning = false; t.st.trace.mounted = false; t.upd = { ...t.upd, st: "available", latest: "1.0.23", notes: "<b>x</b>" }; t.devices[1] = { ...t.devices[1], name: "<i>폰</i>", st: "unseen", chk: "stale", pres: { val: -1, ok: -1, try: 5, code: 500, err: "<img src=x onerror=alert(1)>" } }; } });
    ok((await p.textContent("#health")) === "⚠ 확인 4건", await p.textContent("#health")); if (shots) await p.screenshot({ path: `${shots}/problem.png`, fullPage: true });
    ok((await p.$$("main img, main i")).length === 0, "바깥 글자가 HTML로 들어감");
    await p.click("text=다시 인증"); ok(await p.isVisible("#sCode"), "인증 칸이 안 열림"); ok((await p.$$(".banner.bad")).length >= 1, "다른 탭에도 심각한 문제는 보여야 함");
    await p.click("nav [data-k=sys]"); ok(await p.isVisible("#updBtn"), "설치 버튼"); ok(!p.errs.length, p.errs + ""); await p.context().close();
  },
  async "폰 없음 / 처음 설치(인증 전, 설정용 Wi-Fi)"() {
    const p = await open({ st: (s) => { const t = s.status; t.devices = []; t.ap = true; t.rssi = 0; t.st.hasToken = false; t.st.cmd.code = 0; t.ble.app.slot = -1; } });
    ok((await p.innerText("#devCards")).includes("등록된 폰이 없습니다"), "빈 상태"); if (shots) await p.screenshot({ path: `${shots}/empty.png`, fullPage: true });
    await p.click("text=폰 등록하기"); ok(await p.isVisible("#enName"), "등록으로 이동"); for (const t of TABS) await p.click(`nav [data-k=${t}]`); ok(!p.errs.length, p.errs + ""); await p.context().close();
  },
  async "폰 상태별 문구"() {
    for (const [o, re] of [[{ st: "unseen", chk: "ble", presId: "", pres: undefined }, /집 안에 있는 것으로/], [{ st: "unseen", chk: "waiting" }, /아직 '집'/], [{ st: "unseen", chk: "partial" }, /한 번 더/], [{ st: "home", stWait: true }, /집'이 되면 엽니다/], [{ st: "away" }, /돌아오면 문을 엽니다/], [{ st: "away", _st: { broken: true } }, /지금은 문을 열 수 없습니다/], [{ st: "away", _st: { calls: { block: 600, blockCode: 402, blockMsg: "x" } } }, /안 열릴 수 있습니다/], [{ st: "unknown", seenAgo: -1 }, /아직 확인하지/], [{ enabled: false }, /문을 열지 않습니다/]]) {
      const p = await open({ st: (s) => (Object.assign(s.status.devices[0], o), Object.assign(s.status.st, o._st)) }), t = await p.innerText("#dc0"); ok(re.test(t), JSON.stringify(o) + " → " + t); ok(!p.errs.length, p.errs + ""); await p.context().close();
    }
  },
  async "연결 끊김: 알리고 흐리게, 돌아오면 풀린다 (재부팅으로 로그 번호가 줄어도)"() {
    const p = await open({ hash: "#sys" }); ctx.s.down = true; await p.waitForSelector("body.stale", { timeout: 12000 }); ok((await p.textContent("#health")) === "⚠ 연결 끊김", "표시"); ok(/화면은 \d+\/\d+ \d+:\d+ 상태/.test(await p.textContent("#staleBar")), "마지막 갱신 시각");
    if (shots) await p.screenshot({ path: `${shots}/stale.png` });
    ctx.s.down = false; ctx.s.status.logId = 1; ctx.s.log = [{ id: 1, t: "부팅", m: "다시 켜짐" }]; await p.waitForSelector("body:not(.stale)", { timeout: 9000 }); await p.waitForTimeout(300);
    ok((await p.textContent("#log")).includes("다시 켜짐"), "재부팅 뒤 로그"); await p.context().close();
  },
  async "설정 읽기 실패 → 다시 시도"() {
    const p = await open({ hash: "#rule", st: (s) => (s.fail["/api/config"] = "시험") }); ok((await p.innerText("#pForm")).includes("읽지 못했습니다"), "오류 상태"); ctx.s.fail = {}; await p.click("text=다시 시도"); await p.waitForSelector("#p_arriveRssi"); await p.context().close();
  },
  async "테마: 고른 값이 새로고침 뒤에도 남고, 뒤로 가기로 탭이 돌아간다"() {
    const p = await open(); await p.click("nav [data-k=sys]"); await p.selectOption("#theme", "dark"); await p.reload(); ok((await p.evaluate(() => document.documentElement.dataset.theme)) === "dark", "테마"); ok(await p.isVisible("#t-sys"), "주소의 탭");
    await p.click("nav [data-k=home]"); await p.goBack(); ok(await p.isVisible("#t-sys"), "뒤로 가기"); await p.context().close();
  },
};
for (const [name, f] of Object.entries(T)) { const b = bad; try { await f(); } catch (e) { bad++; console.log("✕", e.message.split("\n").slice(0, 3).join(" ")); } console.log(bad === b ? "✓" : "✕", name); }
console.log(`확인 ${n}개, 실패 ${bad}개`);
await br.close(); srv.close(); process.exit(bad ? 1 : 0);
