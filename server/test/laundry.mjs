// 세탁 알림 상황별 테스트 (node test/laundry.mjs): 밤 보류·기상 감지·건조기 시작 = 꺼냄
import { buildSync } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = new URL("..", import.meta.url).pathname;
const out = join(mkdtempSync(join(tmpdir(), "ld-")), "m.mjs");
buildSync({ entryPoints: [join(root, "src/laundry.ts")], bundle: true, format: "esm", platform: "node", outfile: out });
const { laundryTick } = await import(pathToFileURL(out).href);

let clock, sent, sentAt, st;
Date.now = () => clock;
const MIN = 60_000;

function d1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(join(root, "migrations")).sort()) db.exec(readFileSync(join(root, "migrations", f), "utf8"));
  const mk = (sql, a = []) => ({
    bind: (...b) => mk(sql, b),
    first: async () => db.prepare(sql).get(...a) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...a) }),
    run: async () => (db.prepare(sql).run(...a), {}),
  });
  return { prepare: (s) => mk(s) };
}

const iso = (t) => (t == null ? undefined : new Date(t).toISOString());
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  const J = (o, status = 200) => new Response(JSON.stringify(o), { status });
  if (u.pathname.includes("/sendMessage")) {
    sent.push(JSON.parse(init.body).text);
    sentAt.push(clock);
    return J({ ok: true, result: { message_id: 1 } });
  }
  st.calls++;
  const cap = (id, c) => {
    if (c === "switch" && st.sw[id]) return { id: c, status: { switch: { value: st.sw[id].v, timestamp: st.noTs ? undefined : iso(st.sw[id].t) } } };
    if (c === "motionSensor" && st.motion) return { id: c, status: { motion: { value: st.motion.v, timestamp: iso(st.motion.t) } } };
    return { id: c };
  };
  const dev = (id, label, caps) => ({ deviceId: id, label, locationId: "L", components: [{ id: "main", capabilities: caps.map((c) => (u.searchParams.get("includeStatus") ? cap(id, c) : { id: c })) }] });
  if (u.pathname === "/v1/devices")
    return J({ items: [dev("w", "세탁기", ["switch", "washerOperatingState"]), dev("y", "건조기", ["switch", "dryerOperatingState"]), dev("l1", "거실 등", ["switch", "switchLevel"]), dev("l2", "복도 조명", ["switch"]), dev("h", "전기매트", ["switch"]), dev("m", "거실 동작 센서", ["motionSensor"]), dev("f", "현관문 센서", ["contactSensor"]), ...(st.sensors ? [dev("cw", st.names?.[0] ?? "세탁기 도어 센서", ["contactSensor"]), dev("cy", st.names?.[1] ?? "건조기 도어 센서", ["contactSensor"])] : [])] });
  if (u.pathname.includes("/history/")) return st.histFail ? J({}, 500) : J({ items: st.log.filter((x) => x.id === u.searchParams.get("deviceId")).map((x) => ({ epoch: x.t, capability: "contactSensor", attribute: "contact", value: x.v })) });
  if (u.pathname.includes("/contactSensor/")) {
    const c = st.door[u.pathname.split("/")[3]];
    return st.doorFail ? J({}, 500) : J({ contact: { value: c.v, timestamp: iso(c.t) } });
  }
  if (u.pathname === "/v1/locations") return J({ items: [{ locationId: "L" }] });
  if (u.pathname.endsWith("/rooms")) return J({ items: [] });
  if (u.pathname === "/v1/devices/w/status") return J({ components: { main: { washerOperatingState: { machineState: { value: st.w, timestamp: iso(st.wT) }, washerJobState: { value: st.w === "run" ? "wash" : "none" } } } } });
  if (u.pathname === "/v1/devices/y/status") return J({ components: { main: { dryerOperatingState: { machineState: { value: st.y, timestamp: iso(st.yT) }, dryerJobState: { value: st.yJob ?? (st.y === "run" ? "drying" : "none"), timestamp: iso(st.yT) } } } } });
  throw new Error("모르는 주소 " + url);
};

