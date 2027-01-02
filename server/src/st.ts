// SmartThings: 봇 전용 OAuth 앱으로 로그인하고 토큰을 D1에 둔다 (ESP 토큰과 따로)
//   GET /st/login?k=<TG_SECRET>  삼성 계정 로그인 페이지로 보냄
//   GET /st/callback             로그인 뒤 돌아오는 곳 (code → 토큰)
import { type Env, now, safeEqual, text } from "./env";
import { kvGet, kvPut, kvTake } from "./store";

let API = "https://api.smartthings.com";
// r:locations:* 는 방 이름 조회용 (콘솔 앱 Scopes에도 있어야 함)
// 한 번 로그인으로 앞으로 쓸 권한을 모두 받아 둔다 (실제 사용은 코드에서 제한, 도어락은 항상 차단)
// 앱에 없는 권한이 있어 로그인이 실패하면 비밀값 ST_SCOPE로 목록을 바꿀 수 있음
const SCOPE_ALL = "r:devices:* w:devices:* x:devices:* r:hubs:* r:locations:* w:locations:* x:locations:* r:scenes:* x:scenes:* r:rules:* w:rules:*";
const TOK = "st_tokens";

type Tokens = { access: string; refresh: string; exp: number };

const redirectUri = (origin: string) => `${origin}/st/callback`;

function basic(env: Env): string {
  return "Basic " + btoa(`${env.ST_CLIENT_ID!.trim()}:${env.ST_CLIENT_SECRET!.trim()}`);
}

const page = (msg: string, status = 200) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:18px/1.6 sans-serif;padding:24px">${msg}</body>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });

export async function handleStLogin(env: Env, url: URL): Promise<Response> {
  if (!safeEqual(url.searchParams.get("k"), env.TG_SECRET)) return text("not found", 404);
  if (!env.ST_CLIENT_ID || !env.ST_CLIENT_SECRET) return page("ST_CLIENT_ID / ST_CLIENT_SECRET 비밀값이 없어요. Cloudflare에 넣은 뒤 다시 열어 주세요.");
  const state = crypto.randomUUID().replace(/-/g, "");
  await kvPut(env.DB, `st_state:${state}`, "1", 600);
  const q = new URLSearchParams({ client_id: env.ST_CLIENT_ID.trim(), response_type: "code", redirect_uri: redirectUri(url.origin), scope: (env.ST_SCOPE || SCOPE_ALL).trim(), state });
  // 공백은 + 대신 %20 (SmartThings 문서 형식)
  return Response.redirect(`${API}/oauth/authorize?${q.toString().replace(/\+/g, "%20")}`, 302);
}

export async function handleStCallback(env: Env, url: URL): Promise<Response> {
  const state = url.searchParams.get("state") || "";
  if (!state || !(await kvTake(env.DB, `st_state:${state}`))) return page("만료된 로그인이에요. /st/login 주소를 다시 열어 주세요.", 400);
  const code = url.searchParams.get("code");
  if (!code) {
    const err = (url.searchParams.get("error") || "").slice(0, 80);
    const hint = /scope/i.test(err) ? "<br>앱에 없는 권한을 요청했어요. 콘솔 앱 Scopes에 모두 켜 두거나 알려 주세요." : "";
    return page(`로그인이 취소됐어요 (${err})${hint}`, 400);
  }
  const r = await tokenRequest(env, { grant_type: "authorization_code", code, client_id: env.ST_CLIENT_ID!.trim(), redirect_uri: redirectUri(url.origin) });
  if (typeof r === "string") return page(`토큰 발급 실패: ${r}`, 502);
  const n = await deviceCount(env);
  return page(`SmartThings 연결 완료 ✅<br>보이는 기기 ${n ?? "?"}개<br>이 창은 닫아도 돼요. 봇에게 <b>/st</b> 를 보내 기기 목록을 볼 수 있어요.`);
}

