// 아침 브리핑: 05~09시(KST)에 드레스룸 조명이 그날 처음 켜지면(꺼짐→켜짐) 텔레그램으로 하루 브리핑 1번
//   날씨·강수 확률·미세먼지: Open-Meteo (무료, 키 없음, 집 좌표는 SmartThings 위치에서)
//   집 상태: 세탁 알림 상태, 실내 공기
import { type Env, kstHour, now } from "./env";
import { addEvent, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { deviceList, stGet } from "./st";
import { type Air, fmtAir, readAir } from "./air";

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
  if (!loc) lines.push("- 날씨: 집 위치를 몰라요. `/home 동네 이름`으로 알려 주세요 (예: /home 서울 역삼동)");
  else {
    try {
      const w = await fetchJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,weather_code&hourly=precipitation_probability&timezone=Asia%2FSeoul&forecast_days=2`,
      );
      const d = w.daily ?? {};
      const pop = d.precipitation_probability_max?.[0];
      const hourly: number[] = w.hourly?.precipitation_probability ?? [];
      // 비 올 가능성이 가장 높은 시간대 (07~22시)
      let peakH = -1;
      for (let i = 7; i < Math.min(23, hourly.length); i++) if (peakH < 0 || hourly[i] > hourly[peakH]) peakH = i;
      lines.push(`- 날씨: ${WMO[d.weather_code?.[0]] ?? "?"}, ${round(d.temperature_2m_min?.[0])}~${round(d.temperature_2m_max?.[0])}°C`);
      lines.push(`- 강수 확률: ${pop ?? "?"}%${peakH >= 0 && hourly[peakH] >= 30 ? ` (가장 높은 때 ${peakH}시 ${hourly[peakH]}%)` : ""}${(pop ?? 0) >= 50 ? " → 우산 챙기세요 ☔" : (pop ?? 0) >= 30 ? " → 작은 우산 있으면 좋아요" : ""}`);
      // 내일 (저녁에 물어봐도 쓸모 있게)
      const pop2 = d.precipitation_probability_max?.[1];
      if (d.weather_code?.[1] != null)
        lines.push(`- 내일: ${WMO[d.weather_code[1]] ?? "?"}, ${round(d.temperature_2m_min?.[1])}~${round(d.temperature_2m_max?.[1])}°C, 강수 확률 ${pop2 ?? "?"}%${(pop2 ?? 0) >= 50 ? " ☔" : ""}`);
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
  // 실내 공기: 10분마다 보는 값이 있으면 그것 (호출 아낌), 없으면 직접 조회
  let inAir: Air | null = null;
  const al = await kvGet(env.DB, "air_last");
  if (al && now() - JSON.parse(al).ts < 1800) inAir = JSON.parse(al);
  else {
    const air = (l.items ?? []).find((d) => d.caps.includes("fineDustSensor") || d.caps.includes("dustSensor") || d.caps.includes("carbonDioxideMeasurement"));
    if (air) {
      const r = await stGet(env, `/v1/devices/${air.id}/components/main/status`);
      if (r.ok) inAir = readAir(r.json ?? {});
    }
  }
  if (inAir && fmtAir(inAir)) lines.push(`- 실내: ${fmtAir(inAir)}${(inAir.pm25 ?? 0) > 35 ? " → 공기청정기 추천" : ""}${(inAir.co2 ?? 0) >= 1500 ? " → 환기 추천" : ""}`);
  // 분리수거·쓰레기 배출
  const trash = await trashLine(env);
  if (trash) lines.push(trash);
  return lines.join("\n");
}

type Loc = { lat: number; lon: number; name?: string; src?: string };

async function homeLocation(env: Env): Promise<Loc | null> {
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
  const loc = { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100, src: "st" };
  await kvPut(env.DB, "home_loc", JSON.stringify(loc), 30 * 86400);
  return loc;
}

// 사용자가 알려 준 집 위치(동네 이름 또는 "위도,경도") → 좌표로 바꿔 D1에만 저장 (만료 없음, 코드·로그엔 안 남김)
export async function setHomeLocation(env: Env, q: string): Promise<string> {
  q = q.trim().slice(0, 80);
  if (!q) {
    const c = await kvGet(env.DB, "home_loc");
    const l: Loc | null = c ? JSON.parse(c) : null;
    return l ? `지금 집 위치: ${l.name ?? "SmartThings 위치"} (${l.lat}, ${l.lon})\n바꾸려면 /home 동네 이름` : "집 위치가 아직 없어요. /home 동네 이름 (예: /home 서울 역삼동)";
  }
  let loc: Loc | null = null;
  const m = q.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (m) loc = { lat: Number(m[1]), lon: Number(m[2]), name: "좌표" };
  else loc = (await geoNominatim(q)) ?? (await geoOpenMeteo(q));
  if (!loc || !isFinite(loc.lat) || !isFinite(loc.lon)) return `"${q}" 위치를 못 찾았어요. 시·구·동을 같이 적어 보세요 (예: 광주 서구 금호동)`;
  loc = { lat: Math.round(loc.lat * 100) / 100, lon: Math.round(loc.lon * 100) / 100, name: (loc.name || q).slice(0, 60), src: "user" };
  await kvPut(env.DB, "home_loc", JSON.stringify(loc));
  await addEvent(env.DB, "home_loc", { src: "user" });
  return `집 위치 저장: ${loc.name} (${loc.lat}, ${loc.lon})\n앞으로 브리핑 날씨는 여기 기준이에요.`;
}

async function geoNominatim(q: string): Promise<Loc | null> {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=kr&accept-language=ko&q=${encodeURIComponent(q)}`, {
      headers: { Accept: "application/json", "User-Agent": "doorkey-bot/1.0" },
    });
    if (!r.ok) return null;
    const j: any = await r.json();
    const x = j?.[0];
    if (!x) return null;
    const name = String(x.display_name ?? q).split(",").map((s: string) => s.trim()).filter((s: string) => !/^\d|대한민국/.test(s)).slice(0, 3).reverse().join(" ");
    return { lat: Number(x.lat), lon: Number(x.lon), name };
  } catch {
    return null;
  }
}

