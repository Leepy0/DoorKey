import type { Env } from "./env";

export type Button = { text: string; callback_data?: string; url?: string };

export async function tg(env: Env, method: string, body: object): Promise<any> {
  const base = env.TG_API || "https://api.telegram.org";
  const r = await fetch(`${base}/bot${env.TG_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let j: any = {};
  try {
    j = await r.json();
  } catch {
    /* 본문 없음 */
  }
  if (!r.ok || !j.ok) console.log(`telegram ${method} 실패 HTTP ${r.status}: ${j.description ?? ""}`);
  return j;
}

// 허용 chat id 목록 (TG_CHAT_ID에 쉼표로 여러 개: 본인, 배우자, 또는 그룹)
export function chatIds(env: Env): string[] {
  return (env.TG_CHAT_ID || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^-?\d+$/.test(s));
}

export type Sent = { chat_id: string | number; message_id: number };

// 한 사람(채팅)에게. 서식 없이 일반 글 (특수문자 이스케이프 걱정 없음)
// silent = 소리·진동 없이 (텔레그램 disable_notification). 급하지 않은 알림용
export async function reply(
  env: Env,
  chatId: string | number,
  msg: string,
  buttons?: Button[][],
  silent = false,
): Promise<Sent | null> {
  if (!env.TG_TOKEN) return null;
  const body: any = { chat_id: chatId, text: msg.slice(0, 4000), disable_web_page_preview: true };
  if (silent) body.disable_notification = true;
  if (buttons?.length) body.reply_markup = { inline_keyboard: buttons };
  const j = await tg(env, "sendMessage", body);
  return j.ok ? { chat_id: chatId, message_id: j.result?.message_id } : null;
}

// 허용된 모든 채팅에게 (알림·리포트). 보낸 메시지 목록을 돌려준다 (하나도 못 보내면 빈 배열)
export async function broadcast(env: Env, msg: string, buttons?: Button[][], silent = false): Promise<Sent[]> {
  const res = await Promise.all(chatIds(env).map((c) => reply(env, c, msg, buttons, silent)));
  return res.filter((r): r is Sent => !!r);
}