async function tokenRequest(env: Env, form: Record<string, string>): Promise<Tokens | string> {
  const res = await fetch(`${API}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", Authorization: basic(env) },
    body: new URLSearchParams(form),
  });
  const body = await res.text();
  if (!res.ok) return `HTTP ${res.status} ${body.slice(0, 150)}`;
  let j: any;
  try {
    j = JSON.parse(body);
  } catch {
    return "응답 해석 실패";
  }
  if (!j.access_token) return "access_token 없음";
  const old = form.refresh_token || "";
  const t: Tokens = { access: j.access_token, refresh: j.refresh_token || old, exp: now() + (Number(j.expires_in) || 86400) };
  // 새 리프레시 토큰은 바로 저장 (회전되면 옛 값은 무효)
  await kvPut(env.DB, TOK, JSON.stringify(t));
  return t;
}

let refreshError = "";

// 유효한 access token. 만료 10분 전이면 갱신
export async function stToken(env: Env): Promise<string | null> {
  if (env.ST_API) API = env.ST_API; // 테스트용
  const raw = await kvGet(env.DB, TOK);
  if (!raw) {
    refreshError = "SmartThings 로그인 안 됨";
    return null;
  }
  const t: Tokens = JSON.parse(raw);
  if (t.exp - now() > 600) return t.access;
  if (!env.ST_CLIENT_ID || !env.ST_CLIENT_SECRET) {
    refreshError = "ST_CLIENT_ID / ST_CLIENT_SECRET 없음";
    return null;
  }
  const r = await tokenRequest(env, { grant_type: "refresh_token", refresh_token: t.refresh, client_id: env.ST_CLIENT_ID.trim() });
  if (typeof r === "string") {
    refreshError = `토큰 갱신 실패: ${r}`;
    return null;
  }
  return r.access;
}

export const stError = () => refreshError;

export async function stGet(env: Env, path: string, post?: object, method = post ? "POST" : "GET"): Promise<{ ok: boolean; status: number; json?: any; err?: string }> {
  const tok = await stToken(env);
  if (!tok) return { ok: false, status: 0, err: refreshError };
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tok}`, Accept: "application/json", ...(post ? { "Content-Type": "application/json" } : {}) },
    body: post ? JSON.stringify(post) : undefined,
  });
  const body = await res.text();
  await countCall(env);
  if (!res.ok) return { ok: false, status: res.status, err: `HTTP ${res.status} ${body.slice(0, 150)}` };
  if (method === "DELETE") return { ok: true, status: res.status }; // 본문이 비어 있을 수 있음
  try {
    return { ok: true, status: res.status, json: JSON.parse(body) };
  } catch {
    return { ok: false, status: res.status, err: "응답 해석 실패" };
  }
}

// 봇이 쓴 SmartThings 호출 수 (월별). 계정 월 10만 콜 한도를 ESP와 나눠 씀
const callKey = () => `st_calls:${new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7)}`;
export async function stCallsMonth(env: Env): Promise<number> {
  return parseInt((await kvGet(env.DB, callKey())) || "0", 10) || 0;
}
async function countCall(env: Env): Promise<void> {
  const n = parseInt((await kvGet(env.DB, callKey())) || "0", 10) || 0;
  await kvPut(env.DB, callKey(), String(n + 1), 40 * 86400);
}
export async function stCalls(env: Env): Promise<number> {
  return parseInt((await kvGet(env.DB, callKey())) || "0", 10) || 0;
}

async function deviceCount(env: Env): Promise<number | null> {
  const r = await stGet(env, "/v1/devices");
  return r.ok ? (r.json?.items?.length ?? 0) : null;
}

// /st : 기기 목록 (이름 · 방 · 주요 기능)
export async function buildStDevices(env: Env): Promise<string> {
  const l = await deviceList(env, true);
  if (!l.items) return `SmartThings 기기 목록 실패 — ${l.err}${/로그인 안 됨/.test(l.err || "") ? "\n연결: /st/login?k=<TG_SECRET> 주소를 폰 브라우저로 여세요." : ""}`;
  if (!l.items.length) return "SmartThings 기기가 0개예요 (로그인 때 고른 위치에 기기가 없거나 권한 없음).";
  const groups = new Map<string, Dev[]>();
  for (const d of l.items) groups.set(d.room || "방 미지정", [...(groups.get(d.room || "방 미지정") ?? []), d]);
  const noise = /^(healthCheck|refresh|execute|ocf|custom\.|samsungce\.(softwareUpdate|driverVersion|deviceIdentification)|firmwareUpdate)/;
  const out: string[] = [];
  for (const [room, ds] of groups) {
    out.push(`[${room}]`);
    for (const d of ds) out.push(`- ${d.name} · ${d.caps.filter((c) => !noise.test(c)).slice(0, 5).join(", ") || "기능 정보 없음"}`);
  }
  const warn = roomError ? `\n⚠ ${roomError} — 콘솔 앱 Scopes에 r:locations:* 추가 후 /st/login 다시` : "";
  return `SmartThings 기기 ${l.items.length}개 (이번 달 봇 ST 호출 ${await stCalls(env)}회)${warn}\n${out.join("\n")}`.slice(0, 3900);
}

