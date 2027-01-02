// 히터 온도 자동화 테스트 (node test/heat.mjs): 등록·되돌리기·지우기 + 규칙을 SmartThings처럼 돌려 보기
import { buildSync } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = new URL("..", import.meta.url).pathname;
const out = join(mkdtempSync(join(tmpdir(), "ht-")), "m.mjs");
buildSync({ entryPoints: [join(root, "src/heat.ts")], bundle: true, format: "esm", platform: "node", outfile: out });
const { prepareHeat, installHeat, removeHeat, listHeat, upgradeHeat } = await import(pathToFileURL(out).href);

let clock, st;
Date.now = () => clock;
const kstAt = (s) => Date.parse(s + "+09:00");
const DEVS = [
  ["h", "아이방 히터", "r3", ["switch"]], ["t", "온습도 센서", "r3", ["temperatureMeasurement", "relativeHumidityMeasurement"]], ["a", "에어모니터", "r3", ["temperatureMeasurement", "carbonDioxideMeasurement"]],
  ["h2", "안방 히터", "r2", ["switch"]], ["l", "도어락 스위치", "r1", ["switch"]], ["m", "아이방 전기매트", "r3", ["switch"]],
  ["p1", "폰1", "r1", ["presenceSensor"]], ["p2", "폰2", "r1", ["presenceSensor"]],
];
function d1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(join(root, "migrations")).sort()) db.exec(readFileSync(join(root, "migrations", f), "utf8"));
  const mk = (sql, a = []) => ({ bind: (...b) => mk(sql, b), first: async () => (st.q++, db.prepare(sql).get(...a) ?? null), all: async () => (st.q++, { results: db.prepare(sql).all(...a) }), run: async () => (st.q++, db.prepare(sql).run(...a), {}) });
  return { prepare: (s) => mk(s) };
}
globalThis.fetch = async (url, init = {}) => {
  if (String(url).includes("/sendMessage")) return st.sent.push(JSON.parse(init.body).text), new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  const u = new URL(url);
  const J = (o, status = 200) => new Response(JSON.stringify(o), { status });
  const p = u.pathname.split("/").slice(2);
  const body = init.body ? JSON.parse(init.body) : null;
  if (p[0] === "rules") {
    assert.equal(u.searchParams.get("locationId"), "L");
    if (init.method === "POST") {
      st.posts++;
      if (st.failAt === st.posts) return J({ error: 1 }, st.failCode ?? 422);
      const r = { ...body, id: "R" + st.posts };
      st.rules.push(r);
      return J(r);
    }
    if (init.method === "DELETE") return (st.rules = st.rules.filter((r) => r.id !== p[1])), new Response("", { status: 200 });
    return J({ items: st.rules });
  }
  if (p[0] === "locations") return J(p[2] === "rooms" ? { items: [{ roomId: "r1", name: "거실" }, { roomId: "r2", name: "안방" }, { roomId: "r3", name: "아이방" }] } : { items: [{ locationId: "L" }] });
  if (p[0] === "devices" && !p[1]) return J({ items: st.devs.map(([deviceId, label, roomId, c]) => ({ deviceId, label, roomId, locationId: "L", components: [{ id: "main", capabilities: c.map((id) => ({ id, ...(u.searchParams.get("includeStatus") ? { status: id === "temperatureMeasurement" ? { temperature: { value: st.temp } } : id === "presenceSensor" ? { presence: { value: st.pres[deviceId] } } : {} } : {}) })) }], healthState: { state: st.off.includes(deviceId) ? "OFFLINE" : "ONLINE" } })) });
  if (p[2] === "health") return J({ state: st.off.includes(p[1]) ? "OFFLINE" : "ONLINE" });
  if (p[2] === "commands") return (st.sw = body.commands[0].command), st.cmds.push([p[1], st.sw]), J({ results: [] });
  throw new Error("모르는 주소 " + url);
};
function setup(time, temp, extra = {}) {
  clock = kstAt(time);
  st = { q: 0, posts: 0, rules: [], sw: "off", cmds: [], off: [], sent: [], pres: { p1: "present", p2: "not present" }, temp, devs: DEVS, ...extra };
  const env = { DB: d1(), TG_TOKEN: "T", TG_CHAT_ID: "1", ST_CLIENT_ID: "x", ST_CLIENT_SECRET: "y" };
  return env.DB.prepare("INSERT INTO kv (k,v,exp) VALUES (?,?,NULL)").bind("st_tokens", JSON.stringify({ access: "a", refresh: "r", exp: clock / 1000 + 1e6 })).run().then(() => env);
}
const ASK = { room: "아이방", low: 23, high: 25, start: "22", end: "06:00" };
const test = async (name, f) => {
  try { await f(); console.log(`통과: ${name}`); } catch (e) { console.error(`실패: ${name}\n${e.stack}`); process.exitCode = 1; }
};

