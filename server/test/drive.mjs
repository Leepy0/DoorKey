// Drive 기록 테스트 (node test/drive.mjs): 봇 줄과 ESP 조각이 같은 파일에 섞여도 ESP 위치가 안 어긋나는지
import { buildSync } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = new URL("..", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "drv-"));
writeFileSync(join(dir, "e.ts"), `export { driveTick } from "${root}src/drive.ts"; export { handleTrace } from "${root}src/trace.ts";`);
buildSync({ entryPoints: [join(dir, "e.ts")], bundle: true, format: "esm", platform: "node", outfile: join(dir, "m.mjs") });
const { driveTick, handleTrace } = await import(pathToFileURL(join(dir, "m.mjs")).href);

let clock, files, hist, calls;
Date.now = () => clock;
const MIN = 60_000;
const enc = new TextEncoder();
function d1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(join(root, "migrations")).sort()) db.exec(readFileSync(join(root, "migrations", f), "utf8"));
  const mk = (sql, a = []) => ({
    bind: (...b) => mk(sql, b),
    first: async () => db.prepare(sql).get(...a) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...a) }),
    run: async () => { const r = db.prepare(sql).run(...a); return { meta: { changes: r.changes } }; },
  });
  return { prepare: (s) => mk(s), batch: async (ss) => Promise.all(ss.map((x) => x.run())) };
}
// Apps Script 흉내 (tools/apps-script/Code.gs와 같은 규약)
function appsScript(u, body) {
  if (u.searchParams.get("k") !== "SECRET") return "err key";
  const d = u.searchParams.get("d"), off = +u.searchParams.get("off");
  const cur = files[d] ?? new Uint8Array();
  const b = enc.encode(body);
  if (off + b.length <= cur.length) return "ok " + cur.length;
  if (off !== cur.length) return "need " + cur.length;
  const all = new Uint8Array(cur.length + b.length);
  all.set(cur);
  all.set(b, cur.length);
  files[d] = all;
  return "ok " + all.length;
}
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  const J = (o) => new Response(JSON.stringify(o));
  if (u.host === "script.test") {
    calls.as++;
    const body = init?.body == null ? "" : typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body);
    return new Response(appsScript(u, body));
  }
  if (u.pathname.includes("/sendMessage")) return J({ ok: true, result: { message_id: 1 } });
  calls.st++;
  const dev = (id, label, cap) => ({ deviceId: id, label, locationId: "L", components: [{ id: "main", capabilities: [{ id: cap }] }] });
  if (u.pathname === "/v1/devices") return J({ items: [dev("c", "현관문 센서", "contactSensor"), dev("s1", "도어락-귀가 감지", "switch"), dev("s2", "거실 등", "switch")] });
  if (u.pathname === "/v1/locations") return J({ items: [{ locationId: "L" }] });
  if (u.pathname.endsWith("/rooms")) return J({ items: [] });
  if (u.pathname.includes("/history/")) {
    const id = u.searchParams.get("deviceId");
    return J({ items: hist.filter((x) => x.id === id && x.seen <= clock).map((x) => ({ epoch: x.ms, capability: x.cap, attribute: x.attr, value: x.v })) });
  }
  throw new Error("모르는 주소 " + url);
};

