// 현관문 알림 상황별 테스트 (node test/doorwatch.mjs). 시계·SmartThings·텔레그램을 흉내 내고 1분씩 돌린다
import { buildSync } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = new URL("..", import.meta.url).pathname;
const out = join(mkdtempSync(join(tmpdir(), "dw-")), "m.mjs");
buildSync({ entryPoints: [join(root, "src/doorwatch.ts")], bundle: true, format: "esm", platform: "node", outfile: out });
const { doorWatchTick } = await import(pathToFileURL(out).href);

let clock, queries, sent, st;
Date.now = () => clock;
const T0 = Date.parse("2026-12-23T22:00:00+09:00");
const MIN = 60_000;

function d1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(join(root, "migrations")).sort()) db.exec(readFileSync(join(root, "migrations", f), "utf8"));
  const mk = (sql, a = []) => ({
    bind: (...b) => mk(sql, b),
    first: async () => (queries++, db.prepare(sql).get(...a) ?? null),
    all: async () => (queries++, { results: db.prepare(sql).all(...a) }),
    run: async () => (queries++, db.prepare(sql).run(...a), {}),
  });
  return { prepare: (s) => mk(s) };
}

globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  const J = (o, status = 200) => new Response(JSON.stringify(o), { status });
  if (u.pathname.includes("/sendMessage")) {
    if (st.tgFail) return J({ ok: false }, 500);
    const b = JSON.parse(init.body);
    sent.push((b.disable_notification ? "[무음] " : "") + b.text);
    return J({ ok: true, result: { message_id: 1 } });
  }
  st.calls++;
  if (st.stFail) return J({}, 500);
  const dev = (deviceId, label, cap) => ({ deviceId, label, locationId: "L", components: [{ id: "main", capabilities: [{ id: cap }] }] });
  if (u.pathname === "/v1/devices") return J({ items: [dev("c", "현관문 센서", "contactSensor"), dev("cw", "세탁기 도어 센서", "contactSensor"), dev("cy", "건조기 도어", "contactSensor"), dev("p1", "폰1", "presenceSensor"), dev("p2", "폰2", "presenceSensor")] });
  if (u.pathname === "/v1/locations") return J({ items: [{ locationId: "L" }] });
  if (u.pathname.endsWith("/rooms")) return J({ items: [] });
  if (u.pathname.includes("/history/")) {
    if (st.histFail) return J({}, 500);
    return J({ items: st.log.filter((x) => x.seen <= clock).map((x) => ({ epoch: x.t, capability: "contactSensor", attribute: "contact", value: x.v })) });
  }
  if (u.pathname.endsWith("/health")) return J({ state: st.offline ? "OFFLINE" : "ONLINE" });
  if (u.pathname.includes("presenceSensor")) {
    const p = st.pres[u.pathname.split("/")[3]];
    return J({ presence: { value: p.v, timestamp: new Date(p.t).toISOString() } });
  }
  if (u.pathname.includes("contactSensor") && !u.pathname.includes("/c/")) throw new Error("현관문이 아닌 센서를 읽음 " + url);
  if (u.pathname.includes("contactSensor")) return J({ contact: { value: st.v, timestamp: new Date(st.t).toISOString() } });
  throw new Error("모르는 주소 " + url);
};

// 상황 하나: at(분, 할 일)을 순서대로 실행하며 매분 확인한다
async function run(name, { away = false, events = [], minutes = 20 }, check) {
  clock = T0;
  sent = [];
  const long = T0 - 300 * MIN;
  const p = { v: away ? "not present" : "present", t: long };
  st = { v: "closed", t: long, log: [], pres: { p1: { ...p }, p2: { ...p } }, calls: 0 };
  const env = { DB: d1(), TG_TOKEN: "T", TG_CHAT_ID: "1", ST_CLIENT_ID: "x", ST_CLIENT_SECRET: "y" };
  const kv = (k, v) => env.DB.prepare("INSERT OR REPLACE INTO kv (k,v,exp) VALUES (?,?,NULL)").bind(k, v).run();
  await kv("st_tokens", JSON.stringify({ access: "a", refresh: "r", exp: T0 / 1000 + 1e6 }));
  const h = {
    door: (v, lag = 0) => ((st.v = v), (st.t = clock), st.log.push({ v, t: clock, seen: clock + lag })),
    leave: () => (st.pres = { p1: { v: "not present", t: clock }, p2: { v: "not present", t: clock } }),
    home: () => (st.pres.p1 = { v: "present", t: clock }),
    arrive: (atMs, opened = true) =>
      env.DB.prepare("INSERT INTO events (ts, ev, data) VALUES (?, 'arrive_rt', ?)").bind(Math.floor(clock / 1000), JSON.stringify({ ep: `${Math.floor(atMs / 1000)}-0`, opened, msg: "평영 귀가 — 감지 후 2.1초에 열림. 어땠나요?" })).run(),
    set: (o) => Object.assign(st, o),
  };
  const ev = events.map(([m, f]) => ({ t: T0 + m * MIN, f })).sort((a, b) => a.t - b.t);
  let maxQ = 0;
  for (let m = 0; m <= minutes; m++) {
    const tick = T0 + m * MIN + (m % 3) * 1500; // cron은 몇 초씩 흔들린다
    while (ev.length && ev[0].t <= tick) {
      clock = ev[0].t;
      await ev.shift().f(h);
    }
    clock = tick;
    // awayTick이 10분마다 적는 폰 위치
    if (m % 10 === 0) {
      await kv("presence", JSON.stringify({ 폰1: st.pres.p1.v, 폰2: st.pres.p2.v }));
      await kv("presence_ts", String(Math.floor(clock / 1000)));
    }
    queries = 0;
    await doorWatchTick(env);
    maxQ = Math.max(maxQ, queries);
  }
  try {
    check(sent, st);
    assert.ok(maxQ <= 50, `D1 조회 ${maxQ}번`);
    console.log(`통과: ${name} (D1 최대 ${maxQ}번, SmartThings ${st.calls}회)`);
  } catch (e) {
    console.error(`실패: ${name}\n${e.message}\n보낸 알림: ${JSON.stringify(sent, null, 1)}`);
    process.exitCode = 1;
  }
}
const none = (s) => assert.deepEqual(s, []);
const count = (n, ...re) => (s) => {
  assert.equal(s.length, n);
  re.forEach((r, i) => assert.match(s[i], r));
};
const at = (m) => T0 + m * MIN;