// ── SmartThings 규칙 흉내 (문서 기준: 시간 조건은 검사만, 기기 값이 바뀔 때만 if 실행, every는 그 시각에 실행) ──
const mins = () => Math.floor((clock / 1000 + 9 * 3600) / 60) % 1440;
function val(o) {
  if (o.time) return o.time.reference === "Now" ? mins() : 720 + o.time.offset.value.integer;
  if (o.device) return o.device.capability === "switch" ? st.sw : o.device.capability === "presenceSensor" ? st.pres[o.device.devices[0]] : st.temp;
  return o.integer ?? o.decimal ?? o.string;
}
function cond(c) {
  if (c.or) return c.or.some(cond);
  if (c.and) return c.and.every(cond);
  if (c.not) return !cond(c.not);
  if (c.equals) return val(c.equals.left) === val(c.equals.right);
  if (c.lessThanOrEquals) return val(c.lessThanOrEquals.left) <= val(c.lessThanOrEquals.right);
  if (c.greaterThanOrEquals) return val(c.greaterThanOrEquals.left) >= val(c.greaterThanOrEquals.right);
  if (c.between) { const s = val(c.between.start), e = val(c.between.end); assert.ok(s < e, "between 시작이 끝보다 앞이어야 함"); return val(c.between.value) >= s && val(c.between.value) < e; }
  throw new Error("모르는 조건 " + JSON.stringify(c));
}
function act(a) {
  if (a.command) { const c = a.command.commands[0].command; assert.deepEqual(a.command.devices, ["h"]); st.sw = c; st.cmds.push(["h", c, mins()]); }
  else if (a.if) { if (cond(a.if)) a.if.then.forEach(act); }
  else throw new Error("모르는 동작");
}
function tick(temp, pres) {
  clock += 60_000;
  const changed = (temp !== undefined && temp !== st.temp) || !!pres;
  if (pres) Object.assign(st.pres, pres);
  if (temp !== undefined) st.temp = temp;
  for (const r of st.rules) for (const a of r.actions) {
    if (a.every) { if (720 + a.every.specific.offset.value.integer === mins()) a.every.actions.forEach(act); }
    else if (changed) act(a);
  }
}
const until = (hhmm, temp, pres) => { const [h, m] = hhmm.split(":").map(Number); let first = true; do { tick(first ? temp : undefined, first ? pres : undefined); first = false; } while (mins() !== h * 60 + m); };
const install = async (env) => { const p = await prepareHeat(env, ASK); assert.equal(typeof p, "object", String(p)); st.q = 0; const r = await installHeat(env, p.cfg); assert.ok(st.q <= 50, `D1 조회 ${st.q}번`); return r; };

await test("기기 고르기: 히터·온습도 센서, 전기매트·다른 방 제외", async () => {
  const env = await setup("2027-01-02T20:00:00", 24);
  const p = await prepareHeat(env, ASK);
  assert.equal(p.cfg.heater.id, "h"); assert.equal(p.cfg.sensor.id, "t");
  assert.match(p.msg, /22:00~06:00: 23℃ 이하면 켜기, 25℃ 이상이면 끄기/);
  assert.equal(st.rules.length, 0); assert.equal(st.cmds.length, 0);
});
await test("거절: 도어락·매트·온도 거꾸로·센서 오프라인·히터 못 찾음", async () => {
  const env = await setup("2027-01-02T20:00:00", 24);
  for (const a of [{ heater: "도어락 스위치" }, { heater: "전기매트" }, { low: 25, high: 23 }, { high: 40 }, { low: undefined }, { end: "22:00" }, { room: "옥상" }, { room: "거실" }]) assert.equal(typeof (await prepareHeat(env, { ...ASK, ...a })), "string", JSON.stringify(a));
  st.off = ["t"]; assert.match(await prepareHeat(env, ASK), /오프라인/);
});
await test("하룻밤: 22시에 이미 추우면 켜짐 → 25도 꺼짐 → 23도 켜짐 → 6시 꺼짐, 낮에는 안 움직임", async () => {
  const env = await setup("2027-01-02T20:00:00", 24);
  assert.match(await install(env), /넣었어요/);
  assert.equal(st.rules.length, 3); assert.equal(st.cmds.length, 0);
  until("21:00", 22); assert.equal(st.sw, "off", "시간 전엔 안 켜짐");
  until("21:59"); assert.equal(st.sw, "off");
  until("22:00"); assert.equal(st.sw, "on", "22시에 켜짐");
  until("23:00", 24); assert.equal(st.sw, "on", "24도는 그대로");
  until("23:30", 25); assert.equal(st.sw, "off", "25도 꺼짐");
  until("00:30", 24); assert.equal(st.sw, "off");
  until("01:00", 23); assert.equal(st.sw, "on", "자정 넘어 23도 켜짐");
  until("05:59", 24); assert.equal(st.sw, "on");
  until("06:00"); assert.equal(st.sw, "off", "6시 꺼짐");
  const n = st.cmds.length;
  until("12:00", 20); until("18:00", 26); assert.equal(st.cmds.length, n, "낮에는 명령 없음");
});
await test("시간 안에 넣으면 지금 온도로 바로 맞춤", async () => {
  let env = await setup("2027-01-03T00:50:00", 22.5); await install(env); assert.deepEqual(st.cmds, [["h", "on"]]);
  env = await setup("2027-01-03T00:50:00", 24); await install(env); assert.deepEqual(st.cmds, []);
});
await test("다시 넣으면 예전 규칙을 바꿔치기, 남의 규칙은 그대로", async () => {
  const env = await setup("2027-01-03T00:50:00", 22);
  st.rules.push({ id: "other", name: "다른 자동화", actions: [] });
  await install(env); await install(env);
  assert.equal(st.rules.length, 4); assert.match(await listHeat(env), /등록됨/);
  assert.match(await removeHeat(env, ""), /지웠어요/);
  assert.deepEqual(st.rules.map((r) => r.id), ["other"]); assert.equal(st.sw, "off", "시간 안에 지우면 히터도 끔");
});
await test("중간에 실패하면 되돌리고 히터를 안 켬, 예전 규칙 유지", async () => {
  for (const k of [1, 2, 3]) {
    const env = await setup("2027-01-03T00:50:00", 22, { failAt: k });
    assert.match(await install(env), /등록 실패/); assert.equal(st.rules.length, 0); assert.equal(st.cmds.length, 0);
  }
  const env = await setup("2027-01-03T00:50:00", 22, { failAt: 5 });
  await install(env); const before = st.rules.map((r) => r.id);
  assert.match(await install(env), /등록 실패/); assert.deepEqual(st.rules.map((r) => r.id), before);
});
await test("권한이 없으면 다시 로그인 안내", async () => {
  const env = await setup("2027-01-03T00:50:00", 22, { failAt: 1, failCode: 403 });
  assert.match(await install(env), /\/st\/login/);
});

