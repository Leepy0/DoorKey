// 텔레그램 webhook 처리. 본인 chat id만 받는다
import { type Env, safeEqual, text } from "./env";
import { send, tg } from "./telegram";
import { publishCmd, KIND_KO } from "./ntfy";
import { addEvent, kvPut, kvTake } from "./store";
import { buildReport, buildStatus } from "./report";

const HELP = [
  "DoorKey 집사 봇",
  "/status 누가 집에 있는지, ESP 마지막 부팅",
  "/report [일수] 귀가 기록 요약 (기본 7일)",
  "/esp status|check ESP에 상태·업데이트 확인 요청 (답은 2분 안에)",
  "/esp update|reboot 확인 버튼을 누르면 실행",
  "매주 월요일 09:00에 지난주 귀가 리포트를 보냅니다.",
].join("\n");

// 확인 버튼이 필요한 ESP 명령
const CONFIRM: Record<string, string> = { update: "ESP에 새 펌웨어를 설치할까요?", reboot: "ESP를 재부팅할까요?" };
const CONFIRM_TTL = 60;

export async function handleTelegram(env: Env, req: Request): Promise<Response> {
  if (!safeEqual(req.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.TG_SECRET)) return text("not found", 404);
  let u: any;
  try {
    u = await req.json();
  } catch {
    return text("ok");
  }
  try {
    if (u.callback_query) await onCallback(env, u.callback_query);
    else if (u.message?.text) await onMessage(env, u.message);
  } catch (e) {
    console.log(`처리 오류: ${e}`);
  }
  // 텔레그램은 200이 아니면 같은 업데이트를 계속 다시 보낸다
  return text("ok");
}

function allowed(env: Env, chatId: unknown): boolean {
  // 개인 채팅이면 chat id = 본인 user id
  return !!env.TG_CHAT_ID && String(chatId) === env.TG_CHAT_ID;
}

async function onMessage(env: Env, m: any): Promise<void> {
  const chatId = m.chat?.id;
  const t = String(m.text).trim();
  const [cmd0, ...args] = t.split(/\s+/);
  const cmd = cmd0.replace(/@\w+$/, "").toLowerCase();

  if (!allowed(env, chatId)) {
    // 처음 설정할 때 본인 chat id를 알 수 있게. 허용 id가 이미 있으면 남에게는 아무 말도 안 함
    if (!env.TG_CHAT_ID && cmd === "/whoami") await send(env, `chat id: ${chatId}\nCloudflare 비밀값 TG_CHAT_ID에 넣으세요.`, undefined, chatId);
    return;
  }

  switch (cmd) {
    case "/start":
    case "/help":
      await send(env, HELP);
      return;
    case "/whoami":
      await send(env, `chat id: ${chatId} (허용됨)`);
      return;
    case "/status":
      await send(env, await buildStatus(env.DB));
      return;
    case "/report": {
      const days = Math.min(Math.max(parseInt(args[0] || "7", 10) || 7, 1), 92);
      await send(env, await buildReport(env.DB, days));
      return;
    }
    case "/esp": {
      const sub = (args[0] || "status").toLowerCase();
      if (sub === "status" || sub === "check") {
        const ok = await publishCmd(env, sub);
        await send(env, ok ? `ESP에 '${sub}' 보냄 — 2분 안에 답이 옵니다.` : "명령 토픽(NTFY_CMD_URL)이 없거나 전송 실패");
        return;
      }
      if (CONFIRM[sub]) {
        const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
        await kvPut(env.DB, `confirm:${nonce}`, JSON.stringify({ esp: sub }), CONFIRM_TTL);
        await send(env, `${CONFIRM[sub]} (${CONFIRM_TTL}초 안에 눌러 주세요)`, [
          [
            { text: "실행", callback_data: `ok ${nonce}` },
            { text: "취소", callback_data: `no ${nonce}` },
          ],
        ]);
        return;
      }
      await send(env, "모르는 ESP 명령. /esp status|check|update|reboot");
      return;
    }
    default:
      // 자연어(Claude)는 다음 단계에서 붙인다
      await send(env, "아직 정해진 명령만 알아들어요.\n" + HELP);
  }
}

