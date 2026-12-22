// 예약·타이머: "30분 뒤 에어컨 꺼줘", "매일 23시 거실 불 꺼줘"
//   만들 때 기기·명령을 미리 검사한다 (도어락은 막힘, 히터·매트·오븐 켜기는 안전상 예약 불가)
//   매분 cron이 시각이 된 것을 실행하고 만든 채팅에 결과를 알린다
import { type Env, kst, now } from "./env";
import { addEvent } from "./store";
import { reply, broadcast } from "./telegram";
import { describe, stPrepare, stRun } from "./st";

export type SchedJob = { names: string[]; capability: string; command: string; arguments: any[] };
const RPT_KO: Record<string, string> = { once: "한 번", daily: "매일", weekdays: "평일", weekends: "주말" };
const MAX_SCHED = 30;

// KST 기준 다음 실행 시각
function nextAt(hm: string, rpt: string, after: number): number {
  const [h, m] = hm.split(":").map(Number);
  const base = new Date((after + 9 * 3600) * 1000); // KST를 UTC처럼
  for (let d = 0; d < 9; d++) {
    const t = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + d, h, m) / 1000 - 9 * 3600;
    if (t <= after) continue;
    const wd = new Date((t + 9 * 3600) * 1000).getUTCDay(); // 0=일
    if (rpt === "weekdays" && (wd === 0 || wd === 6)) continue;
    if (rpt === "weekends" && wd !== 0 && wd !== 6) continue;
    return t;
  }
  return after + 86400;
}

export async function addSchedule(
  env: Env,
  chat: string | number,
  job: SchedJob,
  when: { in_minutes?: number; at?: string; date?: string; repeat?: string },
): Promise<string> {
  const rpt = RPT_KO[when.repeat ?? "once"] ? (when.repeat ?? "once") : "once";
  const names = job.names.map((n) => String(n).slice(0, 60)).filter(Boolean).slice(0, 10);
  if (!names.length) return "기기 이름이 필요해요";
  const cnt = await env.DB.prepare("SELECT COUNT(*) n FROM sched").first<{ n: number }>();
  if ((cnt?.n ?? 0) >= MAX_SCHED) return `예약이 너무 많아요 (최대 ${MAX_SCHED}개). 안 쓰는 예약을 지워 주세요.`;
  // 미리 검사 (이름 틀림·막힌 기기·안전 확인 필요한 명령)
  const labels: string[] = [];
  for (const n of names) {
    const p = await stPrepare(env, n, job.capability, job.command, job.arguments ?? []);
    if (p.kind === "err") return `예약 안 됨 — ${p.msg}`;
    if (p.kind === "confirm") return `예약 안 됨 — ${p.job.name} ${describe(p.job)}는 안전 확인이 필요한 명령이라 예약할 수 없어요 (끄기는 예약 가능)`;
    labels.push(`${p.job.name} ${describe(p.job)}`);
  }
  let next: number;
  let hm: string | null = null;
  const t = now();
  if (when.in_minutes != null && rpt === "once") {
    const mins = Math.round(Number(when.in_minutes));
    if (!(mins >= 1 && mins <= 7 * 24 * 60)) return "몇 분 뒤인지는 1분~7일 사이로 알려 주세요";
    next = t + mins * 60;
  } else {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(when.at ?? "").trim());
    if (!m || +m[1] > 23 || +m[2] > 59) return "시각은 HH:MM (KST)으로 알려 주세요";
    hm = `${m[1].padStart(2, "0")}:${m[2]}`;
    if (rpt === "once" && when.date) {
      const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(when.date));
      if (!d) return "날짜는 YYYY-MM-DD로";
      next = Date.UTC(+d[1], +d[2] - 1, +d[3], +m[1], +m[2]) / 1000 - 9 * 3600;
      if (next <= t) return "이미 지난 시각이에요";
      if (next > t + 60 * 86400) return "60일 안의 시각만 예약할 수 있어요";
    } else next = nextAt(hm, rpt, t);
  }
  const label = labels.join(", ");
  const r = await env.DB.prepare("INSERT INTO sched (next_ts, rpt, hm, job, label, chat, created) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(next, rpt, rpt === "once" ? null : hm, JSON.stringify({ ...job, names }), label, String(chat), t)
    .run();
  await addEvent(env.DB, "sched_add", { id: r.meta.last_row_id, rpt, label });
  return `예약 #${r.meta.last_row_id}: ${rpt === "once" ? kst(next) : `${RPT_KO[rpt]} ${hm}`} ${label}${rpt === "once" ? "" : ` (다음 ${kst(next)})`}`;
}

export async function listSchedules(env: Env): Promise<string> {
  const rs = await env.DB.prepare("SELECT id, next_ts, rpt, hm, label FROM sched ORDER BY next_ts").all<any>();
  const items = rs.results ?? [];
  if (!items.length) return "예약 없음. 말로 \"30분 뒤 에어컨 꺼줘\", \"매일 23시에 거실 불 꺼줘\"처럼 시키면 돼요.";
  return [
    `예약 ${items.length}개`,
    ...items.map((x) => `#${x.id} ${x.rpt === "once" ? kst(x.next_ts) : `${RPT_KO[x.rpt]} ${x.hm}`} · ${x.label}`),
    "지우기: /sched del 번호",
  ].join("\n");
}

export async function cancelSchedule(env: Env, id: number): Promise<string> {
  const r = await env.DB.prepare("DELETE FROM sched WHERE id = ? RETURNING label").bind(id).first<{ label: string }>();
  return r ? `예약 #${id} 지움 (${r.label})` : `예약 #${id} 없음`;
}

// 매분: 시각이 된 예약 실행. 10분 넘게 밀린 1회 예약은 실행하지 않고 알림만 (Worker 멈춤 등)
export async function schedTick(env: Env): Promise<void> {
  const t = now();
  const rs = await env.DB.prepare("SELECT * FROM sched WHERE next_ts <= ? ORDER BY next_ts LIMIT 5").bind(t).all<any>();
  for (const s of rs.results ?? []) {
    // 먼저 다음 시각으로 옮기거나 지운다 (두 번 실행 방지)
    if (s.rpt === "once") await env.DB.prepare("DELETE FROM sched WHERE id = ?").bind(s.id).run();
    else await env.DB.prepare("UPDATE sched SET next_ts = ? WHERE id = ?").bind(nextAt(s.hm, s.rpt, t), s.id).run();
    const late = t - s.next_ts > 600;
    const job: SchedJob = JSON.parse(s.job);
    const outs: string[] = [];
    if (late) outs.push(`예정 ${kst(s.next_ts)}보다 너무 늦어 건너뜀`);
    else
      for (const n of job.names) {
        const p = await stPrepare(env, n, job.capability, job.command, job.arguments ?? []);
        if (p.kind !== "run") {
          outs.push(p.kind === "err" ? p.msg : `${p.job.name}: 안전 확인이 필요해 실행 안 함`);
          continue;
        }
        const r = await stRun(env, p.job);
        outs.push(r);
        await addEvent(env.DB, "st_cmd", { name: p.job.name, cmd: p.job.cmd, args: p.job.args, ok: !r.includes("실패"), via: "sched", sid: s.id });
      }
    const msg = `⏰ 예약 #${s.id} 실행${s.rpt === "once" ? "" : ` (${RPT_KO[s.rpt]} ${s.hm})`}\n${outs.join("\n")}`;
    if (s.chat) await reply(env, s.chat, msg, undefined, true);
    else await broadcast(env, msg, undefined, true);
  }
}
