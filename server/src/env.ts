export interface Env {
  DB: D1Database;
  // 비밀값 (wrangler.toml 주석 참고)
  TG_TOKEN: string;
  TG_SECRET: string;
  TG_CHAT_ID?: string;
  NTFY_PATH: string;
  NTFY_TOKEN?: string;
  NTFY_CMD_URL?: string;
  TRACE_KEY?: string;
  APPS_SCRIPT_URL?: string;
  NTFY_FALLBACK_URL?: string;
  ANTHROPIC_API_KEY?: string;
  ST_CLIENT_ID?: string;
  ST_CLIENT_SECRET?: string;
  // 선택: SmartThings 로그인 때 요청할 권한 목록 (기본 전체)
  ST_SCOPE?: string;
  // 테스트용: SmartThings API 주소 바꾸기
  ST_API?: string;
  // 자연어 사용 한도 (USD): 하루 기본 5, 한 달 기본 100
  CLAUDE_DAILY_USD?: string;
  CLAUDE_MONTHLY_USD?: string;
  // 테스트용: Claude API 주소 바꾸기
  ANTHROPIC_BASE_URL?: string;
  // 테스트용: 텔레그램 API 주소 바꾸기 (기본 https://api.telegram.org)
  TG_API?: string;
}

// 길이가 같을 때 끝까지 비교 (응답 시간으로 비밀값을 맞혀 보지 못하게)
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  // 대시보드에 붙여 넣을 때 딸려 온 앞뒤 공백·줄바꿈은 무시
  a = a?.trim();
  b = b?.trim();
  if (!a || !b) return false;
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i % x.length] ?? 0) ^ (y[i % y.length] ?? 0);
  return diff === 0;
}

export function bearer(req: Request): string {
  const h = req.headers.get("Authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7) : "";
}

export const now = () => Math.floor(Date.now() / 1000);

// KST 표시: 12/20 18:03
export function kst(ts: number): string {
  if (!ts) return "시각 모름";
  const d = new Date((ts + 9 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function kstHour(ts: number): number {
  return new Date((ts + 9 * 3600) * 1000).getUTCHours();
}

export const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

// 주소 앞에 https:// 가 빠졌으면 붙인다 (예: "ntfy.sh/토픽"), 앞뒤 공백·끝 / 제거
export function fixUrl(u: string | undefined): string {
  let s = (u || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = "https://" + s.replace(/^\/+/, "");
  return s.replace(/\/+$/, "");
}
