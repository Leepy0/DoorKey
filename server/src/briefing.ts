// 아침 브리핑: 05~09시(KST)에 드레스룸 조명이 그날 처음 켜지면(꺼짐→켜짐) 텔레그램으로 하루 브리핑 1번
//   날씨·강수 확률·미세먼지: Open-Meteo (무료, 키 없음, 집 좌표는 SmartThings 위치에서)
//   집 상태: 세탁 알림 상태, 실내 공기
import { type Env, kstHour, now } from "./env";
import { addEvent, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { deviceList, stGet } from "./st";

const START_H = 5;
const END_H = 9; // 9시 전까지
const TRIGGER = /드레스룸/;

const kstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

export async function morningTick(env: Env): Promise<void> {
  const h = kstHour(now());
  if (h < START_H || h >= END_H) return;
  const day = kstDay();
  if (await kvGet(env.DB, `brief:${day}`)) return; // 오늘 이미 보냄
  const l = await deviceList(env);
  const lights = (l.items ?? []).filter((d) => TRIGGER.test(d.name) && d.caps.includes("switch"));
  if (!lights.length) return;
  // 이전 상태 (오늘 것만 인정: 05시 첫 확인이 기준)
  const prev: Record<string, string> = JSON.parse((await kvGet(env.DB, `brief_sw:${day}`)) || "{}");
  const cur: Record<string, string> = {};
  let fired: string | null = null;
  for (const d of lights) {
    const r = await stGet(env, `/v1/devices/${d.id}/components/main/capabilities/switch/status`);
    const v = r.ok ? String(r.json?.switch?.value ?? "") : prev[d.id] ?? "";
    cur[d.id] = v;
    if (v === "on" && prev[d.id] === "off") fired = d.name;
  }
  await kvPut(env.DB, `brief_sw:${day}`, JSON.stringify(cur), 86400);
  if (!fired) return;
  await kvPut(env.DB, `brief:${day}`, "1", 2 * 86400);
  const msg = await buildBriefing(env);
  await broadcast(env, `☀️ 좋은 아침이에요 (${fired} 켜짐)\n${msg}`);
  await addEvent(env.DB, "briefing", { by: fired });
}

export async function buildBriefing(env: Env): Promise<string> {
  const lines: string[] = [];
  const loc = await homeLocation(env);
  if (!loc) lines.push("- 날씨: 집 위치를 못 읽음 (SmartThings 위치 좌표 없음)");
  else {
    try {
      const w = await fetchJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,weather_code&hourly=precipitation_probability&timezone=Asia%2FSeoul&forecast_days=1`,
      );
      const d = w.daily ?? {};
      const pop = d.precipitation_probability_max?.[0];
      const hourly: number[] = w.hourly?.precipitation_probability ?? [];
      // 비 올 가능성이 가장 높은 시간대 (07~22시)
      let peakH = -1;
      for (let i = 7; i < Math.min(23, hourly.length); i++) if (peakH < 0 || hourly[i] > hourly[peakH]) peakH = i;
      lines.push(`- 날씨: ${WMO[d.weather_code?.[0]] ?? "?"}, ${round(d.temperature_2m_min?.[0])}~${round(d.temperature_2m_max?.[0])}°C`);
      lines.push(`- 강수 확률: ${pop ?? "?"}%${peakH >= 0 && hourly[peakH] >= 30 ? ` (가장 높은 때 ${peakH}시 ${hourly[peakH]}%)` : ""}${(pop ?? 0) >= 50 ? " → 우산 챙기세요 ☔" : (pop ?? 0) >= 30 ? " → 작은 우산 있으면 좋아요" : ""}`);
    } catch (e) {
      lines.push(`- 날씨: 조회 실패 (${String(e).slice(0, 60)})`);
    }
    try {
      const a = await fetchJson(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${loc.lat}&longitude=${loc.lon}&hourly=pm10,pm2_5&timezone=Asia%2FSeoul&forecast_days=1`);
      const pm10 = maxDay(a.hourly?.pm10);
      const pm25 = maxDay(a.hourly?.pm2_5);
      lines.push(`- 미세먼지(낮 최고): ${grade(pm10, [30, 80, 150])} ${round(pm10)} · 초미세 ${grade(pm25, [15, 35, 75])} ${round(pm25)}${(pm25 ?? 0) > 35 || (pm10 ?? 0) > 80 ? " → 마스크 챙기세요 😷" : ""}`);
    } catch (e) {
      lines.push(`- 미세먼지: 조회 실패`);
    }
  }
  // 집 상태: 세탁물 방치
  const l = await deviceList(env);
  const left: string[] = [];
  for (const d of (l.items ?? []).filter((d) => d.caps.some((c) => /washerOperatingState|dryerOperatingState/.test(c)))) {
    const st = JSON.parse((await kvGet(env.DB, `ldr:${d.id}`)) || "{}");
    if (st.phase === "done") left.push(d.name);
    if (st.phase === "run") left.push(`${d.name}(도는 중)`);
  }
  lines.push(`- 세탁: ${left.length ? left.join(", ") + " 확인 필요" : "남은 것 없음"}`);
  // 실내 공기 (에어모니터)
  const air = (l.items ?? []).find((d) => d.caps.includes("fineDustSensor") || d.caps.includes("dustSensor"));
  if (air) {
    const r = await stGet(env, `/v1/devices/${air.id}/components/main/status`);
    if (r.ok) {
      const m = r.json ?? {};
      const in25 = m.fineDustSensor?.fineDustLevel?.value;
      const co2 = m.carbonDioxideMeasurement?.carbonDioxide?.value;
      if (in25 != null || co2 != null) lines.push(`- 실내: 초미세 ${in25 ?? "?"}${co2 != null ? ` · CO₂ ${co2}ppm` : ""}${(in25 ?? 0) > 35 ? " → 환기·공기청정기 추천" : ""}`);
    }
  }
  return lines.join("\n");
}

