// 공기 알림 테스트 (node test/air.mjs): CO₂ 이상값(9999 등)은 환기 알림 대신 '센서 확인' 한 번
import { buildSync } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = new URL("..", import.meta.url).pathname;
const out = join(mkdtempSync(join(tmpdir(), "air-")), "m.mjs");
buildSync({ entryPoints: [join(root, "src/air.ts")], bundle: true, format: "esm", platform: "node", outfile: out });
const { airTick, airReport } = await import(pathToFileURL(out).href);

let clock, sent, co2;
Date.now = () => clock;
const MIN = 60_000;
function d1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(join(root, "migrations")).sort()) db.exec(readFileSync(join(root, "migrations", f), "utf8"));
  const mk = (sql, a = []) => ({ bind: (...b) => mk(sql, b), first: async () => db.prepare(sql).get(...a) ?? null, all: async () => ({ results: db.prepare(sql).all(...a) }), run: async () => (db.prepare(sql).run(...a), {}) });
  return { prepare: (s) => mk(s) };
}
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  const J = (o) => new Response(JSON.stringify(o));
  if (u.pathname.includes("/sendMessage")) return sent.push(JSON.parse(init.body).text), J({ ok: true, result: { message_id: 1 } });
  const inc = u.searchParams.get("includeStatus");
  if (u.pathname === "/v1/devices") return J({ items: [{ deviceId: "a", label: "에어모니터", roomId: "r", locationId: "L", components: [{ id: "main", capabilities: [{ id: "carbonDioxideMeasurement", ...(inc ? { status: { carbonDioxide: { value: co2 } } } : {}) }, { id: "relativeHumidityMeasurement", ...(inc ? { status: { humidity: { value: 45 } } } : {}) }] }] }] });
  if (u.pathname === "/v1/locations") return J({ items: [{ locationId: "L" }] });
  if (u.pathname.endsWith("/rooms")) return J({ items: [{ roomId: "r", name: "아이방" }] });
  throw new Error("모르는 주소 " + url);
};

async function run(name, seq, check) {
  clock = Date.parse("2026-12-28T13:00:00+09:00");
  sent = [];
  const env = { DB: d1(), TG_TOKEN: "T", TG_CHAT_ID: "1" };
  await env.DB.prepare("INSERT INTO kv (k,v,exp) VALUES (?,?,NULL)").bind("st_tokens", JSON.stringify({ access: "a", refresh: "r", exp: 9e9 })).run();
  for (const v of seq) {
    co2 = v;
    await airTick(env);
    clock += 10 * MIN;
  }
  try {
    check(sent, await airReport(env, 24, "아이방"));
    console.log(`통과: ${name}`);
  } catch (e) {
    console.error(`실패: ${name}\n${e.message}\n보낸 알림: ${JSON.stringify(sent, null, 1)}`);
    process.exitCode = 1;
  }
}
await run("9999가 한 번만 튐 → 조용", [900, 9999, 900, 900], (s) => assert.deepEqual(s, []));
await run("9999가 이어짐 → '센서 확인' 1번, 환기 알림 없음", [900, 9999, 9999, 9999, 9999, 900], (s, rep) => {
  assert.equal(s.length, 1);
  assert.match(s[0], /센서 확인/);
  assert.ok(!/환기해 주세요/.test(s[0]));
  assert.ok(!/9999/.test(rep), "리포트에 9999 없어야 함");
});
await run("실제로 높은 CO₂ 1600 → 환기 알림", [900, 1600], (s) => assert.match(s[0] ?? "", /환기해 주세요/));