// 기기 목록은 1시간 캐시 (호출 아끼기)
export type Dev = { id: string; name: string; room: string; caps: string[] };
let roomError = "";
export async function deviceList(env: Env, fresh = false): Promise<{ items?: Dev[]; err?: string }> {
  const c = fresh ? null : await kvGet(env.DB, "st_devices3");
  if (c) {
    const j = JSON.parse(c);
    roomError = j.roomError || "";
    return { items: j.items };
  }
  const r = await stGet(env, "/v1/devices");
  if (!r.ok) return { err: r.err };
  const raw: any[] = r.json?.items ?? [];
  // 방 이름 (권한 r:locations:* 없으면 방 없이)
  const rooms: Record<string, string> = {};
  roomError = "";
  for (const loc of [...new Set(raw.map((d) => d.locationId).filter(Boolean))]) {
    const rr = await stGet(env, `/v1/locations/${loc}/rooms`);
    if (rr.ok) for (const x of rr.json?.items ?? []) rooms[x.roomId] = x.name;
    else roomError = rr.status === 403 || rr.status === 401 ? "방 이름 권한 없음(r:locations:*)" : `방 조회 실패 ${rr.err}`;
  }
  const items: Dev[] = raw.map((d: any) => ({
    id: d.deviceId,
    name: d.label || d.name,
    room: rooms[d.roomId] || "",
    caps: (d.components?.find((c: any) => c.id === "main")?.capabilities ?? []).map((c: any) => c.id),
  }));
  await kvPut(env.DB, "st_devices3", JSON.stringify({ items, roomError }), 3600);
  return { items };
}