async function onCallback(env: Env, q: any): Promise<void> {
  const chatId = q.message?.chat?.id;
  const msgId = q.message?.message_id;
  if (!allowed(env, chatId)) {
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
    return;
  }
  const [kind, a, b] = String(q.data || "").split(" ");
  let answer = "";
  let note = "";

  if (kind === "lb" && a && b) {
    // 귀가 평가 → ESP 명령 토픽에 'label <ep> <kind>' (ESP가 귀가 기록에 남김)
    const ok = await publishCmd(env, `label ${a} ${b}`);
    answer = ok ? "기록 요청함 (2분 안에 ESP 반영)" : "명령 토픽 전송 실패";
    if (ok) note = `→ 평가: ${KIND_KO[b] ?? b}`;
    await addEvent(env.DB, "label_tg", { ep: a, kind: b, ok });
  } else if ((kind === "ok" || kind === "no") && a) {
    const v = await kvTake(env.DB, `confirm:${a}`);
    if (!v) {
      answer = "만료됐거나 이미 처리됨";
      note = "→ 만료";
    } else if (kind === "no") {
      answer = "취소함";
      note = "→ 취소";
    } else {
      const job = JSON.parse(v);
      if (job.esp && CONFIRM[job.esp]) {
        const ok = await publishCmd(env, job.esp);
        answer = ok ? "보냄" : "전송 실패";
        note = ok ? `→ ESP에 '${job.esp}' 보냄 (2분 안에 실행)` : "→ 전송 실패";
        await addEvent(env.DB, "esp_cmd", { cmd: job.esp, ok });
      }
    }
  }
  await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: answer || undefined });
  // 버튼을 지우고 결과를 글 끝에 붙인다 (두 번 누르기 방지)
  if (msgId && note) {
    await tg(env, "editMessageText", {
      chat_id: chatId,
      message_id: msgId,
      text: `${q.message?.text ?? ""}\n${note}`.slice(0, 4000),
    });
  }
}

// 최초 1회: 텔레그램에 webhook 주소와 명령 목록 등록. GET /setup?k=<TG_SECRET>
export async function handleSetup(env: Env, url: URL): Promise<Response> {
  if (!safeEqual(url.searchParams.get("k"), env.TG_SECRET)) return text("not found", 404);
  const missing = ["TG_TOKEN", "TG_SECRET", "NTFY_PATH"].filter((k) => !(env as any)[k]);
  const hook = await tg(env, "setWebhook", {
    url: `${url.origin}/tg`,
    secret_token: env.TG_SECRET,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  });
  const cmds = await tg(env, "setMyCommands", {
    commands: [
      { command: "status", description: "누가 집에 있는지" },
      { command: "report", description: "귀가 기록 요약" },
      { command: "esp", description: "ESP 명령 (status/check/update/reboot)" },
      { command: "help", description: "도움말" },
    ],
  });
  const lines = [
    `webhook: ${hook.ok ? "등록됨" : "실패 " + (hook.description ?? "")}`,
    `명령 목록: ${cmds.ok ? "등록됨" : "실패"}`,
    `TG_CHAT_ID: ${env.TG_CHAT_ID ? "있음" : "없음 — 봇에게 /whoami 를 보내 확인 후 넣으세요"}`,
    `NTFY_CMD_URL: ${env.NTFY_CMD_URL ? "있음" : "없음 (ESP 명령·평가 버튼 안 됨)"}`,
    `APPS_SCRIPT_URL: ${env.APPS_SCRIPT_URL ? "있음 (Drive 유지)" : "없음 (기록은 Worker에만)"}`,
    missing.length ? `빠진 비밀값: ${missing.join(", ")}` : "필수 비밀값 모두 있음",
  ];
  if (hook.ok && env.TG_CHAT_ID) await send(env, "DoorKey 집사 봇 연결됨. /help");
  return text(lines.join("\n"));
}
