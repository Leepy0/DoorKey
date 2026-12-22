// 아침 브리핑: 05~09시(KST)에 드레스룸 조명이 그날 처음 켜지면(꺼짐→켜짐) 텔레그램으로 하루 브리핑 1번
//   날씨·강수 확률·미세먼지: Open-Meteo (무료, 키 없음, 집 좌표는 SmartThings 위치에서)
//   집 상태: 세탁 알림 상태, 실내 공기
import { type Env, kstHour, now } from "./env";
import { addEvent, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { deviceList, stGet } from "./st";
import { airIssueLine } from "./air";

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
  await broadcast(env, `좋은 아침이에요\n${msg}`);
  await addEvent(env.DB, "briefing", { by: fired });
}

// 서너 줄로 한눈에: 날씨(+우산) · 미세먼지(나쁠 때만) · 실내 공기(조치 필요할 때만) · 세탁물·배출(해당할 때만)
export async function buildBriefing(env: Env): Promise<string> {
  const lines: string[] = [];
  const loc = await homeLocation(env);
  if (!loc) lines.push("☀ 날씨: 집 위치를 몰라요. /home 동네 이름 으로 알려 주세요");
  else {
    try {
      const w = await fetchJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&hourly=precipitation_probability&timezone=Asia%2FSeoul&forecast_days=1`,
      );
      const d = w.daily ?? {};
      const pop = d.precipitation_probability_max?.[0] ?? 0;
      const hourly: number[] = w.hourly?.precipitation_probability ?? [];
      let peakH = -1;
      for (let i = 7; i < Math.min(23, hourly.length); i++) if (peakH < 0 || hourly[i] > hourly[peakH]) peakH = i;
      const code = d.weather_code?.[0];
      // 강수 확률이 낮으면 '이슬비' 같은 날씨 코드 대신 흐림 정도로만
      const sky = pop < 30 && code >= 51 ? (code >= 71 && code <= 77 ? "흐림(눈 가능성 낮음)" : "흐림") : (WMO[code] ?? "?");
      const umbrella = pop >= 50 ? `, 우산 챙기세요 ☔ (비 ${pop}%${peakH >= 0 && hourly[peakH] >= 50 ? `, ${peakH}시쯤` : ""})` : pop >= 30 ? `, 작은 우산 (비 ${pop}%)` : "";
      lines.push(`${pop >= 50 ? "☔" : "☀"} ${sky}, ${round(d.temperature_2m_min?.[0])}~${round(d.temperature_2m_max?.[0])}°C${umbrella}`);
    } catch (e) {
      lines.push(`☀ 날씨 조회 실패`);
    }
    try {
      const a = await fetchJson(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${loc.lat}&longitude=${loc.lon}&hourly=pm10,pm2_5&timezone=Asia%2FSeoul&forecast_days=1`);
      const pm10 = maxDay(a.hourly?.pm10);
      const pm25 = maxDay(a.hourly?.pm2_5);
      const bad25 = (pm25 ?? 0) > 35;
      const bad10 = (pm10 ?? 0) > 80;
      if (bad25 || bad10) lines.push(`😷 ${bad25 ? `초미세먼지 ${grade(pm25, [15, 35, 75])}` : `미세먼지 ${grade(pm10, [30, 80, 150])}`}, 마스크 챙기세요`);
    } catch {
      /* 미세먼지는 나쁠 때만 보여 주므로 실패는 생략 */
    }
  }
  const air = await airIssueLine(env);
  if (air) lines.push(air);
  // 세탁물: 끝났는데 안 꺼낸 것 / 도는 중
  const l = await deviceList(env);
  const done: string[] = [];
  const run: string[] = [];
  for (const d of (l.items ?? []).filter((d) => d.caps.some((c) => /washerOperatingState|dryerOperatingState|steamClosetOperatingState/.test(c)))) {
    const st = JSON.parse((await kvGet(env.DB, `ldr:${d.id}`)) || "{}");
    if (st.phase === "done") {
      const h = st.doneAt ? Math.round((now() - st.doneAt) / 3600) : null;
      done.push(h ? `${d.name} ${h}시간 전` : d.name);
    }
    if (st.phase === "run") run.push(d.name);
  }
  if (done.length || run.length) lines.push(`👕 ${[done.length ? `${done.join("·")} 끝남, 꺼내 주세요` : "", run.length ? `${run.join("·")} 도는 중` : ""].filter(Boolean).join(" / ")}`);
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
  if (!today.length) return null;
  return `🗑 오늘 ${today.join("·")} 배출`;
}
