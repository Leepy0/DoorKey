// 봇이 본 현관문 기록을 ESP 귀가 기록과 같은 Drive 파일(doorkey-YYYY-MM-DD.jsonl)에 함께 남긴다 (12-01-01 사용자 요청)
//   줄마다 "src":"bot". 현관문 센서 열림·닫힘, 도어락 스위치 켜짐(활동 기록 ms 시각), 귀가→문 열림(door), 현관문 알림(door_warn)
//
// 같은 파일에 ESP도 이어 붙이므로 바이트 위치가 어긋나지 않게 한다:
//   Apps Script 파일 크기 = ESP가 보낸 바이트 + 봇이 넣은 바이트(kv drv_extra:<날짜>)
//   ESP 조각을 넘길 때 off에 봇 바이트를 더하고, 답의 크기에서 뺀다 (trace.ts)
//   봇이 쓰는 동안 ESP 업로드가 겹치지 않게 D1 잠금(drv_mutex) 하나를 같이 쓴다. 겹치면 ESP는 503을 받고 나중에 다시 올린다
import { type Env, fixUrl, now } from "./env";
import { eventsAfterId, kvGet, kvPut, tryLock, unlock } from "./store";
import { deviceList } from "./st";
import { findDoorSensor, history, isAppliance } from "./door";

export const MUTEX = "drv_mutex";
const MUTEX_TTL = 90;
const EXTRA_TTL = 60 * 86400;
const BACKFILL_SEC = 7 * 86400;
const Q_MAX = 400;
const EVS = ["door", "door_warn"];

type Q = { d: string; line: string };

const dayOf = (sec: number) => new Date((sec + 9 * 3600) * 1000).toISOString().slice(0, 10).replace(/-/g, "");
const enc = new TextEncoder();

export const extraKey = (d: string) => `drv_extra:${d}`;
export async function getExtra(env: Env, d: string): Promise<number> {
  return Number((await kvGet(env.DB, extraKey(d))) || 0);
}

// 1분 cron: 새 기록 모으기 → Drive에 쓰기
export async function driveTick(env: Env): Promise<void> {
  if (!env.APPS_SCRIPT_URL) return;
  const q: Q[] = JSON.parse((await kvGet(env.DB, "drv_q")) || "[]");
  const before = q.length;
  await collectEvents(env, q);
  await collectHistory(env, q).catch((e) => console.log(`Drive 기록(활동 기록) 오류: ${e}`));
  if (q.length !== before) await kvPut(env.DB, "drv_q", JSON.stringify(q.slice(-Q_MAX)), 14 * 86400);
  if (q.length) await flush(env, q.slice(-Q_MAX));
}

// D1의 귀가→문 열림, 현관문 알림
async function collectEvents(env: Env, q: Q[]): Promise<void> {
  const cur = Number((await kvGet(env.DB, "drv_ev_id")) ?? -1);
  const from = cur < 0 ? 0 : cur;
  const rows = await eventsAfterId(env.DB, from, EVS, 50);
  let last = from;
  for (const r of rows) {
    last = r.id;
    if (cur < 0 && r.ts < now() - BACKFILL_SEC) continue;
    q.push({ d: dayOf(r.ts), line: JSON.stringify({ ts: r.ts, ev: `bot_${r.ev}`, src: "bot", ...r.data }) });
  }
  if (rows.length || cur < 0) await kvPut(env.DB, "drv_ev_id", String(last));
}

