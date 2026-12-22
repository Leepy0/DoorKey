// SmartThings 호출 한도 경보: 계정 월 10만 회를 ESP와 봇이 같이 씀
//   ESP 호출 = 귀가 기록의 stcalls(전날 호출 수, 하루 1번 올라옴)를 이번 달만 더한 값 → 하루 늦음
//   이번 달 합계가 70%·90%를 넘으면 한 번씩 알림 (매시 확인)
import { type Env, now } from "./env";
import { addEvent, eventsSince, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { stCallsMonth } from "./st";

export const ST_MONTH_LIMIT = 100_000;
const kstMonth = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);

export async function stUsage(env: Env): Promise<{ bot: number; esp: number; espDays: number; total: number; pct: number; forecast: number }> {
  const m = kstMonth();
  const start = Date.parse(`${m}-01T00:00:00+09:00`) / 1000;
  const bot = await stCallsMonth(env);
  // stcalls는 '전날' 수: 이번 달 2일부터 올라온 것이 이번 달 몫
  const evs = await eventsSince(env.DB, start + 86400, ["stcalls"]);
  const calls = evs.map((e) => Number(e.data.calls)).filter((n) => n > 0);
  const esp = calls.reduce((a, b) => a + b, 0);
  const total = bot + esp;
  const day = Math.max((now() - start) / 86400, 0.5);
  const dim = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
  // 예상: 봇은 경과일 기준, ESP는 올라온 날 수 기준 하루 평균
  const espAvg = calls.length ? esp / calls.length : 0;
  const forecast = Math.round((bot / day) * dim + espAvg * dim);
  return { bot, esp, espDays: calls.length, total, pct: (total / ST_MONTH_LIMIT) * 100, forecast };
}

export function fmtStUsage(u: Awaited<ReturnType<typeof stUsage>>): string {
  const f = (n: number) => n.toLocaleString("en-US");
  return `SmartThings 호출 이번 달 ${f(u.total)}회 / ${f(ST_MONTH_LIMIT)} (${u.pct.toFixed(1)}%)\n- 봇 ${f(u.bot)} · ESP ${f(u.esp)}${u.espDays ? ` (${u.espDays}일치, 하루 늦게 반영)` : " (ESP 기록 아직 없음)"}\n- 이대로면 월말 약 ${f(u.forecast)}회`;
}

export async function budgetTick(env: Env): Promise<void> {
  const hour = Math.floor(now() / 3600);
  if ((await kvGet(env.DB, "budget_hr")) === String(hour)) return;
  await kvPut(env.DB, "budget_hr", String(hour), 7200);
  const u = await stUsage(env);
  const m = kstMonth();
  for (const lv of [90, 70]) {
    if (u.pct < lv) continue;
    const k = `budget_warn:${m}:${lv}`;
    if (await kvGet(env.DB, k)) break;
    await kvPut(env.DB, k, "1", 40 * 86400);
    await broadcast(env, `⚠ SmartThings 호출이 이번 달 한도의 ${lv}%를 넘었어요\n${fmtStUsage(u)}\n한도를 넘으면 귀가 문 열기가 막힐 수 있어요.`);
    await addEvent(env.DB, "budget_warn", { lv, total: u.total });
    break;
  }
  // 예상치가 한도를 넘으면 (아직 70% 전이라도) 월 1번 미리 알림
  if (u.pct < 70 && u.forecast > ST_MONTH_LIMIT && u.espDays >= 3) {
    const k = `budget_fc:${m}`;
    if (!(await kvGet(env.DB, k))) {
      await kvPut(env.DB, k, "1", 40 * 86400);
      await broadcast(env, `⚠ 이대로면 이번 달 SmartThings 호출이 한도를 넘을 것 같아요\n${fmtStUsage(u)}`, undefined, true);
    }
  }
}