async function setup() {
  clock = Date.parse("2027-01-01T19:00:00+09:00");
  files = {};
  hist = [];
  calls = { as: 0, st: 0 };
  const env = { DB: d1(), TG_TOKEN: "T", TG_CHAT_ID: "1", ST_CLIENT_ID: "x", ST_CLIENT_SECRET: "y", APPS_SCRIPT_URL: "https://script.test/exec" };
  const kv = (k, v) => env.DB.prepare("INSERT OR REPLACE INTO kv (k,v,exp) VALUES (?,?,NULL)").bind(k, v).run();
  await kv("st_tokens", JSON.stringify({ access: "a", refresh: "r", exp: 9e9 }));
  // ESP 흉내: 자기 파일 크기만 알고, 서버 답(ok/need 크기)대로 위치를 옮김
  const esp = { data: "", off: 0 };
  esp.add = (o) => (esp.data += JSON.stringify(o) + "\n");
  esp.upload = async (wrongOff) => {
    const chunk = esp.data.slice(esp.off);
    if (!chunk && wrongOff == null) return "nothing";
    const off = wrongOff ?? enc.encode(esp.data.slice(0, esp.off)).length;
    const url = new URL(`https://w/trace?d=20270101&off=${off}&k=SECRET`);
    const res = await handleTrace(env, new Request(url, { method: "POST", body: wrongOff == null ? chunk : "" }), url);
    const txt = await res.text();
    const m = /^(ok|need) (\d+)$/.exec(txt);
    if (m) esp.off = new TextDecoder().decode(enc.encode(esp.data).slice(0, +m[2])).length;
    return txt;
  };
  const tick = async () => { await driveTick(env); };
  return { env, kv, esp, tick };
}
const lines = (d) => new TextDecoder().decode(files[d] ?? new Uint8Array()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const espOnly = (d) => lines(d).filter((x) => x.src !== "bot");

async function run(name, f) {
  try {
    await f();
    console.log(`통과: ${name}`);
  } catch (e) {
    console.error(`실패: ${name}\n${e.stack}`);
    process.exitCode = 1;
  }
}

await run("ESP 조각 → 봇 줄 → ESP 조각: 파일에 모두 있고 ESP 위치가 맞음", async () => {
  const { env, kv, esp, tick } = await setup();
  esp.add({ ts: 1, ev: "boot", n: 1 });
  assert.match(await esp.upload(), /^ok /);
  // 귀가 → 문 열림 (봇 이벤트) + 문 센서 바뀜
  await env.DB.prepare("INSERT INTO events (ts, ev, data) VALUES (?, 'door', ?)").bind(clock / 1000, JSON.stringify({ ep: "1798797600-0", openMs: 4700 })).run();
  hist.push({ id: "c", ms: clock + 4700, cap: "contactSensor", attr: "contact", v: "open", seen: clock + 30_000 }, { id: "s1", ms: clock - 1200, cap: "switch", attr: "switch", v: "on", seen: clock });
  await kv("door_st", JSON.stringify({ id: "c", v: "open", t: clock + 4700 }));
  for (let m = 0; m < 8; m += 2) { clock += 2 * MIN; await tick(); }
  esp.add({ ts: 2, ev: "arrive", n: 2 });
  esp.add({ ts: 3, ev: "unlock", n: 3, msg: "한글 ✓" });
  assert.match(await esp.upload(), /^ok /);
  assert.equal(esp.off, esp.data.length, "ESP가 다 올렸다고 봐야 함");
  const all = lines("20270101");
  assert.deepEqual(espOnly("20270101").map((x) => x.n), [1, 2, 3]);
  assert.ok(all.some((x) => x.ev === "bot_door" && x.openMs === 4700), "귀가→문 열림 줄");
  assert.ok(all.some((x) => x.ev === "bot_contact" && x.v === "open" && x.ms), "문 열림 ms 줄");
  assert.ok(all.some((x) => x.ev === "bot_switch" && x.dev === "도어락-귀가 감지"), "스위치 켜짐 줄");
  assert.ok(!all.some((x) => x.dev === "거실 등"), "도어락 아닌 스위치는 안 넣음");
  // 같은 기록을 두 번 넣지 않음
  for (let m = 0; m < 6; m += 2) { clock += 2 * MIN; await tick(); }
  assert.equal(lines("20270101").filter((x) => x.src === "bot").length, all.filter((x) => x.src === "bot").length);
});

await run("ESP가 틀린 위치로 보내면 need를 ESP 기준 크기로 돌려줌", async () => {
  const { env, esp, tick } = await setup();
  esp.add({ ts: 1, ev: "boot", n: 1 });
  await esp.upload();
  await env.DB.prepare("INSERT INTO events (ts, ev, data) VALUES (?, 'door_warn', ?)").bind(clock / 1000, JSON.stringify({ kind: "left_open" })).run();
  clock += 2 * MIN; await tick();
  const espBytes = enc.encode(esp.data).length;
  const r = await esp.upload(0); // 처음부터 다시 보냄 (재부팅 등)
  assert.equal(r, `ok ${espBytes}`, "이미 받은 조각 → ESP 크기");
  const r2 = await esp.upload(espBytes + 50);
  assert.equal(r2, `need ${espBytes}`);
  esp.add({ ts: 2, ev: "arrive", n: 2 });
  await esp.upload();
  assert.deepEqual(espOnly("20270101").map((x) => x.n), [1, 2]);
});

await run("봇이 쓰는 중이면 ESP는 503(나중에 다시), 잠금이 풀리면 정상", async () => {
  const { env, kv, esp } = await setup();
  await env.DB.prepare("INSERT INTO kv (k,v,exp) VALUES ('drv_mutex','1',?)").bind(clock / 1000 + 60).run();
  esp.add({ ts: 1, ev: "boot", n: 1 });
  const url = new URL("https://w/trace?d=20270101&off=0&k=SECRET");
  const res = await handleTrace(env, new Request(url, { method: "POST", body: esp.data }), url);
  assert.equal(res.status, 503);
  clock += 2 * MIN; // 잠금 만료
  assert.match(await esp.upload(), /^ok /);
  assert.deepEqual(espOnly("20270101").map((x) => x.n), [1]);
});

await run("ESP가 아직 안 올린 날에 봇 줄이 먼저 들어가도 ESP 첫 조각(off=0)이 이어 붙음", async () => {
  const { env, esp, tick } = await setup();
  esp.upload = esp.upload; // 비밀값을 봇이 알려면 ESP가 한 번은 올려야 함 → 빈 조각으로 흉내
  const url = new URL("https://w/trace?d=20261231&off=0&k=SECRET");
  await handleTrace(env, new Request(url, { method: "POST", body: "" }), url);
  await env.DB.prepare("INSERT INTO events (ts, ev, data) VALUES (?, 'door', ?)").bind(clock / 1000, JSON.stringify({ ep: "x", openMs: null })).run();
  clock += 2 * MIN; await tick();
  assert.equal(lines("20270101").length, 1);
  esp.add({ ts: 1, ev: "boot", n: 1 });
  assert.equal(await esp.upload(), `ok ${enc.encode(esp.data).length}`);
  assert.deepEqual(espOnly("20270101").map((x) => x.n), [1]);
});

await run("Apps Script 비밀값을 모르면(ESP가 아직 안 올림) 쓰지 않고 기다림", async () => {
  const { env, tick } = await setup();
  await env.DB.prepare("INSERT INTO events (ts, ev, data) VALUES (?, 'door', ?)").bind(clock / 1000, JSON.stringify({ ep: "x" })).run();
  clock += 2 * MIN; await tick();
  assert.equal(files["20270101"]?.length ?? 0, 0);
});
