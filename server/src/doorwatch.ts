// 현관문 이상 상황 알림 (읽기만 함, 문을 열거나 잠그지 않음)
//   1) 문 열어 둠: 5분 넘게 열려 있음
//   2) 빈집에 문 열림: 폰이 모두 '외출'이고 귀가 감지도 없는데 열림
//   3) 귀가 실패: ESP가 문을 열려고 했는데 3분 동안 문이 안 열림
// 센서 조회는 문이 열려 있거나 모두 외출 중이면 1분마다, 집에 사람이 있으면 3분마다 (월 약 2만~4만 회)
//   조회 사이에 열렸다 닫혀도 센서 값의 시각이 바뀌므로 활동 기록에서 열린 시각을 찾는다
import { type Env, kst, now } from "./env";
import { addEvent, eventsSince, kvGet, kvPut, kvTake } from "./store";
import { broadcast } from "./telegram";
import { stGet } from "./st";
import { doorOpens, findDoorSensor } from "./door";
import { everyoneAway, readPresence } from "./away";
import type { Dev } from "./st";

const OPEN_WARN_SEC = 300;
const ARRIVE_WAIT_SEC = 180;
const ARRIVE_BEFORE_SEC = 180; // 감지가 늦어 먼저 손으로 열고 들어온 경우로 볼 범위
const ARRIVE_GIVEUP_SEC = 900; // 센서를 계속 못 읽으면 판단하지 않고 그만둔다
const INTRUSION_ARRIVE_SEC = 600; // 문 열리기 전 이 안에 귀가 감지가 있었으면 그 사람으로 본다
const FOLLOW_SEC = 180; // 문 열린 뒤 이 안에 감지됐으면 그 귀가로 본다
const INTRUSION_COOLDOWN_SEC = 600;
// cron은 1분마다 돌지만 몇 초씩 흔들려서 조금 짧게 잡는다
const NEXT_FAST = 50;
const NEXT_SLOW = 170;

// t = 센서 값이 마지막으로 바뀐 시각(ms), warned = 이번 열림의 알림 처리 (off = 센서 오프라인이라 안 보냄)
type State = { id: string; v: string; t: number; warned?: "sent" | "off"; pend?: boolean; next: number };

export async function doorWatchTick(env: Env): Promise<void> {
  await arrivalCheck(env).catch((e) => console.log(`귀가 실패 확인 오류: ${e}`));
  await intrusionFollowUp(env).catch((e) => console.log(`빈집 문 열림 후속 오류: ${e}`));
  await sensorCheck(env);
}

const epSec = (ep: unknown) => Number(/^(\d{10})-\d+$/.exec(String(ep ?? ""))?.[1] ?? NaN); // 시각 미동기면 NaN
const whoOf = (msg: unknown) => /^(.{1,30}?) 귀가/.exec(String(msg ?? ""))?.[1] ?? "";

// ── 귀가 실패 ──
async function arrivalCheck(env: Env): Promise<void> {
  const t = now();
  const evs = (await eventsSince(env.DB, t - ARRIVE_GIVEUP_SEC, ["arrive_rt"])).filter((e) => {
    const at = epSec(e.data.ep);
    return e.data.opened && t - at >= ARRIVE_WAIT_SEC && t - at < ARRIVE_GIVEUP_SEC;
  });
  for (const e of evs) {
    const k = `door_chk:${e.data.ep}`;
    if (await kvGet(env.DB, k)) continue;
    const at = epSec(e.data.ep);
    const d = await findDoorSensor(env);
    if (typeof d === "string") return;
    const opens = await doorOpens(env, d);
    if (typeof opens === "string") return; // 못 읽음 → 다음 분에 다시
    // 감지 전부터 계속 열려 있던 문이면 새로 열린 기록이 없다 → 센서 상태로 확인
    const s = readState(await kvGet(env.DB, "door_st"));
    const opened = opens.some((o) => o >= (at - ARRIVE_BEFORE_SEC) * 1000) || (s?.id === d.id && s.v === "open");
    if (!opened) {
      const w = whoOf(e.data.msg);
      const sent = await broadcast(
        env,
        `⚠ ${w ? `${w} ` : ""}귀가를 감지해 문을 열려고 했는데, ${ARRIVE_WAIT_SEC / 60}분 동안 현관문이 안 열렸어요 (${kst(at)} 감지)\n문 앞이면 직접 열어 주세요. 도어락이 풀려 있을 수 있으니 잠겼는지도 확인해 주세요.`,
      );
      if (!sent.length) return; // 텔레그램 실패 → 다음 분에 다시
      await addEvent(env.DB, "door_warn", { kind: "no_entry", ep: e.data.ep });
    }
    await kvPut(env.DB, k, opened ? "ok" : "warned", 86400);
  }
}