await run("집에서 잠깐 열고 닫음 → 조용", { events: [[2.2, (h) => h.door("open")], [2.4, (h) => h.door("closed")]] }, none);
await run("4분 열었다 닫음 → 조용", { events: [[2.2, (h) => h.door("open")], [6.2, (h) => h.door("closed")]] }, none);
await run("9분 열어 둠 → 1번 알림, 닫히면 무음", { events: [[2.2, (h) => h.door("open")], [11.2, (h) => h.door("closed")]] }, count(2, /^🚪 현관문이 [56]분째/, /^\[무음\] 🚪 현관문 닫혔어요 .*9분/));
await run("센서가 끊긴 채 '열림'으로 남음 → 조용", { events: [[2.2, (h) => h.door("open")], [3, (h) => h.set({ offline: true })]] }, none);
await run("빈집에 짧게 열렸다 닫힘 → 소리 알림", { away: true, events: [[4.2, (h) => h.door("open")], [4.4, (h) => h.door("closed")]] }, count(1, /^🚨 모두 외출 중인데 현관문이 열렸어요 \(12\/23 22:04\)[\s\S]*닫혀/));
await run("빈집 열림 기록이 늦게 올라옴 → 다음 분에 알림", { away: true, events: [[4.2, (h) => h.door("open", 70_000)], [4.4, (h) => h.door("closed")]] }, count(1, /^🚨 모두 외출 중인데 현관문이 열렸어요/));
await run("빈집, 활동 기록 조회 안 됨 → 추정으로 알림", { away: true, events: [[0, (h) => h.set({ histFail: true })], [4.2, (h) => h.door("open")], [4.4, (h) => h.door("closed")]] }, count(1, /열렸다 닫힌 것 같아요/));
await run("빈집, 센서가 같은 값만 다시 보냄 → 조용", { away: true, events: [[4.2, (h) => h.set({ t: clock })]] }, none);
await run("마지막 사람이 나감(문 열림 뒤 외출로 바뀜) → 조용", { events: [[4.2, (h) => h.door("open")], [4.4, (h) => h.door("closed")], [4.8, (h) => h.leave()]] }, none);
await run("귀가: 위치가 먼저 '집' → 조용", { away: true, events: [[3, (h) => h.home()], [5, (h) => h.door("open")], [5.2, (h) => h.door("closed")], [6.4, (h) => h.arrive(at(4.9))]] }, none);
await run("귀가인데 위치가 늦음 → 알린 뒤 무음 정정", { away: true, events: [[5.2, (h) => h.door("open")], [5.4, (h) => h.door("closed")], [6.6, (h) => h.arrive(at(5.1))]] }, count(2, /^🚨/, /^\[무음\] .*평영 귀가로 보여요/));
await run("20분 뒤의 다른 귀가로는 정정 안 함", { away: true, minutes: 30, events: [[5.2, (h) => h.door("open")], [5.4, (h) => h.door("closed")], [12, (h) => h.home()], [14, (h) => h.door("open")], [14.1, (h) => h.door("closed")], [15.5, (h) => h.arrive(at(13.9))]] }, count(1, /^🚨/));
await run("귀가 실패: 3분 동안 안 열림 → 1번 알림", { away: true, events: [[3, (h) => h.home()], [6.5, (h) => h.arrive(at(5))]] }, count(1, /^⚠ 평영 귀가를 감지해/));
await run("귀가 2분 뒤 열림 → 조용", { away: true, events: [[3, (h) => h.home()], [6.5, (h) => h.arrive(at(5))], [7, (h) => h.door("open")], [7.1, (h) => h.door("closed")]] }, none);
await run("감지보다 먼저 손으로 열고 들어옴 → 조용", { away: true, events: [[1, (h) => h.home()], [3.5, (h) => h.door("open")], [3.6, (h) => h.door("closed")], [6.5, (h) => h.arrive(at(5))]] }, none);
await run("열지 않은 귀가(쿨다운) → 조용", { away: true, events: [[3, (h) => h.home()], [6.5, (h) => h.arrive(at(5), false)]] }, none);
await run("텔레그램 실패 뒤 복구 → 빠뜨리지 않음", { away: true, events: [[3, (h) => h.set({ tgFail: true })], [4.2, (h) => h.door("open")], [4.4, (h) => h.door("closed")], [8, (h) => h.set({ tgFail: false })]] }, count(1, /^🚨/));
await run("SmartThings 장애 → 조용", { away: true, events: [[2, (h) => h.set({ stFail: true })], [5.5, (h) => h.arrive(at(4))]] }, none);
await run("하루 집에만 있음 (호출 수 확인)", { minutes: 1440 }, none);
await run("하루 내내 외출 (호출 수 확인)", { away: true, minutes: 1440 }, none);
