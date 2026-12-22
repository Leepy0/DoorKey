// 실내 공기: 공기 센서(CO₂·습도·미세먼지) 10분마다 조회 → 기준을 넘으면 알림, 1시간마다 기록 (추이 조회용)
//   한 기기만 봄 (월 약 4,300회). 23~07시엔 알림을 미룸
import { type Env, kst, kstHour, now } from "./env";
import { addEvent, eventsSince, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { deviceList, stGet, type Dev } from "./st";
import { everyoneAway } from "./away";

const POLL_SEC = 600;
const COOLDOWN_SEC = 3 * 3600;
const AIR_CAPS = ["carbonDioxideMeasurement", "fineDustSensor", "dustSensor", "veryFineDustSensor", "relativeHumidityMeasurement", "tvocMeasurement"];

export type Air = { co2?: number; hum?: number; pm25?: number; pm10?: number; temp?: number };

// 기준: 넘으면 알림, 돌아오면(해제 값) 다시 알릴 수 있게 됨
const RULES: { key: keyof Air; name: string; high: boolean; on: number; off: number; msg: string }[] = [
  { key: "co2", name: "CO₂", high: true, on: 1500, off: 1000, msg: "CO₂가 높아요 — 창문을 열어 환기해 주세요" },
  { key: "pm25", name: "초미세먼지", high: true, on: 35, off: 25, msg: "실내 초미세먼지가 나빠요 — 공기청정기를 켜 주세요" },
  { key: "hum", name: "습도", high: false, on: 30, off: 35, msg: "실내가 건조해요 — 가습기를 켜 주세요" },
  { key: "hum", name: "습도", high: true, on: 70, off: 65, msg: "실내 습도가 높아요 — 환기나 제습을 해 주세요" },
];
const UNIT: Record<string, string> = { co2: "ppm", hum: "%", pm25: "㎍/㎥", pm10: "㎍/㎥", temp: "℃" };
const KO: Record<string, string> = { co2: "CO₂", hum: "습도", pm25: "초미세먼지", pm10: "미세먼지", temp: "온도" };

function pickSensor(items: Dev[]): Dev | undefined {
  const score = (d: Dev) => AIR_CAPS.filter((c) => d.caps.includes(c)).length * 2 + (d.caps.includes("carbonDioxideMeasurement") ? 3 : 0);
  return items.filter((d) => score(d) >= 2).sort((a, b) => score(b) - score(a))[0];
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

export async function airTick(env: Env): Promise<void> {
  const t = now();
  if (Number((await kvGet(env.DB, "air_next")) || 0) > t) return;
  await kvPut(env.DB, "air_next", String(t + POLL_SEC), 3 * POLL_SEC);
  const l = await deviceList(env);
  const d = pickSensor(l.items ?? []);
  if (!d) return;
  const r = await stGet(env, `/v1/devices/${d.id}/status`);
  if (!r.ok) return;
  const a = readAir(r.json?.components?.main ?? {});
  if (!Object.values(a).some((v) => v != null)) return;
  await kvPut(env.DB, "air_last", JSON.stringify({ ts: t, dev: d.name, ...a }), 86400);
  // 1시간마다 기록
  const hourKey = `air_h:${Math.floor((t + 9 * 3600) / 3600)}`;
  if (!(await kvGet(env.DB, hourKey))) {
    await kvPut(env.DB, hourKey, "1", 7200);
    await addEvent(env.DB, "air", a);
  }
  // 알림
  const state: Record<string, number> = JSON.parse((await kvGet(env.DB, "air_alert")) || "{}"); // 규칙별 마지막 알림 시각 (0 = 해제됨)
  // 밤(23~07시)이나 모두 외출 중엔 알리지 않음 → 귀가 뒤에도 나쁘면 그때 알림
  const quiet = kstHour(t) >= 23 || kstHour(t) < 7 || (await everyoneAway(env));
  const msgs: string[] = [];
  RULES.forEach((rule, i) => {
    const v = a[rule.key];
    if (v == null) return;
    const over = rule.high ? v >= rule.on : v <= rule.on;
    const clear = rule.high ? v < rule.off : v > rule.off;
    if (clear) state[i] = 0;
    else if (over && !quiet && !(state[i] && t - state[i] < COOLDOWN_SEC)) {
      state[i] = t;
      msgs.push(`${rule.msg} (${rule.name} ${Math.round(v)}${UNIT[rule.key]})`);
    }
  });
  await kvPut(env.DB, "air_alert", JSON.stringify(state), 7 * 86400);
  if (msgs.length) {
    await broadcast(env, `🌬 실내 공기 (${d.name})\n${msgs.join("\n")}`);
    await addEvent(env.DB, "air_alert", { msgs });
  }
}

// 지금 값 + 지난 N시간 최저·평균·최고 (1시간마다 남긴 기록)
export async function airReport(env: Env, hours = 24): Promise<string> {
  hours = Math.min(Math.max(Math.round(hours) || 24, 1), 24 * 30);
  const last = await kvGet(env.DB, "air_last");
  const L: string[] = [];
  if (last) {
    const j = JSON.parse(last);
    L.push(`지금 (${kst(j.ts).split(" ")[1]}, ${j.dev}): ${fmtAir(j)}`);
  } else L.push("공기 센서 값이 아직 없어요 (CO₂·습도·미세먼지 센서가 SmartThings에 없거나 첫 조회 전)");
  const evs = await eventsSince(env.DB, now() - hours * 3600, ["air"]);
  if (evs.length) {
    L.push(`지난 ${hours >= 48 ? `${Math.round(hours / 24)}일` : `${hours}시간`} (${evs.length}개 기록)`);
    for (const k of Object.keys(KO) as (keyof Air)[]) {
      const xs = evs.map((e) => e.data[k]).filter((v): v is number => typeof v === "number");
      if (!xs.length) continue;
      const max = Math.max(...xs);
      const at = evs.find((e) => e.data[k] === max);
      L.push(`- ${KO[k]}: 최저 ${Math.round(Math.min(...xs))} · 평균 ${Math.round(xs.reduce((a, b) => a + b, 0) / xs.length)} · 최고 ${Math.round(max)}${UNIT[k]}${at ? ` (${kst(at.ts)})` : ""}`);
    }
  } else L.push("지난 기록 없음 (1시간마다 쌓여요)");
  return L.join("\n");
}
