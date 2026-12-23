// ESP 알림 받기: ESP는 알림 URL이 ntfy 토픽이라고 생각하고 보낸다 (펌웨어 Net.cpp sendNotify / sendNotifyLabel)
//   일반 알림: POST /ntfy/<NTFY_PATH>  본문 = 글, 헤더 Title / Click / Authorization
//   귀가 평가: POST /ntfy  JSON {topic: NTFY_PATH, title, message, tags, actions:[{label, body:"label <ep> <kind>"}]}
import { type Env, bearer, fixUrl, now, safeEqual, text } from "./env";
import { broadcast, type Button } from "./telegram";
import { addEvent, kvGet, kvPut } from "./store";
import { isQuiet } from "./priority";
import { doorForArrival, withDoor } from "./door";

// ESP는 6초 안에 답이 없으면 실패로 본다 → 센서 조회는 이만큼만 기다리고 늦으면 센서 없이 보낸다
const DOOR_WAIT_MS = 2500;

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
  let msg = String(j.message ?? "").slice(0, 2000);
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
  // opened = '일찍' 버튼이 있으면 열린 귀가. 현관문 센서로 실제 열린 시각을 붙인다
  const opened = row.some((b) => b.callback_data?.endsWith(" early"));
  if (ep && opened) {
    const p = doorForArrival(env, ep, msg).catch((e) => (console.log(`문 센서 오류: ${e}`), null));
    ctx.waitUntil(p); // 늦어도 기록은 남긴다
    const a = await Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), DOOR_WAIT_MS))]);
    if (a) msg = withDoor(msg, a);
  }
  // 귀가 평가는 기록용이라 무음
  const sent = await broadcast(env, `${title}\n${msg}`, row.length ? [row] : undefined, true);
  const ok = sent.length > 0;
  // 여러 사람이 받았으면 한 사람이 누를 때 모두의 버튼을 지우려고 보낸 메시지를 기억한다
  if (ep && sent.length) ctx.waitUntil(kvPut(env.DB, `lbmsg:${ep}`, JSON.stringify(sent), 7 * 86400).catch(() => {}));
  if (!ok) await fallback(env, title, msg);
  // 귀가 알림은 실시간 귀가 신호로도 쓴다 (세탁 알림 연동용)
  if (ep) {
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

// ESP가 명령을 Worker에서 직접 읽고 있다고 볼 시간 (ESP 확인 주기 15초~1분보다 넉넉히)
const CMD_LOCAL_FRESH_SEC = 600;

// ESP 명령 한 줄을 보낸다. 명령은 항상 D1 대기열에 넣고(ESP가 GET /cmd/<NTFY_PATH>/json 으로 읽음),
// ESP가 최근에 Worker에서 읽지 않았으면(아직 명령 주소가 ntfy) ntfy 명령 토픽에도 올린다.
// ntfy.sh 무료 한도(하루 메시지 수, Cloudflare 공용 IP 기준)에 걸리지 않으려고 Worker 대기열을 우선한다
export async function publishCmd(env: Env, cmd: string): Promise<boolean> {
  let queued = false;
  try {
    await env.DB.prepare("INSERT INTO cmds (ts, msg) VALUES (?, ?)").bind(now(), cmd).run();
    queued = true;
  } catch (e) {
    console.log(`명령 대기열 저장 실패: ${e}`);
  }
  const seen = Number((await kvGet(env.DB, "cmd_poll").catch(() => null)) || 0);
  if (queued && now() - seen < CMD_LOCAL_FRESH_SEC) {
    lastCmdError = "";
    return true;
  }
  return publishNtfyCmd(env, cmd);
}

async function publishNtfyCmd(env: Env, cmd: string): Promise<boolean> {
  const url = fixUrl(env.NTFY_CMD_URL);
  if (!url) {
    lastCmdError = "ESP가 Worker에서 명령을 읽지 않고 있고 NTFY_CMD_URL도 없음";
    return false;
  }
  const headers: Record<string, string> = { "Content-Type": "text/plain; charset=utf-8" };
  const tok = (env.NTFY_TOKEN || "").trim();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  let status = 0;
  try {
    const r = await fetch(url, { method: "POST", headers, body: cmd });
    status = r.status;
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
  } finally {
    // ntfy로 몇 번 보냈는지·한도에 걸렸는지 나중에 셀 수 있게 기록
    await addEvent(env.DB, "ntfy_pub", { cmd: cmd.split(" ")[0], status }).catch(() => {});
  }
}

// ESP 명령 읽기: ntfy poll API 흉내 (GET /cmd/<NTFY_PATH>/json?poll=1&since=<id|10m>)
// 응답은 JSON Lines {"id","time","event":"message","message"}. id는 "c<번호>"
export async function handleCmdPoll(env: Env, req: Request, topic: string, url: URL): Promise<Response> {
  if (!authorized(env, req, topic)) return text("not found", 404);
  const since = url.searchParams.get("since") || "";
  let rows: { id: number; ts: number; msg: string }[];
  const idm = /^c(\d+)$/.exec(since);
  if (idm) {
    rows = (await env.DB.prepare("SELECT id, ts, msg FROM cmds WHERE id > ? ORDER BY id LIMIT 20").bind(Number(idm[1])).all<any>())
      .results;
  } else {
    // 처음이거나 예전 ntfy 메시지 ID: 지정한 기간(기본 10분)치
    const dm = /^(\d+)([smh])$/.exec(since);
    const sec = dm ? Number(dm[1]) * { s: 1, m: 60, h: 3600 }[dm[2] as "s" | "m" | "h"] : 600;
    rows = (
      await env.DB.prepare("SELECT id, ts, msg FROM cmds WHERE ts >= ? ORDER BY id LIMIT 20")
        .bind(now() - Math.min(sec, 86400))
        .all<any>()
    ).results;
  }
  // ESP가 여기서 읽는 중이라는 표시 (쓰기는 1분에 한 번 이하)
  const t = now();
  const seen = Number((await kvGet(env.DB, "cmd_poll").catch(() => null)) || 0);
  if (t - seen >= 60) await kvPut(env.DB, "cmd_poll", String(t)).catch(() => {});
  const body = rows
    .map((r) => JSON.stringify({ id: `c${r.id}`, time: r.ts, event: "message", topic: "cmd", message: r.msg }))
    .join("\n");
  return new Response(body ? body + "\n" : "", { headers: { "Content-Type": "application/x-ndjson" } });
}

export { KIND_KO };
