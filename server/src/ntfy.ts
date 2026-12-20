// ESP 알림 받기: ESP는 알림 URL이 ntfy 토픽이라고 생각하고 보낸다 (펌웨어 Net.cpp sendNotify / sendNotifyLabel)
//   일반 알림: POST /ntfy/<NTFY_PATH>  본문 = 글, 헤더 Title / Click / Authorization
//   귀가 평가: POST /ntfy  JSON {topic: NTFY_PATH, title, message, tags, actions:[{label, body:"label <ep> <kind>"}]}
import { type Env, bearer, fixUrl, now, safeEqual, text } from "./env";
import { broadcast, type Button } from "./telegram";
import { addEvent, kvPut } from "./store";
import { isQuiet } from "./priority";

function authorized(env: Env, req: Request, topic: string): boolean {
  if (!env.NTFY_PATH || !safeEqual(topic, env.NTFY_PATH)) return false;
  if (env.NTFY_TOKEN && !safeEqual(bearer(req), env.NTFY_TOKEN)) return false;
  return true;
}

// ntfy 서버처럼 응답 (ESP는 2xx만 본다)
const ntfyOk = () =>
  new Response(JSON.stringify({ id: crypto.randomUUID().slice(0, 12), event: "message" }), {
    headers: { "Content-Type": "application/json" },
  });

export async function handleNtfyText(env: Env, req: Request, topic: string, ctx: ExecutionContext): Promise<Response> {
  if (!authorized(env, req, topic)) return text("not found", 404);
  const msg = (await req.text()).slice(0, 2000);
  const title = req.headers.get("Title") || "DoorKey";
  const click = req.headers.get("Click") || "";
  const body = click ? `${msg}\n${click}` : msg;
  const ok = (await broadcast(env, title === "DoorKey" ? body : `${title}\n${body}`, undefined, isQuiet(msg))).length > 0;
  if (!ok) await fallback(env, title, msg);
  ctx.waitUntil(addEvent(env.DB, "ntfy", { title, msg }).catch(() => {}));
  ctx.waitUntil(espSeen(env.DB, "알림", /^DoorKey \S+ · .*가동/.test(msg) ? msg : undefined).catch(() => {}));
  return ok || env.NTFY_FALLBACK_URL ? ntfyOk() : text("telegram failed", 502);
}

const KIND_KO: Record<string, string> = {
  early: "일찍",
  ok: "정상",
  late: "늦음",
  miss: "열렸어야 함",
  right: "안 연 게 맞음",
};

export async function handleNtfyJson(env: Env, req: Request, ctx: ExecutionContext): Promise<Response> {
  let j: any;
  try {
    j = await req.json();
  } catch {
    return text("bad json", 400);
  }
  if (!authorized(env, req, String(j.topic ?? ""))) return text("not found", 404);
  const msg = String(j.message ?? "").slice(0, 2000);
  const title = String(j.title ?? "DoorKey");
  // 버튼: body "label <ep> <kind>" → callback_data "lb <ep> <kind>" (64바이트 제한, ep는 20자 미만)
  const row: Button[] = [];
  let ep = "";
  for (const a of Array.isArray(j.actions) ? j.actions : []) {
    const m = /^label (\S{1,24}) (\w{1,8})$/.exec(String(a?.body ?? ""));
    if (!m) continue;
    ep = m[1];
    row.push({ text: String(a.label ?? KIND_KO[m[2]] ?? m[2]).slice(0, 20), callback_data: `lb ${m[1]} ${m[2]}` });
  }
  // 귀가 평가는 기록용이라 무음
  const sent = await broadcast(env, `${title}\n${msg}`, row.length ? [row] : undefined, true);
  const ok = sent.length > 0;
  // 여러 사람이 받았으면 한 사람이 누를 때 모두의 버튼을 지우려고 보낸 메시지를 기억한다
  if (ep && sent.length) ctx.waitUntil(kvPut(env.DB, `lbmsg:${ep}`, JSON.stringify(sent), 7 * 86400).catch(() => {}));
  if (!ok) await fallback(env, title, msg);
  // 귀가 알림은 실시간 귀가 신호로도 쓴다 (세탁 알림 연동용). opened = '일찍' 버튼이 있으면 열린 귀가
  if (ep) {
    const opened = row.some((b) => b.callback_data?.endsWith(" early"));
    ctx.waitUntil(addEvent(env.DB, "arrive_rt", { ep, opened, msg }).catch(() => {}));
  }
  ctx.waitUntil(espSeen(env.DB, "귀가 알림").catch(() => {}));
  return ok || env.NTFY_FALLBACK_URL ? ntfyOk() : text("telegram failed", 502);
}

// ESP에게서 마지막으로 소식이 온 시각 (/esp status 즉시 답용). status 답이면 그 글도 기억
export async function espSeen(db: D1Database, via: string, statusMsg?: string): Promise<void> {
  await kvPut(db, "esp_seen", JSON.stringify({ ts: now(), via }));
  if (statusMsg) await kvPut(db, "esp_status", JSON.stringify({ ts: now(), msg: statusMsg }));
}

async function fallback(env: Env, title: string, msg: string): Promise<void> {
  if (!env.NTFY_FALLBACK_URL) return;
  const headers: Record<string, string> = { Title: title, "Content-Type": "text/plain; charset=utf-8" };
  if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;
  try {
    await fetch(fixUrl(env.NTFY_FALLBACK_URL), { method: "POST", headers, body: msg });
  } catch (e) {
    console.log(`ntfy 대체 전송 실패: ${e}`);
  }
}

// 마지막 명령 전송 실패 이유 (텔레그램 답에 보여 준다)
export let lastCmdError = "";

// ESP 명령 토픽에 한 줄 올린다 (ESP가 15초~1분마다 읽음)
export async function publishCmd(env: Env, cmd: string): Promise<boolean> {
  const url = fixUrl(env.NTFY_CMD_URL);
  if (!url) {
    lastCmdError = "NTFY_CMD_URL 없음";
    return false;
  }
  const headers: Record<string, string> = { "Content-Type": "text/plain; charset=utf-8" };
  const tok = (env.NTFY_TOKEN || "").trim();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  try {
    const r = await fetch(url, { method: "POST", headers, body: cmd });
    if (!r.ok) {
      const t = (await r.text().catch(() => "")).slice(0, 160);
      lastCmdError = `ntfy HTTP ${r.status} ${t}`.trim();
      console.log(`ntfy 명령 전송 실패: ${lastCmdError}`);
    } else lastCmdError = "";
    return r.ok;
  } catch (e) {
    lastCmdError = `연결 실패: ${String(e).slice(0, 160)}`;
    console.log(`ntfy 명령 전송 실패: ${lastCmdError}`);
    return false;
  }
}

export { KIND_KO };