// start: KST 시각 문자열, minutes 동안 1분씩
async function run(name, { start, minutes, sw = {}, noTs = false, away = false, sensors = false, set = {}, events = [] }, check) {
  const T0 = Date.parse(start + "+09:00");
  clock = T0;
  sent = [];
  sentAt = [];
  st = { w: "run", y: "stop", sw, noTs, away, sensors, calls: 0, log: [], door: { cw: { v: "closed", t: T0 - 600 * MIN }, cy: { v: "closed", t: T0 - 600 * MIN } }, ...set };
  const env = { DB: d1(), TG_TOKEN: "T", TG_CHAT_ID: "1", ST_CLIENT_ID: "x", ST_CLIENT_SECRET: "y" };
  await env.DB.prepare("INSERT INTO kv (k,v,exp) VALUES (?,?,NULL)").bind("st_tokens", JSON.stringify({ access: "a", refresh: "r", exp: T0 / 1000 + 1e6 })).run();
  const ev = events.map(([m, f]) => ({ t: T0 + m * MIN, f })).sort((a, b) => a.t - b.t);
  for (let m = 0; m <= minutes; m++) {
    const tick = T0 + m * MIN;
    while (ev.length && ev[0].t <= tick) {
      clock = ev[0].t;
      ev.shift().f(st, clock);
    }
    clock = tick;
    // awayTick이 적는 폰 위치 (모두 외출 = not present)
    const pv = st.away ? "not present" : "present";
    await env.DB.prepare("INSERT OR REPLACE INTO kv (k,v,exp) VALUES (?,?,NULL)").bind("presence", JSON.stringify({ 폰1: pv, 폰2: pv })).run();
    await env.DB.prepare("INSERT OR REPLACE INTO kv (k,v,exp) VALUES (?,?,NULL)").bind("presence_ts", String(Math.floor(clock / 1000))).run();
    await laundryTick(env);
  }
  try {
    check(sent, sentAt);
    console.log(`통과: ${name} (SmartThings ${st.calls}회)`);
  } catch (e) {
    console.error(`실패: ${name}\n${e.message}\n보낸 알림: ${JSON.stringify(sent, null, 1)}`);
    process.exitCode = 1;
  }
}
const kstAt = (s) => Date.parse(s + "+09:00");
const has = (s, re) => s.some((x) => re.test(x));
const done = (s, t) => (s.w = "stop");
// 첫 알림이 '밤사이 끝났어요'이고 기상 시각부터 3분 안에 감 (그 뒤 30분 간격 다시 알림은 평소대로)
const first = (wakeAt) => (s, at) => {
  assert.match(s[0] ?? "", /밤사이 끝났어요/);
  const d = (at[0] - kstAt(wakeAt)) / MIN;
  assert.ok(d >= 0 && d <= 3, `첫 알림이 기상 ${d}분 뒤`);
};

await run("낮에 끝남 → 바로 알림", { start: "2026-12-26T14:00:00", minutes: 20, events: [[5, done]] }, (s) => assert.ok(/^🧺 세탁기 끝났어요/.test(s[0] ?? "")));

await run("새벽에 끝남 → 조용, 06:30 거실 등 켜면 알림", { start: "2026-12-26T00:50:00", minutes: 400, events: [[7, done], [340, (s, t) => (s.sw.l1 = { v: "on", t })]] }, first("2026-12-26T06:30:00"));

await run("밤새 켜 둔 등·05시 전 동작 감지는 기상 아님 → 10시에 알림", {
  start: "2026-12-26T00:50:00", minutes: 560,
  sw: { l2: { v: "on", t: kstAt("2026-12-25T22:00:00") } },
  events: [[7, done], [190, (s, t) => (s.motion = { v: "active", t })], [192, (s, t) => (s.motion = { v: "inactive", t })]],
}, first("2026-12-26T10:00:00"));

await run("전기매트 켜짐은 기상 아님, 동작 감지 07:10 → 알림", {
  start: "2026-12-26T04:00:00", minutes: 260,
  events: [[10, done], [70, (s, t) => (s.sw.h = { v: "on", t })], [190, (s, t) => (s.motion = { v: "active", t })]],
}, first("2026-12-26T07:10:00"));