const OUT = { p1: "not present", p2: "not present" };
await test("아무도 없으면 22시·온도 변화에도 안 켜짐, 밤에 한 명 귀가하면 켜짐, 모두 나가면 꺼짐", async () => {
  const env = await setup("2027-01-02T20:00:00", 24, { pres: { ...OUT } });
  await install(env);
  until("22:00", 21); assert.equal(st.sw, "off", "22시 빈집");
  until("23:00", 20); assert.equal(st.sw, "off", "빈집에서 온도 변화");
  until("23:30", undefined, { p2: "present" }); assert.equal(st.sw, "on", "귀가하면 켜짐");
  until("00:30", undefined, { p1: "present" }); until("01:00", undefined, { p2: "not present" }); assert.equal(st.sw, "on", "한 명 남으면 유지");
  until("01:30", undefined, { p1: "not present" }); assert.equal(st.sw, "off", "모두 나가면 꺼짐");
  until("02:00", 19); assert.equal(st.sw, "off");
});
await test("폰 위치를 모르면 안 켜고, 폰 기기가 없으면 안 넣음", async () => {
  let env = await setup("2027-01-03T00:50:00", 20, { pres: {} });
  await install(env); assert.deepEqual(st.cmds, []); until("01:30", 19); assert.equal(st.sw, "off");
  env = await setup("2027-01-03T00:50:00", 20, { devs: DEVS.filter((d) => d[0][0] !== "p") });
  assert.match(await prepareHeat(env, ASK), /폰 위치/);
});
await test("빈집에서 넣으면 바로 안 켜고, 켜져 있으면 끔", async () => {
  const env = await setup("2027-01-03T00:50:00", 20, { pres: { ...OUT }, sw: "on" });
  await install(env); assert.deepEqual(st.cmds, [["h", "off"]]);
});
await test("재실 조건 없이 넣어 둔 자동화는 한 번 자동으로 바뀜", async () => {
  const env = await setup("2027-01-02T20:00:00", 24);
  const { cfg } = await prepareHeat(env, ASK);
  st.rules.push({ id: "old", name: "[DoorKey] 아이방 히터 온도 23~25℃", actions: [] });
  await env.DB.prepare("INSERT INTO kv (k,v,exp) VALUES (?,?,NULL)").bind("heat_rules", JSON.stringify({ 아이방: cfg })).run();
  st.q = 0; await upgradeHeat(env); assert.ok(st.q <= 40, `D1 ${st.q}번`);
  assert.equal(st.rules.length, 3); assert.ok(!st.rules.some((r) => r.id === "old")); assert.equal(st.sent.length, 1);
  await upgradeHeat(env); assert.equal(st.posts, 3); assert.equal(st.sent.length, 1);
});
