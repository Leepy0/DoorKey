// 히터 온도 자동화: SmartThings 서버에 규칙(Rules API)을 직접 등록한다
//   예: 22:00~06:00 사이 23℃ 이하면 켜기, 25℃ 이상이면 끄기, 06:00에 끄기
//   집에 아무도 없으면(폰 위치가 모두 외출) 안 켜고, 켜진 채 모두 나가면 끈다 (사용자 01-03)
//   규칙은 SmartThings가 실행하므로 봇이 멈춰도 돈다. 등록은 사람이 확인 버튼을 눌러야 된다
//   규칙에서 시간 조건은 검사만 하고 스스로 실행을 일으키지 못한다 → 시작·종료 시각은 every 규칙으로 따로 둔다
import { type Env, now } from "./env";
import { addEvent, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { NOT_SENSOR_CAP, where } from "./air";
import { blocked, deviceList, findDevice, stGet, stRun, type Dev } from "./st";

const TZ = "Asia/Seoul";
const KEY = "heat_rules";
const HEATER = /히터|난로|온풍|라디에이터/;
// 이름을 직접 말해도 자동으로 켜지 않는 것 (조리·침구)
const NEVER = /오븐|레인지|인덕션|매트|장판|전기요|에어프라이어/;
const NEVER_CAP = /^(oven|samsungce\.(oven|cooktop)|custom\.(oven|cooktop))/i;

export type HeatCfg = { room: string; loc: string; heater: { id: string; name: string }; sensor: { id: string; name: string }; low: number; high: number; start: number; end: number; phones?: string[] };
export type HeatAsk = { room?: unknown; low?: unknown; high?: unknown; start?: unknown; end?: unknown; heater?: unknown; sensor?: unknown };

const norm = (x: string) => x.replace(/[\s()]/g, "").toLowerCase();
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const prefix = (room: string) => `[DoorKey] ${room} 히터 `;
const label = (d: Dev) => where({ dev: d.name, room: d.room });
const list = (ds: Dev[]) => ds.map(label).join(", ") || "없음";

// "22", "22:30" → 분
export function parseHm(v: unknown): number | null {
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(v ?? "").trim());
  if (!m) return null;
  const h = +m[1] === 24 ? 0 : +m[1];
  const mi = +(m[2] ?? 0);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}

export function inWindow(c: { start: number; end: number }, ts: number): boolean {
  const m = Math.floor((ts + 9 * 3600) / 60) % 1440;
  return c.start < c.end ? m >= c.start && m < c.end : m >= c.start || m < c.end;
}

// ── 규칙 만들기 ──
// 자정 기준은 '오늘 0시'인지 '오늘 24시'인지 헷갈려서 정오에서 몇 분으로 적는다
const at = (m: number) => ({ reference: "Noon", timeZoneId: TZ, offset: { value: { integer: m - 720 }, unit: "Minute" } });
const numOp = (n: number) => (Number.isInteger(n) ? { integer: n } : { decimal: n });