async function geoOpenMeteo(q: string): Promise<Loc | null> {
  try {
    const last = q.split(/\s+/).pop()!;
    const j = await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=ko&countryCode=KR&name=${encodeURIComponent(last)}`);
    const x = j?.results?.[0];
    if (!x) return null;
    return { lat: Number(x.latitude), lon: Number(x.longitude), name: [x.admin1, x.name].filter(Boolean).join(" ") };
  } catch {
    return null;
  }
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

// ── 분리수거·쓰레기 배출 요일 ── kv trash_days = {"1":["재활용"], ...} (0=일 … 6=토, KST)
const DAYS = "일월화수목금토";
export async function setTrashDays(env: Env, q: string): Promise<string> {
  q = q.trim().slice(0, 200);
  if (!q) {
    const t = await trashMap(env);
    if (!Object.keys(t).length) return "배출 요일이 없어요. 예: /trash 월 목 일반쓰레기, 화 재활용, 매일 음식물";
    return `배출 요일\n${[1, 2, 3, 4, 5, 6, 0].filter((d) => t[d]?.length).map((d) => `- ${DAYS[d]}: ${t[d].join(", ")}`).join("\n")}\n바꾸려면 /trash 새 내용, 지우려면 /trash 없음`;
  }
  if (/^(없음|지움|삭제|clear)$/.test(q)) {
    await kvPut(env.DB, "trash_days", "{}");
    return "배출 요일 지움";
  }
  const map: Record<number, string[]> = {};
  for (const seg of q.split(/[,;\n]/)) {
    const words = seg.trim().replace(/요일/g, "").split(/[\s·/]+/).filter(Boolean);
    let days: number[] = [];
    let i = 0;
    for (; i < words.length; i++) {
      const w = words[i];
      if (w === "매일") days.push(0, 1, 2, 3, 4, 5, 6);
      else if (w === "평일") days.push(1, 2, 3, 4, 5);
      else if (w === "주말") days.push(0, 6);
      else if (/^[월화수목금토일]+$/.test(w)) days.push(...[...w].map((c) => DAYS.indexOf(c)));
      else break;
    }
    const what = words.slice(i).join(" ").slice(0, 30);
    if (!days.length || !what) return `'${seg.trim()}'를 못 읽었어요. 예: 월 목 일반쓰레기, 화 재활용`;
    for (const d of new Set(days)) (map[d] ??= []).push(what);
  }
  if (!Object.keys(map).length) return "요일을 못 찾았어요. 예: 월 목 일반쓰레기, 화 재활용";
  await kvPut(env.DB, "trash_days", JSON.stringify(map));
  return `배출 요일 저장\n${[1, 2, 3, 4, 5, 6, 0].filter((d) => map[d]?.length).map((d) => `- ${DAYS[d]}: ${map[d].join(", ")}`).join("\n")}\n아침 브리핑에 오늘·내일 배출을 넣을게요.`;
}

async function trashMap(env: Env): Promise<Record<number, string[]>> {
  return JSON.parse((await kvGet(env.DB, "trash_days")) || "{}");
}

async function trashLine(env: Env): Promise<string | null> {
  const t = await trashMap(env);
  if (!Object.keys(t).length) return null;
  const wd = new Date(Date.now() + 9 * 3600e3).getUTCDay();
  const today = t[wd] ?? [];
  const tmr = t[(wd + 1) % 7] ?? [];
  if (!today.length && !tmr.length) return null;
  return `- 배출: ${today.length ? `오늘 ${today.join(", ")}` : "오늘 없음"}${tmr.length ? ` · 내일 ${tmr.join(", ")}` : ""}`;
}