// SmartThings 활동 기록: 현관문 센서 열림·닫힘, 도어락 스위치 켜짐 (ms 시각)
//   문 센서 값이 바뀌었거나 귀가 감지가 새로 왔을 때만 읽는다 (기록이 늦게 올라오니 2분 뒤, 호출 아끼기)
async function collectHistory(env: Env, q: Q[]): Promise<void> {
  if (!env.ST_CLIENT_ID) return;
  const t = now();
  const doorT = Number(JSON.parse((await kvGet(env.DB, "door_st")) || "{}").t || 0);
  const arr = await kvGet(env.DB, "drv_arrive_seen");
  const lastArr = (await eventsAfterId(env.DB, Number(arr || 0), ["arrive_rt"], 1)).pop();
  const seen = JSON.parse((await kvGet(env.DB, "drv_door_seen")) || "0");
  const due = Number((await kvGet(env.DB, "drv_hist_due")) || 0);
  if (doorT !== seen || lastArr) {
    if (lastArr) await kvPut(env.DB, "drv_arrive_seen", String(lastArr.id));
    await kvPut(env.DB, "drv_door_seen", JSON.stringify(doorT));
    if (!due) {
      await kvPut(env.DB, "drv_hist_due", String(t + 120));
      return;
    }
  }
  if (!due || t < due) return;
  await kvPut(env.DB, "drv_hist_due", "0");

  const since = Number((await kvGet(env.DB, "drv_hist_ms")) || (t - BACKFILL_SEC) * 1000);
  const devs = [];
  const door = await findDoorSensor(env);
  if (typeof door !== "string") devs.push(door);
  const items = (await deviceList(env)).items ?? [];
  devs.push(...items.filter((d) => /도어락|현관/.test(d.name) && d.caps.includes("switch") && !isAppliance(d)));
  let max = since;
  const out: { ms: number; dev: string; attr: string; v: string }[] = [];
  for (const d of devs) {
    const h = await history(env, d);
    if (typeof h === "string") continue;
    for (const x of h) {
      if (x.epoch <= since) continue;
      if (!(x.attr === "contact" || (x.attr === "switch" && x.value === "on"))) continue;
      out.push({ ms: x.epoch, dev: x.dev, attr: x.attr, v: x.value });
      max = Math.max(max, x.epoch);
    }
  }
  out.sort((a, b) => a.ms - b.ms);
  for (const x of out)
    q.push({ d: dayOf(Math.floor(x.ms / 1000)), line: JSON.stringify({ ts: Math.floor(x.ms / 1000), ms: x.ms, ev: x.attr === "contact" ? "bot_contact" : "bot_switch", src: "bot", dev: x.dev, v: x.v }) });
  await kvPut(env.DB, "drv_hist_ms", String(max));
}

// Apps Script에 한 줄씩이 아니라 날짜별로 모아 이어 붙인다
async function flush(env: Env, q: Q[]): Promise<void> {
  if (!(await tryLock(env.DB, MUTEX, MUTEX_TTL))) return; // ESP가 올리는 중 → 다음 분에
  try {
    const days = [...new Set(q.map((x) => x.d))];
    const done = new Set<string>();
    for (const d of days.slice(0, 5)) {
      const body = q.filter((x) => x.d === d).map((x) => x.line + "\n").join("");
      const len = enc.encode(body).length;
      let size = await post(env, d, 0, "");
      if (size == null) break;
      let r = await post(env, d, size, body);
      if (r != null && r < size + len) r = await post(env, d, r, body); // 그 사이 크기가 바뀜 → 한 번 더
      if (r == null || r < size + len) break;
      await kvPut(env.DB, extraKey(d), String((await getExtra(env, d)) + len), EXTRA_TTL);
      done.add(d);
    }
    if (done.size) {
      const rest: Q[] = JSON.parse((await kvGet(env.DB, "drv_q")) || "[]").filter((x: Q) => !done.has(x.d));
      await kvPut(env.DB, "drv_q", JSON.stringify(rest), 14 * 86400);
      await kvPut(env.DB, "drv_last", JSON.stringify({ ts: now(), days: [...done] }), 7 * 86400);
    }
  } finally {
    await unlock(env.DB, MUTEX);
  }
}

// 한 번 올리고 Apps Script가 가진 크기를 돌려준다 (ok·need 모두). 실패면 null
async function post(env: Env, d: string, off: number, body: string): Promise<number | null> {
  const u = new URL(fixUrl(env.APPS_SCRIPT_URL!));
  u.searchParams.set("d", d);
  u.searchParams.set("off", String(off));
  const k = await kvGet(env.DB, "drv_k"); // ESP가 Apps Script에 쓰는 비밀값 (trace.ts가 넘길 때 기억)
  if (k) u.searchParams.set("k", k);
  try {
    const r = await fetch(u.toString(), { method: "POST", body, redirect: "follow" });
    if (r.status !== 200) return null;
    const m = /^(ok|need) (\d+)$/.exec((await r.text()).trim());
    return m ? Number(m[2]) : null;
  } catch {
    return null;
  }
}