export function buildRules(c: HeatCfg): { name: string; timeZoneId: string; actions: object[] }[] {
  const temp = (trigger: string) => ({ device: { devices: [c.sensor.id], component: "main", capability: "temperatureMeasurement", attribute: "temperature", trigger } });
  // 이미 그 상태면 명령을 다시 안 보낸다 (온도가 바뀔 때마다 히터가 삑 소리 내지 않게)
  const isSw = (v: string) => ({ equals: { left: { device: { devices: [c.heater.id], component: "main", capability: "switch", attribute: "switch", trigger: "Never" } }, right: { string: v } } });
  const cmd = (command: string) => ({ command: { devices: [c.heater.id], commands: [{ component: "main", capability: "switch", command, arguments: [] }] } });
  const between = (a: number, b: number) => ({ between: { value: { time: { reference: "Now", timeZoneId: TZ } }, start: { time: at(a) }, end: { time: at(b) } } });
  // 자정을 넘는 시간대는 '낮 시간이 아님'으로 표현
  const inTime = c.start < c.end ? between(c.start, c.end) : { not: between(c.end, c.start) };
  const cold = (t: string) => ({ lessThanOrEquals: { left: temp(t), right: numOp(c.low) } });
  const hot = { greaterThanOrEquals: { left: temp("Always"), right: numOp(c.high) } };
  // 폰 위치: 한 명이라도 집 = 있음. 값을 모르는 폰은 집으로 치지 않는다 (켜지 않는 쪽)
  const phone = (id: string, v: string, trigger: string) => ({ equals: { left: { device: { devices: [id], component: "main", capability: "presenceSensor", attribute: "presence", trigger } }, right: { string: v } } });
  const ps = c.phones ?? [];
  const home = (t: string) => ({ or: ps.map((id) => phone(id, "present", t)) });
  const empty = { and: ps.map((id) => phone(id, "not present", "Always")) };
  const p = prefix(c.room);
  // 끄는 규칙부터 등록한다
  return [
    { name: `${p}종료 ${hm(c.end)} 끄기`, timeZoneId: TZ, actions: [{ every: { specific: at(c.end), actions: [cmd("off")] } }] },
    {
      name: `${p}온도 ${c.low}~${c.high}℃`,
      timeZoneId: TZ,
      actions: [
        { if: { and: [hot, isSw("on"), inTime], then: [cmd("off")] } },
        { if: { and: [cold("Always"), { not: isSw("on") }, home("Always"), inTime], then: [cmd("on")] } },
        { if: { and: [empty, isSw("on"), inTime], then: [cmd("off")] } },
      ],
    },
    { name: `${p}시작 ${hm(c.start)} 확인`, timeZoneId: TZ, actions: [{ every: { specific: at(c.start), actions: [{ if: { and: [cold("Never"), home("Never")], then: [cmd("on")] } }] } }] },
  ];
}