const SKIP_CAP = /^(healthCheck|refresh|execute|ocf|samsungce\.(softwareUpdate|driverVersion|deviceIdentification)|custom\.disabledCapabilities|custom\.disabledComponents)$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function fmtKst(iso: string): string {
  const t = Date.parse(iso);
  if (isNaN(t)) return iso;
  const d = new Date(t + 9 * 3600e3);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} KST`;
}

// 기기 하나의 현재 상태 (읽기만). name은 기기 이름 일부
export async function buildStDeviceStatus(env: Env, name: string): Promise<string> {
  const f = await findDevice(env, name);
  if (typeof f === "string") return f;
  const d = f;
  const r = await stGet(env, `/v1/devices/${d.id}/status`);
  if (!r.ok) return `${d.name} 상태 조회 실패 — ${r.err}`;
  const out: string[] = [];
  for (const [comp, caps] of Object.entries<any>(r.json?.components ?? {})) {
    for (const [cap, attrs] of Object.entries<any>(caps)) {
      if (SKIP_CAP.test(cap)) continue;
      for (const [attr, v] of Object.entries<any>(attrs)) {
        if (v?.value == null || v.value === "") continue;
        let val = typeof v.value === "object" ? JSON.stringify(v.value).slice(0, 120) : String(v.value);
        if (ISO.test(val)) val = `${val} (${fmtKst(val)})`;
        out.push(`${comp === "main" ? "" : comp + "."}${cap}.${attr} = ${val}${v.unit ? " " + v.unit : ""}`);
      }
    }
  }
  // 상태가 긴 기기(에어컨 등)는 잘릴 수 있어서 자주 묻는 값(현재 온도·습도·전원·모드·설정 온도)을 앞으로
  const KEY = /^(temperatureMeasurement|relativeHumidityMeasurement|switch\.|airConditionerMode|thermostatCoolingSetpoint|airConditionerFanMode|carbonDioxideMeasurement|fineDustSensor|dustSensor|switchLevel|colorTemperature|windowShade|battery)/;
  out.sort((a, b) => Number(!KEY.test(a)) - Number(!KEY.test(b)));
  const sum = laundrySummary(r.json?.components?.main ?? {});
  return `${label(d)} 현재 상태 (지금 ${fmtKst(new Date().toISOString())})\n${sum ? sum + "\n[원자료]\n" : ""}${out.join("\n")}`.slice(0, 3800);
}

const label = (d: Dev) => (d.room ? `${d.name}(${d.room})` : d.name);

// 이름(일부)으로 기기 하나 찾기. "커튼#2"처럼 같은 이름 중 몇 번째인지도 받음
export async function findDevice(env: Env, name: string): Promise<Dev | string> {
  const l = await deviceList(env);
  if (!l.items) return `기기 목록 실패 — ${l.err}`;
  const m = name.match(/^(.*?)\s*#(\d+)$/);
  const norm = (x: string) => x.replace(/[\s()]/g, "").toLowerCase();
  const q = norm(m ? m[1] : name);
  const keys = (d: Dev) => [norm(d.name), norm(d.room + d.name), norm(d.name + d.room)];
  const exact = l.items.filter((d) => keys(d).includes(q));
  const hits = exact.length ? exact : l.items.filter((d) => keys(d).some((k) => k.includes(q)));
  if (!hits.length) return `'${name}' 기기 없음. 있는 기기: ${l.items.map(label).join(", ")}`;
  if (m && hits[+m[2] - 1]) return hits[+m[2] - 1];
  if (hits.length > 1) return `'${name}'에 맞는 기기가 여러 개: ${hits.map((d, i) => `${label(d)}#${i + 1}`).join(", ")} — 사용자에게 어느 것인지 물어보고 '방 이름+기기 이름' 또는 '이름#번호'로 다시`;
  return hits[0];
}

// ── 제어 ──
// 도어락·잠금 관련은 어떤 경우에도 막는다 (문 열기는 봇으로 안 함)
const BLOCK_NAME = /도어락|현관|우리집|lock/i;
const BLOCK_CAP = /lock/i;
export const blocked = (d: Dev) => BLOCK_NAME.test(d.name) || d.caps.some((c) => BLOCK_CAP.test(c));
// 켜기 전에 확인 버튼이 필요한 기기 (난방·조리). 끄기는 바로
const CONFIRM_NAME = /히터|매트|오븐|전기|난로|보일러/;
const CONFIRM_CAP = /^(ovenMode|ovenOperatingState|ovenSetpoint)$/;

// 허용 명령: capability → command → 인자 검사
const ALLOWED: Record<string, Record<string, (a: any[]) => any[] | null>> = {
  switch: { on: () => [], off: () => [] },
  switchLevel: { setLevel: (a) => (num(a[0], 0, 100) != null ? [num(a[0], 0, 100)] : null) },
  colorTemperature: { setColorTemperature: (a) => (num(a[0], 1500, 9000) != null ? [num(a[0], 1500, 9000)] : null) },
  windowShade: { open: () => [], close: () => [], pause: () => [] },
  windowShadeLevel: { setShadeLevel: (a) => (num(a[0], 0, 100) != null ? [num(a[0], 0, 100)] : null) },
  airConditionerMode: { setAirConditionerMode: (a) => (typeof a[0] === "string" && /^[a-zA-Z]{2,20}$/.test(a[0]) ? [a[0]] : null) },
  airConditionerFanMode: { setFanMode: (a) => (typeof a[0] === "string" && /^[a-zA-Z]{2,20}$/.test(a[0]) ? [a[0]] : null) },
  thermostatCoolingSetpoint: { setCoolingSetpoint: (a) => (num(a[0], 16, 30) != null ? [num(a[0], 16, 30)] : null) },
};
function num(v: any, lo: number, hi: number): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n) : null;
}

export type StJob = { id: string; name: string; cap: string; cmd: string; args: any[] };

// Claude/명령이 부르는 입구. 'confirm'이면 확인 버튼이 필요함, 'ok'면 실행됨
export async function stPrepare(env: Env, name: string, cap: string, cmd: string, args: any[]): Promise<{ kind: "err"; msg: string } | { kind: "confirm" | "run"; job: StJob }> {
  const d = await findDevice(env, name);
  if (typeof d === "string") return { kind: "err", msg: d };
  if (blocked(d)) return { kind: "err", msg: `${d.name}: 도어락·잠금 관련 기기는 봇으로 제어하지 않아요 (SmartThings 앱 사용)` };
  const v = ALLOWED[cap]?.[cmd];
  if (!v) return { kind: "err", msg: `허용 안 된 명령 ${cap}.${cmd}. 가능: ${Object.entries(ALLOWED).map(([c, m]) => `${c}(${Object.keys(m).join("/")})`).join(", ")}` };
  if (!d.caps.includes(cap)) return { kind: "err", msg: `${d.name}에는 ${cap} 기능이 없어요. 있는 기능: ${d.caps.join(", ")}` };
  const a = v(Array.isArray(args) ? args : []);
  if (!a) return { kind: "err", msg: `${cap}.${cmd} 인자가 잘못됨: ${JSON.stringify(args).slice(0, 60)}` };
  const job: StJob = { id: d.id, name: label(d), cap, cmd, args: a };
  const risky = (CONFIRM_NAME.test(d.name) || d.caps.some((c) => CONFIRM_CAP.test(c))) && cmd !== "off";
  return { kind: risky ? "confirm" : "run", job };
}

export async function stRun(env: Env, job: StJob): Promise<string> {
  const r = await stGet(env, `/v1/devices/${job.id}/commands`, { commands: [{ component: "main", capability: job.cap, command: job.cmd, arguments: job.args }] });
  if (!r.ok) return `${job.name} 명령 실패 — ${r.err}`;
  // SmartThings는 오프라인 기기에도 명령을 '접수'만 하고 200을 준다 → 연결 상태를 확인
  const h = await stGet(env, `/v1/devices/${job.id}/health`);
  if (h.ok && h.json?.state === "OFFLINE") return `${job.name} 명령 실패 — 기기가 오프라인이라 전달 안 됨 (전원·와이파이 확인)`;
  return `${job.name} ${describe(job)} 보냄`;
}

export function describe(j: StJob): string {
  const m: Record<string, string> = { on: "켜기", off: "끄기", open: "열기", close: "닫기", pause: "멈춤" };
  return m[j.cmd] ?? `${j.cmd}(${j.args.join(", ")})`;
}

// 수동 루틴(장면) + API로 만든 자동화. 앱에서 만든 자동 루틴은 SmartThings가 API로 안 보여 줌
export async function buildStAutomations(env: Env): Promise<string> {
  const out: string[] = [];
  const sc = await stGet(env, "/v1/scenes");
  if (sc.ok) {
    const items: any[] = sc.json?.items ?? [];
    out.push(`수동 루틴(장면) ${items.length}개`, ...items.map((x) => `- ${x.sceneName}${x.lastExecutedDate ? ` (마지막 실행 ${fmtKst(new Date(x.lastExecutedDate).toISOString())})` : ""}`));
  } else out.push(`수동 루틴 조회 실패 — ${sc.err}${sc.status === 403 ? " (r:scenes:* 권한으로 /st/login 다시)" : ""}`);
  const locs = await stGet(env, "/v1/locations");
  for (const loc of locs.ok ? (locs.json?.items ?? []) : []) {
    const r = await stGet(env, `/v1/rules?locationId=${loc.locationId}`);
    if (r.ok) {
      const items: any[] = r.json?.items ?? [];
      out.push(`봇/API로 만든 자동화 ${items.length}개`, ...items.map((x) => `- ${x.name} · ${x.status ?? ""}`));
    } else out.push(`자동화 조회 실패 — ${r.err}${r.status === 403 ? " (r:rules:* 권한으로 /st/login 다시)" : ""}`);
  }
  out.push("※ SmartThings 앱에서 만든 자동 루틴은 SmartThings가 API로 공개하지 않아 볼 수 없음");
  return out.join("\n").slice(0, 3800);
}

// 세탁기·건조기·에어드레서: 원자료를 그대로 읽으면 헷갈림
// 멈춰 있을 때 remainingTime은 선택된 코스 전체 시간, completionTime은 '지금+그 시간' 같은 의미 없는 값이 나옴
function laundrySummary(main: any): string {
  const op = main.dryerOperatingState ?? main.washerOperatingState;
  if (!op) return "";
  const machine = op.machineState?.value;
  const job = (op.dryerJobState ?? op.washerJobState)?.value;
  const power = main.switch?.switch?.value;
  const done = op.completionTime?.value;
  const rem = main["samsungce.dryerOperatingState"]?.remainingTime?.value ?? main["samsungce.washerOperatingState"]?.remainingTime?.value;
  const prog = main["samsungce.dryerOperatingState"]?.progress?.value ?? main["samsungce.washerOperatingState"]?.progress?.value;
  if (machine === "run")
    return `[요약] 동작 중 (${job ?? "?"})${done ? ` · 완료 예정 ${fmtKst(done)}` : ""}${rem != null ? ` · 남은 ${rem}분` : ""}${prog != null ? ` · 진행 ${prog}%` : ""}`;
  if (machine === "pause") return `[요약] 일시정지 (${job ?? "?"})${rem != null ? ` · 남은 ${rem}분` : ""} — 다시 시작해야 끝남`;
  return `[요약] 동작 안 함 (전원 ${power === "on" ? "켜짐" : power === "off" ? "꺼짐" : "?"}, ${machine ?? "?"}${job && job !== "none" ? `/${job}` : ""}). 이때 남은 시간·완료 예정 값은 선택된 코스 기본값이라 의미 없음 — 사용자에게 말하지 말 것. 마지막으로 끝난 시각은 알 수 없음`;
}
