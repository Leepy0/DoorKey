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

// 본인 chat으로 보낸다. 서식 없이 일반 글 (특수문자 이스케이프 걱정 없음)
export async function send(env: Env, msg: string, buttons?: Button[][], chatId?: string | number): Promise<boolean> {
  const chat = chatId ?? env.TG_CHAT_ID;
  if (!chat || !env.TG_TOKEN) return false;
  const body: any = { chat_id: chat, text: msg.slice(0, 4000), disable_web_page_preview: true };
  if (buttons?.length) body.reply_markup = { inline_keyboard: buttons };
  const j = await tg(env, "sendMessage", body);
  return !!j.ok;
}