// ── 등록 준비: 기기 찾고 값 검사 → 확인 글 ──
export async function prepareHeat(env: Env, a: HeatAsk): Promise<{ cfg: HeatCfg; msg: string } | string> {
  const room = String(a.room ?? "").trim().slice(0, 20);
  const low = Number(a.low);
  const high = Number(a.high);
  const start = parseHm(a.start);
  const end = parseHm(a.end);
  if (!room) return "어느 방인지 알려 주세요 (예: 아이방)";
  if (!(low >= 5 && low <= 28 && high <= 30 && high - low >= 1)) return "온도를 확인해 주세요: 켜기 5~28℃, 끄기 30℃ 이하, 둘의 차이는 1℃ 이상";
  if (start == null || end == null || start === end) return "시작·종료 시각을 알려 주세요 (예: 22:00, 06:00)";
  const l = await deviceList(env);
  if (!l.items) return `기기 목록 실패 — ${l.err}`;
  const q = norm(room);
  const here = l.items.filter((d) => norm(d.room) === q || norm(d.name).includes(q));
  if (!here.length) return `'${room}' 방을 못 찾았어요. 있는 방: ${[...new Set(l.items.map((d) => d.room).filter(Boolean))].join(", ")}`;

  let heater: Dev;
  if (a.heater) {
    const f = await findDevice(env, String(a.heater).slice(0, 60));
    if (typeof f === "string") return f;
    heater = f;
  } else {
    const c = here.filter((d) => d.caps.includes("switch") && HEATER.test(d.name) && !blocked(d));
    if (c.length !== 1) return `${room} 히터를 ${c.length ? "하나로 정할 수 없어요" : "못 찾았어요"}. 어느 기기인지 이름을 알려 주세요: ${list(c.length ? c : here.filter((d) => d.caps.includes("switch") && !blocked(d)))}`;
    heater = c[0];
  }
  if (blocked(heater) || NEVER.test(heater.name) || heater.caps.some((c) => NEVER_CAP.test(c))) return `${heater.name}은(는) 자동으로 켜도록 넣을 수 없는 기기예요`;
  if (!heater.caps.includes("switch")) return `${heater.name}에는 켜기·끄기 기능이 없어요`;

  let sensor: Dev;
  if (a.sensor) {
    const f = await findDevice(env, String(a.sensor).slice(0, 60));
    if (typeof f === "string") return f;
    sensor = f;
    if (!sensor.caps.includes("temperatureMeasurement")) return `${sensor.name}은(는) 온도를 재지 않아요`;
  } else {
    const c = here.filter((d) => d.id !== heater.id && d.caps.includes("temperatureMeasurement") && !d.caps.some((x) => NOT_SENSOR_CAP.test(x)));
    // 온습도 센서가 있으면 공기 측정기·에어컨보다 먼저
    const t = c.filter((d) => /온습도|온도/.test(d.name));
    const pick = t.length ? t : c;
    if (pick.length !== 1) return `${room} 온도 센서를 ${pick.length ? "하나로 정할 수 없어요" : "못 찾았어요"}. 어느 센서인지 이름을 알려 주세요: ${list(pick.length ? pick : c)}`;
    sensor = pick[0];
  }

  const s = await snapshot(env);
  if (typeof s === "string") return `기기 상태 조회 실패 — ${s}`;
  const loc = s.get(heater.id)?.loc;
  if (!loc) return "히터 정보 조회 실패 — 위치 없음";
  if (s.get(sensor.id)?.offline) return `${label(sensor)} 센서가 오프라인이라 넣지 않았어요. 센서를 살린 뒤 다시 해 주세요`;
  const t = s.get(sensor.id)?.temp;
  if (t == null) return `${label(sensor)}에서 온도를 못 읽어서 넣지 않았어요`;
  const ps = phonesIn(s, loc);
  if (!ps.length) return NO_PHONE;

  const cfg: HeatCfg = { room, loc, heater: { id: heater.id, name: label(heater) }, sensor: { id: sensor.id, name: label(sensor) }, low, high, start, end };
  const msg = [
    `${room} 히터 자동화를 SmartThings에 넣을까요?`,
    `- 히터: ${cfg.heater.name}`,
    `- 온도: ${cfg.sensor.name} (지금 ${t}℃)`,
    ...describeCfg(cfg),
    `- 지금 폰 위치: ${ps.map((p) => `${p.name} ${p.presence === "present" ? "집" : p.presence === "not present" ? "외출" : "모름"}`).join(", ")}`,
    ...(s.get(heater.id)?.offline ? ["⚠ 히터가 지금 오프라인이에요. 콘센트·와이파이를 확인해 주세요"] : []),
    ...(inWindow(cfg, now()) && t <= low && someoneHome(ps) ? ["- 지금 조건에 맞아서 누르면 바로 켜져요"] : []),
    `⚠ 넣으면 이 히터는 확인 버튼 없이 저절로 켜져요. 온도 센서가 멈추면 ${hm(end)}까지 안 꺼질 수 있어요.`,
    "⚠ 폰으로만 판단해요. 폰 없는 가족만 집에 있으면 '아무도 없음'이라 안 켜져요. 안 쓰는 폰이 늘 '집'이면 모두 나가도 안 꺼져요.",
  ].join("\n");
  return { cfg, msg };
}

const describeCfg = (c: HeatCfg) => [`- ${hm(c.start)}~${hm(c.end)}: ${c.low}℃ 이하면 켜기, ${c.high}℃ 이상이면 끄기`, `- ${hm(c.end)}: 끄기`, "- 집에 아무도 없으면 안 켜고, 그 시간에 모두 나가면 끄기"];

// 온도·폰 위치·연결 상태를 한 번에 (기기마다 부르면 D1 조회 한도에 가까워짐)
type Snap = { name: string; loc: string; offline: boolean; temp: number | null; presence?: string; phone: boolean };
async function snapshot(env: Env): Promise<Map<string, Snap> | string> {
  const r = await stGet(env, "/v1/devices?includeStatus=true&includeHealth=true");
  if (!r.ok) return r.err ?? "알 수 없는 오류";
  return new Map(
    (r.json?.items ?? []).map((d: any) => {
      const caps: any[] = d.components?.find((c: any) => c.id === "main")?.capabilities ?? [];
      const cap = (id: string) => caps.find((c) => c.id === id);
      const t = cap("temperatureMeasurement")?.status?.temperature?.value;
      const s: Snap = { name: d.label || d.name, loc: d.locationId, offline: (d.healthState?.state ?? d.health?.state) === "OFFLINE", temp: typeof t === "number" ? t : null, presence: cap("presenceSensor")?.status?.presence?.value, phone: !!cap("presenceSensor") };
      return [d.deviceId, s];
    }),
  );
}
const NO_PHONE = "SmartThings에서 폰 위치 기기를 못 찾아서, 집에 사람이 있는지 알 수 없어 넣지 않았어요";
const phonesIn = (s: Map<string, Snap>, loc: string) => [...s].filter(([, d]) => d.phone && d.loc === loc).map(([id, d]) => ({ id, ...d }));
const someoneHome = (ps: { presence?: string }[]) => ps.some((p) => p.presence === "present");

