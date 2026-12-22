// 텔레그램 webhook 처리. 본인 chat id만 받는다
import { type Env, safeEqual, text } from "./env";
import { broadcast, chatIds, reply, tg, type Sent } from "./telegram";
import { publishCmd, KIND_KO, lastCmdError } from "./ntfy";
import { addEvent, kvGet, kvPut, kvTake } from "./store";
import { buildEspStatus, buildReport, buildStatus } from "./report";
import { askClaude, caps, dailyCost, monthlyCost } from "./claude";
import { buildStDevices, describe, stCallsMonth, stRun, type StJob } from "./st";
import { laundryOut } from "./laundry";
import { buildBriefing, setHomeLocation } from "./briefing";

const HELP = [
  "DoorKey 집사 봇",
  "/status 누가 집에 있는지, ESP 마지막 부팅",
  "/report [일수] 귀가 기록 요약 (기본 7일)",
  "/esp status 봇이 아는 ESP 소식을 바로 + ESP에게도 확인 (15초~1분)",
  "/esp check 새 펌웨어 확인",
  "/esp update|reboot 확인 버튼을 누르면 실행",
  "/st SmartThings 기기 목록",
  "/brief 오늘 날씨·미세먼지·집 상태 (05~09시 드레스룸 조명이 처음 켜지면 자동)",
  "/home 동네 이름  브리핑 날씨용 집 위치 저장 (예: /home 서울 역삼동)",
  "/usage 오늘·이번 달 자연어(Claude) 사용 금액, 봇 SmartThings 호출 수",
  "명령 말고 그냥 말로 물어봐도 돼요 (예: 오늘 누가 들어왔어?, ESP 재부팅해 줘)",
  "매주 월요일 09:00에 지난주 귀가 리포트를 보냅니다.",
].join("\n");

// 확인 버튼이 필요한 ESP 명령
const CONFIRM: Record<string, string> = { update: "ESP에 새 펌웨어를 설치할까요?", reboot: "ESP를 재부팅할까요?" };
const CONFIRM_TTL = 60;

export async function handleTelegram(env: Env, req: Request, ctx: ExecutionContext): Promise<Response> {
  if (!safeEqual(req.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.TG_SECRET)) return text("not found", 404);
  let u: any;
  try {
    u = await req.json();
  } catch {
    return text("ok");
  }
  // 바로 200을 돌려주고 처리는 뒤에서 (Claude 답이 몇 초 걸려도 텔레그램이 같은 걸 다시 보내지 않게)
  ctx.waitUntil(
    (async () => {
      try {
        if (u.callback_query) await onCallback(env, u.callback_query);
        else if (u.message?.text) await onMessage(env, u.message);
      } catch (e) {
        console.log(`처리 오류: ${e}`);
      }
    })(),
  );
  return text("ok");
}

function allowed(env: Env, chatId: unknown): boolean {
  // 개인 채팅이면 chat id = 그 사람 user id. 그룹을 넣으면 그 그룹 안 누구나
  return chatIds(env).includes(String(chatId));
}