async function homeLocation(env: Env): Promise<{ lat: number; lon: number } | null> {
  const c = await kvGet(env.DB, "home_loc");
  if (c) return JSON.parse(c);
  const ls = await stGet(env, "/v1/locations");
  const id = ls.json?.items?.[0]?.locationId;
  if (!id) return null;
  const r = await stGet(env, `/v1/locations/${id}`);
  const lat = Number(r.json?.latitude);
  const lon = Number(r.json?.longitude);
  if (!r.ok || !isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0)) return null;
  // 소수 2자리(약 1km)로만 보관·사용
  const loc = { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 };
  await kvPut(env.DB, "home_loc", JSON.stringify(loc), 30 * 86400);
  return loc;
}

async function fetchJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const round = (v: any) => (typeof v === "number" ? Math.round(v) : "?");
function maxDay(arr: any): number | null {
  if (!Array.isArray(arr)) return null;
  const xs = arr.slice(7, 22).filter((x) => typeof x === "number");
  return xs.length ? Math.max(...xs) : null;
}
function grade(v: number | null, [a, b, c]: number[]): string {
  if (v == null) return "?";
  return v <= a ? "좋음" : v <= b ? "보통" : v <= c ? "나쁨" : "매우 나쁨";
}
const WMO: Record<number, string> = {
  0: "맑음", 1: "대체로 맑음", 2: "구름 조금", 3: "흐림", 45: "안개", 48: "안개",
  51: "이슬비", 53: "이슬비", 55: "이슬비", 56: "얼어붙는 이슬비", 57: "얼어붙는 이슬비",
  61: "비", 63: "비", 65: "강한 비", 66: "어는 비", 67: "어는 비",
  71: "눈", 73: "눈", 75: "많은 눈", 77: "싸락눈", 80: "소나기", 81: "소나기", 82: "강한 소나기",
  85: "눈보라", 86: "강한 눈보라", 95: "뇌우", 96: "우박 뇌우", 99: "우박 뇌우",
};