const ruleErr = (r: { status: number; err?: string }) =>
  r.status === 401 || r.status === 403 ? `SmartThings가 자동화 만들기 권한을 거절했어요 (HTTP ${r.status}). /st/login 주소를 다시 열어 로그인하면 권한을 새로 받아요` : (r.err ?? "알 수 없는 오류");

// 봇이 이 방에 만들어 둔 규칙 id
async function ours(env: Env, loc: string, room: string): Promise<string[] | { err: string }> {
  const r = await stGet(env, `/v1/rules?locationId=${loc}`);
  if (!r.ok) return { err: ruleErr(r) };
  return (r.json?.items ?? []).filter((x: any) => String(x.name ?? "").startsWith(prefix(room))).map((x: any) => x.id);
}

// 지우고, 못 지운 개수를 돌려준다
async function remove(env: Env, loc: string, ids: string[]): Promise<number> {
  let bad = 0;
  for (const id of ids) if (!(await stGet(env, `/v1/rules/${id}?locationId=${loc}`, undefined, "DELETE")).ok) bad++;
  return bad;
}

const saved = async (env: Env): Promise<Record<string, HeatCfg>> => JSON.parse((await kvGet(env.DB, KEY)) || "{}");

// ── 확인 버튼을 누르면 등록 ──
export async function installHeat(env: Env, cfg: HeatCfg): Promise<string> {
  const s = await snapshot(env);
  if (typeof s === "string") return `자동화 등록 실패 — ${s}`;
  const ps = phonesIn(s, cfg.loc);
  if (!ps.length) return `자동화 등록 실패 — ${NO_PHONE}`;
  const c: HeatCfg = { ...cfg, phones: ps.map((p) => p.id) };
  const old = await ours(env, c.loc, c.room);
  if (!Array.isArray(old)) return `자동화 등록 실패 — ${old.err}`;
  const made: string[] = [];
  for (const rule of buildRules(c)) {
    const r = await stGet(env, `/v1/rules?locationId=${c.loc}`, rule);
    if (!r.ok || !r.json?.id) {
      // 일부만 남으면 켜기만 되고 끄기가 없을 수 있다 → 이번에 만든 것을 모두 되돌림
      const bad = await remove(env, c.loc, made);
      await addEvent(env.DB, "heat_rule", { room: c.room, ok: false, status: r.status });
      return `자동화 등록 실패 — ${ruleErr(r)}${bad ? `\n⚠ 만들다 만 규칙 ${bad}개를 못 지웠어요. /heat off ${c.room} 를 보내 주세요` : ""}`;
    }
    made.push(r.json.id);
  }
  // 새 규칙이 다 들어간 뒤에 예전 것을 지운다
  const bad = await remove(env, c.loc, old);
  const all = await saved(env);
  all[c.room] = c;
  await kvPut(env.DB, KEY, JSON.stringify(all));
  await addEvent(env.DB, "heat_rule", { room: c.room, ok: true, low: c.low, high: c.high, start: c.start, end: c.end });
  const out = [`${c.room} 히터 자동화를 넣었어요 ✅`, ...describeCfg(c)];
  if (bad) out.push(`⚠ 예전 규칙 ${bad}개를 못 지웠어요. /heat off ${c.room} 뒤에 다시 넣어 주세요`);
  // 규칙은 온도가 바뀔 때 움직인다 → 이미 시간 안이면 지금 온도로 한 번 맞춰 준다
  if (inWindow(c, now())) {
    const t = s.get(c.sensor.id)?.offline ? null : (s.get(c.sensor.id)?.temp ?? null);
    const away = ps.every((p) => p.presence === "not present");
    const cmd = away || (t != null && t >= c.high) ? "off" : t != null && t <= c.low && someoneHome(ps) ? "on" : null;
    if (cmd) out.push(`지금 ${away ? "모두 외출" : `${t}℃`}: ${await stRun(env, { id: c.heater.id, name: c.heater.name, cap: "switch", cmd, args: [] })}`);
  }
  out.push(`그만 쓰기: /heat off ${c.room}`);
  return out.join("\n");
}