async function onMessage(env: Env, m: any): Promise<void> {
  const chatId = m.chat?.id;
  // 단톡방에서는 '@봇이름 …'으로 부르거나 봇 메시지에 답장하면 받는다 (개인정보 보호 모드 그대로). 멘션은 떼고 처리
  const t = String(m.text).replace(/(^|\s)@\w+bot\b/gi, " ").trim();
  if (!t) return;
  const [cmd0, ...args] = t.split(/\s+/);
  const cmd = cmd0.replace(/@\w+$/, "").toLowerCase();

  if (!allowed(env, chatId)) {
    // 가족을 추가할 때 그 사람 chat id를 알 수 있게 /whoami만 답한다 (자기 id만 알려 줌, 다른 정보 없음)
    if (cmd === "/whoami") await reply(env, chatId, `chat id: ${chatId}${m.chat?.type !== "private" ? " (단톡방)" : ""}\n허용하려면 Cloudflare 비밀값 TG_CHAT_ID에 쉼표로 추가하세요.`);
    return;
  }

  switch (cmd) {
    case "/start":
    case "/help":
      await reply(env, chatId, HELP);
      return;
    case "/whoami":
      await reply(env, chatId, `chat id: ${chatId} (허용됨)`);
      return;
    case "/status":
      await reply(env, chatId, await buildStatus(env.DB));
      return;
    case "/report": {
      const days = Math.min(Math.max(parseInt(args[0] || "7", 10) || 7, 1), 92);
      await reply(env, chatId, await buildReport(env.DB, days));
      return;
    }
    case "/esp": {
      const sub = (args[0] || "status").toLowerCase();
      if (sub === "status") {
        // 봇이 아는 것으로 바로 답하고, 최신 상태는 ESP에게도 물어본다
        const [seen, st] = await Promise.all([kvGet(env.DB, "esp_seen"), kvGet(env.DB, "esp_status")]);
        const ok = await publishCmd(env, "status");
        const head = await buildEspStatus(env.DB, seen ? JSON.parse(seen) : null, st ? JSON.parse(st) : null);
        await reply(env, chatId, `ESP 상태\n${head}\n${ok ? "ESP에도 물어봤어요 — 보통 15초(외출 중 1분) 안에 답이 옵니다." : `ESP 명령 전송 실패 — ${lastCmdError}`}`);
        return;
      }
      if (sub === "check") {
        const ok = await publishCmd(env, sub);
        await reply(env, chatId, ok ? "ESP에 업데이트 확인을 보냈어요 — 보통 15초(외출 중 1분) 안에 답이 옵니다." : `ESP 명령 전송 실패 — ${lastCmdError}`);
        return;
      }
      if (CONFIRM[sub]) {
        await askConfirm(env, chatId, m.from?.id, sub);
        return;
      }
      await reply(env, chatId, "모르는 ESP 명령. /esp status|check|update|reboot");
      return;
    }
    case "/brief":
      await reply(env, chatId, `오늘 브리핑\n${await buildBriefing(env)}`);
      return;
    case "/home":
      await reply(env, chatId, await setHomeLocation(env, args.join(" ")));
      return;
    case "/st":
      await reply(env, chatId, await buildStDevices(env));
      return;
    case "/usage": {
      const c = caps(env);
      await reply(env, chatId, `자연어(Claude) 사용\n- 오늘: $${(await dailyCost(env)).toFixed(4)} / 한도 $${c.day}\n- 이번 달: $${(await monthlyCost(env)).toFixed(4)} / 한도 $${c.month}\n\nSmartThings 호출 (봇)\n- 이번 달: ${await stCallsMonth(env)}회 (ESP 호출은 별도)`);
      return;
    }
    default: {
      if (cmd.startsWith("/")) {
        await reply(env, chatId, "모르는 명령이에요.\n" + HELP);
        return;
      }
      await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" });
      const ans = await askClaude(env, { chatId, askConfirm: (a) => askConfirm(env, chatId, m.from?.id, a), askStConfirm: (j) => askStConfirm(env, chatId, m.from?.id, j) }, t);
      await reply(env, chatId, ans);
    }
  }
}

async function askStConfirm(env: Env, chatId: string | number, fromId: unknown, job: StJob): Promise<void> {
  const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  await kvPut(env.DB, `confirm:${nonce}`, JSON.stringify({ st: job, by: fromId ?? null }), CONFIRM_TTL);
  await reply(env, chatId, `${job.name} ${describe(job)} 할까요? (${CONFIRM_TTL}초 안에 눌러 주세요)`, [
    [
      { text: "실행", callback_data: `ok ${nonce}` },
      { text: "취소", callback_data: `no ${nonce}` },
    ],
  ]);
}

