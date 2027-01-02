// 실내 공기: 집 안 공기·온습도 센서를 모두 10분마다 조회 → 기준을 넘으면 '어느 방 어느 센서'인지 붙여 알림, 1시간마다 기록
//   기기 목록 한 번 조회(includeStatus)로 모든 센서 값을 받음 (월 약 4,300회). 안 되면 센서마다 조회
//   23~07시, 모두 외출 중엔 알림을 미룸 (귀가 뒤에도 나쁘면 그때 알림)
import { type Env, kst, kstHour, now } from "./env";
import { addEvent, eventsSince, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { deviceList, stGet, type Dev } from "./st";
import { everyoneAway } from "./away";

const POLL_SEC = 600;
const COOLDOWN_SEC = 3 * 3600;
const AIR_CAPS = ["carbonDioxideMeasurement", "fineDustSensor", "dustSensor", "veryFineDustSensor", "relativeHumidityMeasurement", "tvocMeasurement", "temperatureMeasurement"];
// 습도 알림을 안 하는 곳 (원래 습하거나 제습기가 따로 관리)
const NO_HUM_ROOM = /욕실|화장실|세탁실|베란다|다용도/;
// 공기 센서로 안 보는 기기 (기기 안쪽 온도를 재는 가전). 에어컨·공기청정기는 방 공기를 재므로 포함
export const NOT_SENSOR_CAP = /^(washerOperatingState|dryerOperatingState|refrigeration|refrigerationSetpoint|custom\.steamClosetOperatingState|ovenOperatingState|ovenSetpoint|dishwasherOperatingState|samsungce\.kimchiRefrigerator.*|robotCleanerMovement)$/;

export type Air = { co2?: number; hum?: number; pm25?: number; pm10?: number; temp?: number };
// 가정용 CO₂ 센서 측정 범위는 보통 400~5000ppm. 그 이상(9999 등)은 센서 오류·한계값으로 보고
// 환기 알림·리포트·브리핑에서 빼고, 두 번 연속(10분 넘게)이면 '센서 확인' 알림을 따로 보낸다 (12-28)
export const CO2_BAD = 5000;
const BAD_COOLDOWN = 24 * 3600;
export type Reading = Air & { id: string; dev: string; room: string; co2Bad?: number };

const RULES: { key: keyof Air; name: string; high: boolean; on: number; off: number; msg: string }[] = [
  { key: "co2", name: "CO₂", high: true, on: 1500, off: 1000, msg: "CO₂가 높아요 — 창문을 열어 환기해 주세요" },
  { key: "pm25", name: "초미세먼지", high: true, on: 35, off: 25, msg: "초미세먼지가 나빠요 — 공기청정기를 켜 주세요" },
  { key: "hum", name: "습도", high: false, on: 30, off: 35, msg: "건조해요 — 가습기를 켜 주세요" },
  { key: "hum", name: "습도", high: true, on: 70, off: 65, msg: "습도가 높아요 — 환기나 제습을 해 주세요" },
];
const UNIT: Record<string, string> = { co2: "ppm", hum: "%", pm25: "㎍/㎥", pm10: "㎍/㎥", temp: "℃" };
const KO: Record<string, string> = { co2: "CO₂", hum: "습도", pm25: "초미세먼지", pm10: "미세먼지", temp: "온도" };

export const where = (r: { dev: string; room: string }) => (r.room && !r.dev.includes(r.room) ? `${r.room} ${r.dev}` : r.dev);

function sensors(items: Dev[]): Dev[] {
  return items.filter((d) => AIR_CAPS.some((c) => d.caps.includes(c)) && !d.caps.some((c) => NOT_SENSOR_CAP.test(c)));
}

export function readAir(main: any): Air {
  const n = (v: any) => (typeof v === "number" ? v : undefined);
  return {
    co2: n(main.carbonDioxideMeasurement?.carbonDioxide?.value),
    hum: n(main.relativeHumidityMeasurement?.humidity?.value),
    pm25: n(main.fineDustSensor?.fineDustLevel?.value ?? main.dustSensor?.fineDustLevel?.value),
    pm10: n(main.dustSensor?.dustLevel?.value),
    temp: n(main.temperatureMeasurement?.temperature?.value),
  };
}

export const fmtAir = (a: Air) =>
  (Object.keys(KO) as (keyof Air)[]).filter((k) => a[k] != null).map((k) => `${KO[k]} ${Math.round(a[k]!)}${UNIT[k]}`).join(" · ");

const hasAny = (a: Air) => Object.values(a).some((v) => v != null);

// 범위를 벗어난 CO₂ 값은 co2에서 빼고 co2Bad로 따로 둔다
function checked(r: Reading): Reading {
  if (r.co2 != null && r.co2 >= CO2_BAD) {
    r.co2Bad = r.co2;
    delete r.co2;
  }
  return r;
}

// 모든 센서 현재 값
async function readAll(env: Env): Promise<Reading[]> {
  const l = await deviceList(env);
  const ss = sensors(l.items ?? []);
  if (!ss.length) return [];
  const out: Reading[] = [];
  // 오프라인 센서는 SmartThings에 남은 옛 값이라 뺀다
  const r = await stGet(env, "/v1/devices?includeStatus=true&includeHealth=true");
  if (r.ok) {
    const byId = new Map<string, any>((r.json?.items ?? []).map((it: any) => [it.deviceId, it]));
    for (const d of ss) {
      if ((byId.get(d.id)?.healthState?.state ?? byId.get(d.id)?.health?.state) === "OFFLINE") continue;
      const main = byId.get(d.id)?.components?.find((c: any) => c.id === "main");
      const caps: Record<string, any> = {};
      for (const c of main?.capabilities ?? []) if (c.status) caps[c.id] = c.status;
      const a = readAir(caps);
      if (hasAny(a)) out.push(checked({ id: d.id, dev: d.name, room: d.room, ...a }));
    }
  }
  if (!out.length)
    for (const d of ss.slice(0, 6)) {
      const h = await stGet(env, `/v1/devices/${d.id}/health`);
      if (h.ok && h.json?.state === "OFFLINE") continue;
      const s = await stGet(env, `/v1/devices/${d.id}/components/main/status`);
      const a = s.ok ? readAir(s.json ?? {}) : {};
      if (hasAny(a)) out.push(checked({ id: d.id, dev: d.name, room: d.room, ...a }));
    }
  return out;
}

export async function airTick(env: Env): Promise<void> {
  const t = now();
  if (Number((await kvGet(env.DB, "air_next")) || 0) > t) return;
  await kvPut(env.DB, "air_next", String(t + POLL_SEC), 3 * POLL_SEC);
  const list = await readAll(env);
  if (!list.length) return;
  await kvPut(env.DB, "air_last", JSON.stringify({ ts: t, list }), 86400);
  // 1시간마다 센서별 기록
  const hourKey = `air_h:${Math.floor((t + 9 * 3600) / 3600)}`;
  if (!(await kvGet(env.DB, hourKey))) {
    await kvPut(env.DB, hourKey, "1", 7200);
    for (const x of list) await addEvent(env.DB, "air", x);
  }
  // 알림: 센서·규칙마다 마지막 알림 시각 (0 = 해제됨)
  const state: Record<string, number> = JSON.parse((await kvGet(env.DB, "air_alert2")) || "{}");
  const quiet = kstHour(t) >= 23 || kstHour(t) < 7 || (await everyoneAway(env));
  const msgs: string[] = [];
  for (const x of list) {
    RULES.forEach((rule, i) => {
      const v = x[rule.key];
      if (v == null) return;
      if (rule.key === "hum" && NO_HUM_ROOM.test(`${x.room}${x.dev}`)) return;
      const k = `${x.id}:${i}`;
      const over = rule.high ? v >= rule.on : v <= rule.on;
      const clear = rule.high ? v < rule.off : v > rule.off;
      if (clear) state[k] = 0;
      else if (over && !quiet && !(state[k] && t - state[k] < COOLDOWN_SEC)) {
        state[k] = t;
        msgs.push(`- ${where(x)}: ${rule.msg} (${rule.name} ${Math.round(v)}${UNIT[rule.key]})`);
      }
    });
  }
  // 센서 이상값: 두 번 연속 보이면 한 번 알림 (하루 1번까지), 정상으로 돌아오면 해제
  const bad: Record<string, { first: number; sent?: number }> = JSON.parse((await kvGet(env.DB, "air_bad")) || "{}");
  for (const x of list) {
    if (x.co2Bad == null) {
      if (bad[x.id] && !bad[x.id].sent) delete bad[x.id];
      else if (bad[x.id]?.sent && t - bad[x.id].sent! > BAD_COOLDOWN) delete bad[x.id];
      continue;
    }
    const b = (bad[x.id] ??= { first: t });
    if (t - b.first >= POLL_SEC - 60 && !quiet && !(b.sent && t - b.sent < BAD_COOLDOWN)) {
      b.sent = t;
      msgs.push(`- ${where(x)}: CO₂ 값이 ${Math.round(x.co2Bad)}ppm으로 측정 범위를 벗어났어요 — 센서 확인이 필요해요 (전원을 껐다 켜 보세요. 실제로 답답하면 환기도 해 주세요)`);
      await addEvent(env.DB, "air_bad", { dev: x.dev, room: x.room, co2: x.co2Bad });
    }
  }
  await kvPut(env.DB, "air_bad", JSON.stringify(bad), 7 * 86400);
  await kvPut(env.DB, "air_alert2", JSON.stringify(state), 7 * 86400);
  if (msgs.length) {
    await broadcast(env, msgs.length === 1 ? `🌬 ${msgs[0].slice(2)}` : `🌬 실내 공기\n${msgs.join("\n")}`);
    await addEvent(env.DB, "air_alert", { msgs });
  }
}

// 센서별 지금 값 + 지난 N시간 최저·평균·최고. place = 방·센서 이름 일부 (없으면 전부)
export async function airReport(env: Env, hours = 24, place = ""): Promise<string> {
  hours = Math.min(Math.max(Math.round(hours) || 24, 1), 24 * 30);
  const q = place.replace(/\s/g, "");
  const match = (x: { dev?: string; room?: string }) => !q || `${x.room ?? ""}${x.dev ?? ""}`.replace(/\s/g, "").includes(q) || q.includes((x.room ?? "").replace(/\s/g, "") || "\u0000");
  const last = await kvGet(env.DB, "air_last");
  const cur: Reading[] = last ? (JSON.parse(last).list ?? []) : [];
  const ts = last ? JSON.parse(last).ts : 0;
  const L: string[] = [];
  const shown = cur.filter(match);
  if (!cur.length) L.push("공기·온습도 센서 값이 아직 없어요 (첫 조회 전이거나 센서 없음)");
  else if (!shown.length) L.push(`'${place}'에 맞는 센서가 없어요. 있는 센서: ${cur.map(where).join(", ")}`);
  else {
    L.push(`지금 (${kst(ts).split(" ")[1]} 확인)`);
    for (const x of shown) L.push(`- ${where(x)}: ${fmtAir(x)}`);
  }
  const evs = (await eventsSince(env.DB, now() - hours * 3600, ["air"])).filter((e) => e.data.dev && match(e.data));
  if (evs.length && shown.length) {
    L.push(`지난 ${hours >= 48 ? `${Math.round(hours / 24)}일` : `${hours}시간`} (1시간마다 기록)`);
    const byDev = new Map<string, typeof evs>();
    for (const e of evs) byDev.set(where(e.data), [...(byDev.get(where(e.data)) ?? []), e]);
    for (const [w, es] of byDev) {
      const parts: string[] = [];
      for (const k of Object.keys(KO) as (keyof Air)[]) {
        const xs = es.map((e) => e.data[k]).filter((v): v is number => typeof v === "number");
        if (!xs.length) continue;
        const max = Math.max(...xs);
        const at = es.find((e) => e.data[k] === max);
        parts.push(`${KO[k]} ${Math.round(Math.min(...xs))}~${Math.round(max)}${UNIT[k]}${at && k !== "temp" ? `(최고 ${kst(at.ts)})` : ""}`);
      }
      L.push(`- ${w}: ${parts.join(" · ")}`);
    }
  }
  return L.join("\n");
}

// 브리핑용 한 줄
export async function airLine(env: Env): Promise<string | null> {
  const last = await kvGet(env.DB, "air_last");
  if (!last) return null;
  const j = JSON.parse(last);
  if (now() - j.ts > 1800 || !j.list?.length) return null;
  return `- 실내: ${(j.list as Reading[]).map((x) => `${where(x)} ${fmtAir(x)}`).join(" / ")}`;
}

// 브리핑용: 조치가 필요한 방만 한 줄 (없으면 null). 오프라인·습한 방(세탁실 등 습도)은 제외됨
export async function airIssueLine(env: Env): Promise<string | null> {
  const last = await kvGet(env.DB, "air_last");
  if (!last) return null;
  const j = JSON.parse(last);
  if (now() - j.ts > 1800) return null;
  const byRoom = new Map<string, { acts: Set<string>; vals: string[] }>();
  for (const x of (j.list ?? []) as Reading[]) {
    const room = x.room || x.dev;
    const r = byRoom.get(room) ?? { acts: new Set<string>(), vals: [] };
    const humOk = !NO_HUM_ROOM.test(`${x.room}${x.dev}`);
    if ((x.co2 ?? 0) >= 1000) r.acts.add("환기"), r.vals.push(`CO₂ ${Math.round(x.co2!)}`);
    if (humOk && (x.hum ?? 0) >= 70) r.acts.add("제습"), r.vals.push(`습도 ${Math.round(x.hum!)}%`);
    if (humOk && x.hum != null && x.hum <= 30) r.acts.add("가습"), r.vals.push(`습도 ${Math.round(x.hum)}%`);
    if ((x.pm25 ?? 0) >= 35) r.acts.add("공기청정기"), r.vals.push(`초미세 ${Math.round(x.pm25!)}`);
    byRoom.set(room, r);
  }
  const out = [...byRoom.entries()].filter(([, r]) => r.acts.size).map(([room, r]) => `${room} ${[...r.acts].join("·")} 필요 (${[...new Set(r.vals)].join(", ")})`);
  return out.length ? `🌬 ${out.join(" / ")}` : null;
}