export async function listHeat(env: Env): Promise<string> {
  const all = Object.values(await saved(env));
  const how = "넣기: /heat 방 켜는온도 끄는온도 시작 종료 (예: /heat 아이방 23 25 22 6)";
  if (!all.length) return `히터 자동화 없음\n${how}`;
  const out: string[] = [];
  for (const c of all) {
    const ids = await ours(env, c.loc, c.room);
    const st = !Array.isArray(ids) ? `확인 실패: ${ids.err}` : ids.length >= 3 ? "SmartThings에 등록됨" : `⚠ 규칙이 ${ids.length}개뿐이에요. 다시 넣어 주세요`;
    out.push(`${c.room} 히터 자동화 (${st})`, `- 히터: ${c.heater.name} · 온도: ${c.sensor.name}`, ...describeCfg(c));
  }
  return [...out, how, "지우기: /heat off 방"].join("\n");
}

export async function removeHeat(env: Env, room: string): Promise<string> {
  const all = await saved(env);
  const names = Object.keys(all);
  const key = room ? names.find((k) => norm(k) === norm(room)) : names.length === 1 ? names[0] : undefined;
  let loc = key ? all[key].loc : "";
  const name = key ?? room.trim();
  if (!name) return names.length ? `어느 방인지 알려 주세요: ${names.join(", ")}` : "히터 자동화 없음";
  // 기록이 없어도 (등록 도중 실패) 규칙이 남았을 수 있어 SmartThings에서 찾아본다
  if (!loc) loc = (await stGet(env, "/v1/locations")).json?.items?.[0]?.locationId ?? "";
  const ids = await ours(env, loc, name);
  if (!Array.isArray(ids)) return `자동화 지우기 실패 — ${ids.err}`;
  const bad = await remove(env, loc, ids);
  if (bad) return `자동화 규칙 ${bad}개를 못 지웠어요. 잠시 뒤 다시 해 주세요`;
  if (!key) return ids.length ? `${name} 히터 자동화를 지웠어요` : `${name} 히터 자동화가 없어요`;
  const c = all[key];
  delete all[key];
  await kvPut(env.DB, KEY, JSON.stringify(all));
  await addEvent(env.DB, "heat_rule", { room: key, removed: true });
  // 시간 안에 지우면 끌 규칙이 없어진다 → 히터도 끈다
  const off = inWindow(c, now()) ? `\n${await stRun(env, { id: c.heater.id, name: c.heater.name, cap: "switch", cmd: "off", args: [] })}` : "";
  return `${key} 히터 자동화를 지웠어요${off}`;
}

// 재실 조건이 없던 때(01-03 첫 배포) 넣은 자동화를 한 번 바꿔 넣는다. 실패하면 알리고 다시 시도하지 않는다
export async function upgradeHeat(env: Env): Promise<void> {
  const all = await saved(env);
  const c = Object.values(all).find((x) => !x.phones);
  if (!c) return;
  const k = `heat_up:${c.room}`;
  if (await kvGet(env.DB, k)) return;
  await kvPut(env.DB, k, "1", 7 * 86400);
  const r = await installHeat(env, c);
  await broadcast(env, r.includes("실패") ? `⚠ ${c.room} 히터 자동화에 '아무도 없으면 안 켜기'를 못 넣었어요. /heat 로 다시 넣어 주세요\n${r}` : `집에 아무도 없으면 안 켜지게 바꿨어요\n${r}`, undefined, true);
}