async function askConfirm(env: Env, chatId: string | number, fromId: unknown, sub: string): Promise<void> {
  if (!CONFIRM[sub]) return;
  const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  await kvPut(env.DB, `confirm:${nonce}`, JSON.stringify({ esp: sub, by: fromId ?? null }), CONFIRM_TTL);
  await reply(env, chatId, `${CONFIRM[sub]} (${CONFIRM_TTL}초 안에 눌러 주세요)`, [
    [
      { text: "실행", callback_data: `ok ${nonce}` },
      { text: "취소", callback_data: `no ${nonce}` },
    ],
  ]);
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

  if (kind === "ld" && a) {
    const ok = await laundryOut(env, a);
    answer = ok ? "알겠어요, 다시 알리지 않을게요" : "이미 처리됨";
    note = ok ? `→ 꺼냄 (${who(q.from)})` : "";
  } else if (kind === "lb" && a && b) {
    // 귀가 평가 → ESP 명령 토픽에 'label <ep> <kind>' (ESP가 귀가 기록에 남김)
    // 여러 명이 받은 알림이면 먼저 누른 사람 것만 (나머지 사람 버튼은 지운다)
    const others = await kvTake(env.DB, `lbmsg:${a}`);
    const already = await kvGet(env.DB, `lbdone:${a}`);
    if (already) {
      answer = `이미 평가됨: ${already}`;
      note = `→ 평가: ${already}`;
    } else {
      const ok = await publishCmd(env, `label ${a} ${b}`);
      answer = ok ? "기록 요청함 (1분 안에 ESP 반영)" : `전송 실패: ${lastCmdError}`.slice(0, 190);
      if (ok) {
        const done = `${KIND_KO[b] ?? b} (${who(q.from)})`;
        note = `→ 평가: ${done}`;
        await kvPut(env.DB, `lbdone:${a}`, done, 7 * 86400);
        for (const m of (others ? (JSON.parse(others) as Sent[]) : []).filter((m) => String(m.chat_id) !== String(chatId))) {
          await tg(env, "editMessageText", { chat_id: m.chat_id, message_id: m.message_id, text: `${q.message?.text ?? ""}\n${note}`.slice(0, 4000) });
        }
      }
      await addEvent(env.DB, "label_tg", { ep: a, kind: b, ok }, who(q.from));
    }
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
      if (job.by != null && String(job.by) !== String(q.from?.id)) {
        // 그룹에서 요청한 사람이 아닌 사람이 누름: 다시 쓸 수 있게 되돌려 둔다
        await kvPut(env.DB, `confirm:${a}`, v, CONFIRM_TTL);
        await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "요청한 사람만 누를 수 있어요" });
        return;
      }
      if (job.st) {
        const r = await stRun(env, job.st as StJob);
        answer = r.slice(0, 190);
        note = `→ ${r}`;
        await addEvent(env.DB, "st_cmd", { name: job.st.name, cmd: job.st.cmd, ok: !r.includes("실패") }, who(q.from));
      }
      if (job.esp && CONFIRM[job.esp]) {
        const ok = await publishCmd(env, job.esp);
        answer = ok ? "보냄" : "전송 실패";
        note = ok ? `→ ESP에 '${job.esp}' 보냄 (1분 안에 실행)` : `→ 전송 실패: ${lastCmdError}`;
        await addEvent(env.DB, "esp_cmd", { cmd: job.esp, ok }, who(q.from));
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

const who = (f: any) => String(f?.first_name || f?.username || f?.id || "?").slice(0, 20);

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
      { command: "st", description: "SmartThings 기기 목록" },
      { command: "brief", description: "오늘 브리핑" },
      { command: "home", description: "집 위치(날씨 기준) 저장" },
      { command: "usage", description: "이번 달 자연어 사용 금액" },
      { command: "help", description: "도움말" },
    ],
  });
  const lines = [
    `webhook: ${hook.ok ? "등록됨" : "실패 " + (hook.description ?? "")}`,
    `명령 목록: ${cmds.ok ? "등록됨" : "실패"}`,
    `TG_CHAT_ID: ${chatIds(env).length ? `${chatIds(env).length}개` : "없음 — 봇에게 /whoami 를 보내 확인 후 넣으세요"}`,
    `NTFY_CMD_URL: ${env.NTFY_CMD_URL ? "있음" : "없음 (ESP 명령·평가 버튼 안 됨)"}`,
    `APPS_SCRIPT_URL: ${env.APPS_SCRIPT_URL ? "있음 (Drive 유지)" : "없음 (기록은 Worker에만)"}`,
    `ANTHROPIC_API_KEY: ${env.ANTHROPIC_API_KEY ? "있음 (자연어 켜짐)" : "없음 (자연어 꺼짐)"}`,
    `ST_CLIENT_ID/SECRET: ${env.ST_CLIENT_ID && env.ST_CLIENT_SECRET ? `있음 → 로그인: ${url.origin}/st/login?k=(TG_SECRET)` : "없음 (SmartThings 꺼짐)"}`,
    missing.length ? `빠진 비밀값: ${missing.join(", ")}` : "필수 비밀값 모두 있음",
  ];
  if (hook.ok) await broadcast(env, "DoorKey 집사 봇 연결됨. /help");
  return text(lines.join("\n"));
}