await run("켜진 시각을 못 받아도 새로 켜진 등이면 기상", {
  start: "2026-12-26T00:50:00", minutes: 400, noTs: true,
  sw: { l2: { v: "on", t: 0 } },
  events: [[7, done], [340, (s, t) => (s.sw.l1 = { v: "on", t })]],
}, first("2026-12-26T06:30:00"));

await run("새벽에 끝난 세탁기 → 아침에 건조기 시작하면 알림 없음", {
  start: "2026-12-26T00:50:00", minutes: 400,
  events: [[7, done], [300, (s) => (s.y = "run")]],
}, (s) => assert.ok(!has(s, /세탁기/), "세탁기 알림 없어야 함"));

const leave = (s) => (s.away = true);
const home = (s) => (s.away = false);
await run("외출 중에 끝남 → 조용, 귀가하면 한 번 알림", { start: "2026-12-26T10:30:00", minutes: 200, away: true, events: [[16, done], [150, home]] }, (s, at) => {
  assert.match(s[0] ?? "", /외출 중에 끝났어요/);
  const d = (at[0] - kstAt("2026-12-26T13:00:00")) / MIN;
  assert.ok(d >= 0 && d <= 3, `첫 알림이 귀가 ${d}분 뒤`);
});
await run("다시 알림 도중 외출 → 멈춤, 귀가하면 이어서 알림", { start: "2026-12-26T10:40:00", minutes: 200, events: [[6, done], [30, leave], [140, home]] }, (s, at) => {
  assert.match(s[0], /끝났어요 \(/);
  assert.match(s[1], /\(1\/4\)/);
  const gone = at.filter((x) => x > kstAt("2026-12-26T11:10:00") && x < kstAt("2026-12-26T13:00:00"));
  assert.equal(gone.length, 0, "외출 중 알림 없어야 함");
  assert.match(s[2] ?? "", /끝난 지 2시간 \d+분 됐어요/);
});
await run("외출 중에 끝나고 귀가 전에 건조기 시작(원격) → 알림 없음", { start: "2026-12-26T10:30:00", minutes: 200, away: true, events: [[16, done], [60, (s) => (s.y = "run")], [150, home]] }, (s) => assert.ok(!has(s, /세탁기/)));

// ── 세탁기·건조기 문 센서 ──
const door = (id, v) => (s, t) => ((s.door[id] = { v, t }), s.log.push({ id, v, t }));
const wDone = (s, t) => ((s.w = "stop"), (s.wT = t));
const yDone = (s, t) => ((s.y = "stop"), (s.yT = t));
const day = { start: "2026-12-26T14:00:00", minutes: 180, sensors: true };
const none = (re) => (s) => assert.ok(!has(s, re), `${re} 알림 없어야 함`);

await run("문 센서: 끝난 뒤 문 열면 다시 알림 없음", { ...day, events: [[5, wDone], [12, door("cw", "open")]] }, (s) => assert.equal(s.length, 1));
await run("문 센서: 조회 사이에 잠깐 여닫아도 꺼낸 것", { ...day, events: [[5, wDone], [12.1, door("cw", "open")], [12.3, door("cw", "closed")]] }, (s) => assert.equal(s.length, 1));
await run("문 센서: 안 열면 예전처럼 다시 알림 4번", { ...day, events: [[5, wDone]] }, (s) => assert.equal(s.length, 5));
await run("문 센서: 같은 '닫힘'을 다시 보낸 것은 꺼낸 것 아님", { ...day, events: [[5, wDone], [12, (s, t) => (s.door.cw.t = t)]] }, (s) => assert.equal(s.length, 5));
await run("문 센서: 못 읽으면 예전처럼 알림", { ...day, set: { doorFail: true }, events: [[5, wDone], [12, door("cw", "open")]] }, (s) => assert.equal(s.length, 5));
await run("문 센서: 끝난 것을 알아채기 전에 꺼내면 알림 없음", { ...day, events: [[3.5, wDone], [4.5, door("cw", "open")]] }, (s) => assert.equal(s.length, 0));
await run("문 센서: 세탁 시작 전 여닫은 것은 꺼낸 것 아님", { ...day, events: [[0, door("cw", "open")], [0.5, door("cw", "closed")], [5, wDone]] }, (s) => assert.equal(s.length, 5));
await run("문 센서: 건조기 문은 세탁기와 무관", { ...day, events: [[5, wDone], [12, door("cy", "open")]] }, (s) => assert.equal(s.length, 5));
await run("문 센서: 밤에 끝나고 기상 전에 꺼내면 알림 없음", { ...day, start: "2026-12-26T00:50:00", minutes: 400, events: [[7, wDone], [330, door("cw", "open")], [340, (s, t) => (s.sw.l1 = { v: "on", t })]] }, (s) => assert.equal(s.length, 0));
await run("구김 방지 중 문 열면 멈추고, 상태가 늦게 바뀌어도 새 시작으로 안 봄", {
  ...day, set: { w: "stop", y: "run" },
  events: [[5, (s, t) => ((s.yJob = "wrinklePrevent"), (s.yT = t))], [12, door("cy", "open")], [20, (s, t) => ((s.yJob = "none"), yDone(s, t))]],
}, (s) => assert.equal(s.length, 1));

const HINT = /건조기에 마른 빨래가 남아 있어요/;
await run("건조기 안 비움 → 세탁기 알림에 안내 (다시 알림을 포기한 뒤에도)", { ...day, minutes: 240, set: { y: "run" }, events: [[5, yDone], [200, wDone]] }, (s) => assert.match(s.find((x) => /^🧺 세탁기 끝났어요/.test(x)) ?? "", HINT));
await run("건조기 비움 → 안내 없음", { ...day, set: { y: "run" }, events: [[5, yDone], [20, door("cy", "open")], [60, wDone]] }, none(HINT));
await run("건조기 센서 못 읽음 → 안내 없음", { ...day, set: { y: "run", doorFail: true }, events: [[5, yDone], [60, wDone]] }, none(HINT));

// ── 세탁기 문은 습기 때문에 평소 열어 둠 (사용자 01-02) ──
const real = { names: ["세탁기 센서.", "건조기 센서"] };
const T14 = kstAt("2026-12-26T14:00:00");
const openLong = () => ({ cw: { v: "open", t: T14 - 600 * MIN }, cy: { v: "closed", t: T14 - 600 * MIN } });
await run("평소 열림 → 닫고 세탁 → 끝남: 알림, 안 열면 다시 알림", { ...day, set: { ...real, w: "stop", door: openLong() }, events: [[2, door("cw", "closed")], [3, (s, t) => ((s.w = "run"), (s.wT = t))], [60, wDone]] }, (s) => assert.ok(/^🧺 세탁기 끝났어요/.test(s[0] ?? "") && s.length >= 4));
await run("평소 열림 → 닫고 세탁 → 끝남 → 열어서 꺼내고 열어 둠: 다시 알림 없음", { ...day, set: { ...real, w: "stop", door: openLong() }, events: [[2, door("cw", "closed")], [3, (s, t) => ((s.w = "run"), (s.wT = t))], [60, wDone], [80, door("cw", "open")]] }, (s) => assert.ok(s.length <= 2));
await run("센서가 닫힘을 놓쳐 계속 '열림'이면 꺼낸 것 아님", { ...day, set: { ...real, door: openLong() }, events: [[5, wDone]] }, (s) => assert.equal(s.length, 5));
await run("계속 '열림'인 센서가 같은 값을 다시 보내도 꺼낸 것 아님", { ...day, set: { ...real, door: openLong() }, events: [[5, wDone], [12, (s, t) => (s.door.cw = { v: "open", t })]] }, (s) => assert.equal(s.length, 5));
await run("활동 기록에 '열림'이 거듭 남아도 꺼낸 것 아님", { ...day, set: { ...real, door: openLong(), log: [{ id: "cw", v: "open", t: T14 - 600 * MIN }] }, events: [[5, wDone], [12, door("cw", "open")]] }, (s) => assert.equal(s.length, 5));