// ── 문 상태 ──
function readState(raw: string | null): State | null {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function sensorCheck(env: Env): Promise<void> {
  const t = now();
  const s = readState(await kvGet(env.DB, "door_st"));
  if (s && s.next > t) return;
  const d = await findDoorSensor(env);
  if (typeof d === "string") return;
  const r = await stGet(env, `/v1/devices/${d.id}/components/main/capabilities/contactSensor/status`);
  const v = String(r.json?.contact?.value ?? "");
  const ts = Date.parse(r.json?.contact?.timestamp ?? "");
  if (!r.ok || (v !== "open" && v !== "closed") || isNaN(ts)) {
    console.log(`문 센서 조회 실패: ${r.err ?? "값 없음"}`);
    return;
  }
  const n: State = { id: d.id, v, t: ts, next: 0 };
  // 처음 보는 센서면 지금 상태를 기준으로만 삼는다 (예전 열림으로 알리지 않게)
  if (s && s.id === d.id) {
    if (ts === s.t) n.warned = s.warned;
    else if (!(await onChange(env, d, s, n))) {
      // 활동 기록에 아직 안 올라왔을 수 있어 한 번 더 본다
      await kvPut(env.DB, "door_st", JSON.stringify({ ...s, pend: true, next: t + NEXT_FAST }));
      return;
    }
  }
  if (v === "open" && !n.warned && t - ts / 1000 >= OPEN_WARN_SEC) n.warned = await warnOpen(env, d, ts);
  n.next = t + (v === "open" || (await everyoneAway(env)) ? NEXT_FAST : NEXT_SLOW);
  await kvPut(env.DB, "door_st", JSON.stringify(n));
}

// 센서 값이 바뀜. false면 다음 분에 다시 확인
async function onChange(env: Env, d: Dev, s: State, n: State): Promise<boolean> {
  // 열려 있던 문이 닫힘: 활동 기록 없이도 앞의 열림이 끝난 것
  if (s.v === "open" && s.warned === "sent" && n.v === "closed") {
    const min = Math.round((n.t - s.t) / 60_000);
    await broadcast(env, `🚪 현관문 닫혔어요 (${kst(s.t / 1000)}부터 ${min}분 동안 열려 있었음)`, undefined, true);
    s.warned = undefined; // 다시 확인하게 되더라도 두 번 보내지 않게
  }
  const h = await doorOpens(env, d);
  let opens: number[] = [];
  let sure = true;
  if (typeof h !== "string") opens = h.filter((o) => o > s.t + 1000);
  if (n.v === "open" && !opens.some((o) => Math.abs(o - n.t) < 2000)) opens.push(n.t);
  if (!opens.length && s.v === "closed") {
    // 닫힘 → 닫힘인데 시각만 바뀜: 그 사이 열렸다 닫혔거나, 센서가 같은 값을 다시 보낸 것
    if (!s.pend) return false;
    if (typeof h !== "string") return true; // 활동 기록에 열림이 없음 → 같은 값을 다시 보낸 것
    opens = [n.t];
    sure = false;
  }
  return opens.length ? intrusionCheck(env, opens, n.v, sure) : true;
}

async function warnOpen(env: Env, d: Dev, ts: number): Promise<State["warned"]> {
  // 센서가 끊기면 SmartThings에 '열림'이 그대로 남는다 → 연결된 센서만 믿는다
  const h = await stGet(env, `/v1/devices/${d.id}/health`);
  if (h.ok && h.json?.state === "OFFLINE") {
    await addEvent(env.DB, "door_warn", { kind: "sensor_offline" });
    return "off";
  }
  const min = Math.floor((now() - ts / 1000) / 60);
  const away = await everyoneAway(env);
  const sent = await broadcast(env, `🚪 현관문이 ${min}분째 열려 있어요 (${kst(ts / 1000)}부터)${away ? "\n지금 모두 외출 중이에요." : ""}`);
  if (!sent.length) return undefined;
  await addEvent(env.DB, "door_warn", { kind: "left_open", openAt: ts, away });
  return "sent";
}

// ── 빈집에 문 열림 ──
async function intrusionCheck(env: Env, opens: number[], v: string, sure: boolean): Promise<boolean> {
  const t = now();
  if (Number((await kvGet(env.DB, "door_intr_last")) || 0) > t - INTRUSION_COOLDOWN_SEC) return true;
  // 저장된 위치는 10분 전 값일 수 있어 지금 위치를 다시 읽는다
  const p = await readPresence(env);
  const ps = Object.values(p);
  if (!ps.length || !ps.every((x) => x.v === "not present")) return true;
  // 마지막 사람이 나간 뒤에 열린 것만 (나가면서 연 문은 '외출'로 바뀌기 전에 열림)
  const left = Math.max(...ps.map((x) => x.since));
  const open = opens.filter((o) => o > left).sort((a, b) => a - b)[0];
  if (open == null) return true;
  const o = open / 1000;
  const arr = await eventsSince(env.DB, Math.floor(o) - INTRUSION_ARRIVE_SEC, ["arrive_rt"]);
  if (arr.some((e) => epSec(e.data.ep) >= o - INTRUSION_ARRIVE_SEC)) return true;
  const sent = await broadcast(
    env,
    `🚨 모두 외출 중인데 현관문이 ${sure ? "열렸어요" : "열렸다 닫힌 것 같아요"} (${kst(o)})\n폰 위치는 모두 외출이고 귀가 감지도 없었어요. 지금 문은 ${v === "open" ? "열려 있어요" : "닫혀 있어요"}.`,
  );
  if (!sent.length) return false; // 텔레그램 실패 → 다음 분에 다시
  await kvPut(env.DB, "door_intr_last", String(t), INTRUSION_COOLDOWN_SEC);
  await kvPut(env.DB, "door_intr", String(Math.floor(o)), FOLLOW_SEC + 600);
  await addEvent(env.DB, "door_warn", { kind: "empty_home", openAt: open, sure });
  return true;
}

// ESP 귀가 알림은 감지 약 90초 뒤에 온다 → 알린 뒤 그 무렵 귀가로 밝혀지면 조용히 알려 준다
async function intrusionFollowUp(env: Env): Promise<void> {
  const o = Number((await kvGet(env.DB, "door_intr")) || 0);
  if (!o) return;
  const e = (await eventsSince(env.DB, o - FOLLOW_SEC, ["arrive_rt"])).find((x) => Math.abs(epSec(x.data.ep) - o) <= FOLLOW_SEC);
  if (!e || !(await kvTake(env.DB, "door_intr"))) return;
  const w = whoOf(e.data.msg);
  await broadcast(env, `${kst(o)}에 문이 열린 것은 ${w || "가족"} 귀가로 보여요 (그 무렵 귀가 감지됨)`, undefined, true);
}
