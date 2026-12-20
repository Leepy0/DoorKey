// SmartThings: 봇 전용 OAuth 앱으로 로그인하고 토큰을 D1에 둔다 (ESP 토큰과 따로)
//   GET /st/login?k=<TG_SECRET>  삼성 계정 로그인 페이지로 보냄
//   GET /st/callback             로그인 뒤 돌아오는 곳 (code → 토큰)
import { type Env, now, safeEqual, text } from "./env";
import { kvGet, kvPut, kvTake } from "./store";

const API = "https://api.smartthings.com";
const SCOPE = "r:devices:* x:devices:*";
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
  const q = new URLSearchParams({ client_id: env.ST_CLIENT_ID.trim(), response_type: "code", redirect_uri: redirectUri(url.origin), scope: SCOPE, state });
  // 공백은 + 대신 %20 (SmartThings 문서 형식)
  return Response.redirect(`${API}/oauth/authorize?${q.toString().replace(/\+/g, "%20")}`, 302);
}

export async function handleStCallback(env: Env, url: URL): Promise<Response> {
  const state = url.searchParams.get("state") || "";
  if (!state || !(await kvTake(env.DB, `st_state:${state}`))) return page("만료된 로그인이에요. /st/login 주소를 다시 열어 주세요.", 400);
  const code = url.searchParams.get("code");
  if (!code) return page(`로그인이 취소됐어요 (${(url.searchParams.get("error") || "").slice(0, 80)})`, 400);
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

export async function stGet(env: Env, path: string): Promise<{ ok: boolean; status: number; json?: any; err?: string }> {
  const tok = await stToken(env);
  if (!tok) return { ok: false, status: 0, err: refreshError };
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${tok}`, Accept: "application/json" } });
  const body = await res.text();
  await countCall(env);
  if (!res.ok) return { ok: false, status: res.status, err: `HTTP ${res.status} ${body.slice(0, 150)}` };
  try {
    return { ok: true, status: res.status, json: JSON.parse(body) };
  } catch {
    return { ok: false, status: res.status, err: "응답 해석 실패" };
  }
}

// 봇이 쓴 SmartThings 호출 수 (월별). 계정 월 10만 콜 한도를 ESP와 나눠 씀
const callKey = () => `st_calls:${new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7)}`;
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
  const r = await stGet(env, "/v1/devices");
  if (!r.ok) return `SmartThings 기기 목록 실패 — ${r.err}${r.status === 0 ? "\n연결: /st/login?k=<TG_SECRET> 주소를 폰 브라우저로 여세요." : ""}`;
  const items: any[] = r.json?.items ?? [];
  if (!items.length) return "SmartThings 기기가 0개예요 (로그인 때 고른 위치에 기기가 없거나 권한 없음).";
  const lines = items.map((d) => {
    const caps = (d.components?.[0]?.capabilities ?? []).map((c: any) => c.id).filter((c: string) => !/^(healthCheck|refresh|execute|ocf|custom\.|samsungce\.(softwareUpdate|driverVersion))/.test(c));
    return `- ${d.label || d.name} · ${caps.slice(0, 6).join(", ") || "기능 정보 없음"}`;
  });
  return `SmartThings 기기 ${items.length}개 (이번 달 봇 ST 호출 ${await stCalls(env)}회)\n${lines.join("\n")}`.slice(0, 3900);
}
