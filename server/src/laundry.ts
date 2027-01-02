// 세탁기·건조기·에어드레서 완료 알림 (1분 cron이 부르고, 기기마다 다음 조회 시각을 지켜 ST 호출을 아낀다)
//   대기 중 10분마다, 도는 중 3분마다(완료 예정 시각을 알면 그때 맞춰) 조회
//   끝나면 바로 알림(소리) → 꺼내지 않으면 15분 뒤, 그다음 30분마다 다시 알림(최대 4번)
//   23시~기상 전에는 완료 알림·다시 알림 모두 보류 → 일어난 뒤(wake.ts) 아직 안 꺼냈으면 그때 한 번 알림 (사용자 지정 12-26), 12시간 지나면 포기. '꺼냈어요' 버튼·문 열림·다시 시작하면 멈춤
//   모두 외출 중에도 보류 → 누가 귀가하면 아직 안 꺼낸 것만 그때 한 번 알림 (사용자 지정 12-26)
//   세탁기·건조기 문 센서(contactSensor): 끝난 뒤 문이 열리면 꺼낸 것으로 본다. 센서를 못 읽으면 예전처럼 알림 (사용자 지정 01-02)
//   세탁기가 끝났는데 건조기에 빨래가 남아 있으면 세탁기 알림에 한 줄 덧붙인다 (사용자 지정 01-02)
//   세탁기가 끝난 뒤 건조기가 돌기 시작하면 세탁물을 꺼낸 것으로 본다 (사용자 지정 12-25)
import { type Env, now } from "./env";
import { addEvent, kvGet, kvPut } from "./store";
import { broadcast } from "./telegram";
import { deviceList, fmtKst, stGet, type Dev } from "./st";
import { laundrySensor, openedSince } from "./door";
import { holdReason, nextCheck } from "./wake";

const IDLE_POLL = 600;
const RUN_POLL = 180;
const FIRST_REMIND = 15 * 60;
const REMIND_EVERY = 30 * 60;
const MAX_REMIND = 4;
const GIVE_UP = 12 * 3600;
// 구김 방지는 보통 2~3시간. 이보다 일찍 멈추면 문을 연 것으로 봄 (조회 간격 여유 10분)
const WRINKLE_MAX = 110 * 60;

type St = {
  phase: "idle" | "run" | "done";
  next: number; // 다음 조회 시각
  doneAt?: number;
  runAt?: number; // 마지막으로 도는 것을 본 시각
  endMs?: number; // 기기가 알려 준 실제 끝난 시각 (doneAt은 조회로 알아챈 시각이라 몇 분 늦음)
  full?: boolean; // 끝난 빨래가 아직 안에 있음 (다시 알림을 포기해도 유지)
  outAt?: number; // 문 열림으로 꺼낸 것을 안 시각
  reminded?: number; // 보낸 다시 알림 수
  remindAt?: number; // 다음 다시 알림 시각
  job?: string;
  wrinkle?: boolean; // 완료 뒤 구김 방지 동작을 봤음
  quiet?: boolean; // 보류 중이라 알림을 아직 안 보냄
  why?: "away" | "night"; // 보류 이유
  heldDone?: boolean; // 완료 알림부터 보류됨
  sig?: string; // 진단용 마지막 상태
};

const KIND_CAPS = ["washerOperatingState", "dryerOperatingState"];
// 건조기 시작 뒤 이 안에 세탁기 완료가 늦게 잡혀도 꺼낸 것으로 봄 (조회 간격 여유)
const DRYER_GRACE = 20 * 60;

type D = Dev;
const isWasher = (d: D) => d.caps.includes("washerOperatingState");
const isDryer = (d: D) => d.caps.includes("dryerOperatingState") && !isWasher(d) && !/에어\s*드레서|스타일러|드레서/.test(d.name);

// 건조기가 시작됨 → 끝나 있던 세탁기는 꺼낸 것으로 처리 (알림 없이)
async function washersOut(env: Env, devs: D[], dryer: D, t: number): Promise<void> {
  await kvPut(env.DB, "dryer_start", String(t), 86400);
  for (const w of devs.filter(isWasher)) {
    const key = `ldr:${w.id}`;
    const raw = await kvGet(env.DB, key);
    if (!raw) continue;
    const ws: St = JSON.parse(raw);
    if (ws.phase !== "done") continue;
    ws.phase = "idle";
    ws.remindAt = undefined;
    await kvPut(env.DB, key, JSON.stringify(ws), 7 * 86400);
    await addEvent(env.DB, "laundry", { name: w.name, ev: "dryer_start", dryer: dryer.name });
  }
}

// 이 가전의 문 센서. 같은 종류 가전이 여러 대면 어느 것의 센서인지 몰라 쓰지 않는다
function doorOf(all: D[], d: D): D | undefined {
  const same = isWasher(d) ? isWasher : isDryer(d) ? isDryer : null;
  if (!same || all.filter(same).length !== 1) return undefined;
  return laundrySensor(all, isWasher(d) ? "washer" : "dryer");
}

// 끝난 뒤 문이 열렸는가 (센서가 없거나 못 읽으면 null)
async function takenOut(env: Env, all: D[], d: D, st: St): Promise<boolean | null> {
  const s = doorOf(all, d);
  const since = st.endMs ?? (st.doneAt ? st.doneAt * 1000 : 0);
  return s && since ? openedSince(env, s, since) : null;
}

async function markOut(env: Env, d: D, st: St, t: number): Promise<void> {
  st.phase = "idle";
  st.remindAt = undefined;
  st.wrinkle = false;
  st.full = false;
  st.outAt = t;
  await addEvent(env.DB, "laundry", { name: d.name, ev: "door_open", after: Math.round((t - (st.doneAt ?? t)) / 60) });
}

// 세탁기 알림에 덧붙일 말: 건조기에 끝난 빨래가 남아 있을 때만 (문 센서로 확인된 경우만)
async function dryerHint(env: Env, all: D[], d: D): Promise<string> {
  if (!isWasher(d)) return "";
  for (const y of all.filter(isDryer)) {
    const ys: St = JSON.parse((await kvGet(env.DB, `ldr:${y.id}`)) || "{}");
    if (ys.full && (await takenOut(env, all, y, ys)) === false) return `\n${y.name}에 마른 빨래가 남아 있어요. 먼저 비워 주세요`;
  }
  return "";
}

export async function laundryTick(env: Env): Promise<void> {
  try {
    await tick(env);
  } catch (e) {
    await kvPut(env.DB, "laundry_last", JSON.stringify({ ts: now(), err: String(e).slice(0, 200) }), 86400);
    throw e;
  }
}

async function tick(env: Env): Promise<void> {
  const l = await deviceList(env);
  const devs = (l.items ?? []).filter((d) => d.caps.some((c) => KIND_CAPS.includes(c)));
  // 진단: 마지막 확인 (10분에 한 번만 기록)
  const last = JSON.parse((await kvGet(env.DB, "laundry_last")) || "{}");
  if (!last.ts || now() - last.ts > 600 || last.err)
    await kvPut(env.DB, "laundry_last", JSON.stringify({ ts: now(), devs: devs.map((d) => d.name), err: l.err ?? null }), 86400);
  if (!l.items) return;
  const t = now();
  for (const d of devs) {
    const key = `ldr:${d.id}`;
    const st: St = JSON.parse((await kvGet(env.DB, key)) || '{"phase":"idle","next":0}');
    let changed = false;

    // 다시 알림 (조회 없이 시각만 보고)
    if (st.phase === "done" && st.remindAt && t >= st.remindAt) {
      const why = await holdReason(env);
      if (t - (st.doneAt ?? t) > (st.quiet ? 2 * GIVE_UP : GIVE_UP) || (st.reminded ?? 0) >= MAX_REMIND) {
        st.phase = "idle";
        st.remindAt = undefined;
        await addEvent(env.DB, "laundry", { name: d.name, ev: "give_up" });
      } else if (!why && (await takenOut(env, l.items, d, st))) {
        await markOut(env, d, st, t);
      } else if (why) {
        // 보류: 다시 알림 도중 외출·밤이 되어도 여기서 멈춤
        if (!st.quiet) {
          st.quiet = true;
          st.why = why;
          st.heldDone = false;
        }
        st.remindAt = nextCheck(t);
      } else {
        const mins = Math.round((t - (st.doneAt ?? t)) / 60);
        if (st.quiet) {
          // 보류가 풀림(기상·귀가): 한 번 알림 (다시 알림 횟수에는 안 셈)
          st.quiet = false;
          const at = fmtKst(new Date((st.doneAt ?? t) * 1000).toISOString()).replace(" KST", "");
          const head = !st.heldDone ? `끝난 지 ${dur(mins)} 됐어요. 아직 안 꺼냈나요?` : st.why === "away" ? `외출 중에 끝났어요 (${at}). 꺼내 주세요` : `밤사이 끝났어요 (${at}). 꺼내 주세요`;
          await broadcast(env, `🧺 ${d.name} ${head}${await dryerHint(env, l.items, d)}`, outButton(d.id));
        } else {
          st.reminded = (st.reminded ?? 0) + 1;
          await broadcast(env, `🧺 ${d.name} 끝난 지 ${mins}분 됐어요. 아직 안 꺼냈나요? (${st.reminded}/${MAX_REMIND})`, outButton(d.id));
        }
        if (st.phase === "done") st.remindAt = t + REMIND_EVERY;
      }
      changed = true;
    }

    if (t >= st.next) {
      const r = await stGet(env, `/v1/devices/${d.id}/status`);
      if (!r.ok) {
        st.next = t + IDLE_POLL;
        await kvPut(env.DB, `ldr_err:${d.name}`, JSON.stringify({ ts: t, status: r.status, err: String(r.err).slice(0, 200) }), 86400);
      } else {
        const main = r.json?.components?.main ?? {};
        const op = main.dryerOperatingState ?? main.washerOperatingState ?? {};
        const machine = op.machineState?.value;
        const job = (op.dryerJobState ?? op.washerJobState)?.value;
        const comp = Date.parse(op.completionTime?.value ?? "");
        const doorOpen = findDoorOpen(main);
        // 진단: 이 기기가 문 상태를 주는지 (door가 들어간 항목 기록)
        const doorAttrs: string[] = [];
        for (const [cap, attrs] of Object.entries<any>(main)) for (const [a, v] of Object.entries<any>(attrs ?? {})) if (/door|lock|wrinkle|jobstate|machinestate|remotecontrol/i.test(cap + a)) doorAttrs.push(`${cap}.${a}=${JSON.stringify(v?.value)?.slice(0, 200)}`);
        // 진단: 끝난 뒤 상태 변화 기록 (전원·작업 단계) → 꺼냄 판단 근거 찾기
        if (st.phase !== "idle" || machine === "run") {
          const sig = `${main.switch?.switch?.value}/${machine}/${job}/${main["samsungce.washerOperatingState"]?.operatingState?.value ?? main["custom.dryerWrinklePrevent"]?.operatingState?.value}`;
          if (sig !== st.sig) {
            st.sig = sig;
            await addEvent(env.DB, "laundry_trace", { name: d.name, sig, phase: st.phase, min: st.doneAt ? Math.round((t - st.doneAt) / 60) : null });
          }
        }
        // 진단: 전체 항목 (하루 1번)
        const capKey = `ldr_caps:${d.name}`;
        const prev = JSON.parse((await kvGet(env.DB, capKey)) || "{}");
        if (!prev.ts || t - prev.ts > 86400) {
          const all: string[] = [];
          for (const [cap, attrs] of Object.entries<any>(main)) for (const [a, v] of Object.entries<any>(attrs ?? {})) if (!/^supported|^available/i.test(a)) all.push(`${cap}.${a}=${JSON.stringify(v?.value)?.slice(0, 40)}`);
          await kvPut(env.DB, capKey, JSON.stringify({ ts: t, all }), 3 * 86400);
        }
        if (machine === "run" || st.phase !== "idle") await kvPut(env.DB, `ldr_door:${d.name}`, JSON.stringify({ ts: t, attrs: doorAttrs, caps: Object.keys(main).length }), 7 * 86400);
        // 건조기 구김 방지: 설정(dryerWrinklePrevent on/off)과 동작 상태(operatingState, 평소 ready)
        const wp = main["custom.dryerWrinklePrevent"];
        const wpState = String(wp?.operatingState?.value ?? "");
        const wrinkle = /wrinkle|anticrease/i.test(String(job)) || (!!wpState && !/^(ready|finished|finish|stop|none|)$/i.test(wpState));
        const remoteOk = main.remoteControlStatus?.remoteControlEnabled?.value === "true";
        // 실제 끝난 시각: 마지막으로 도는 것을 본 뒤의 값만 믿는다
        const endTs = Date.parse((wrinkle ? (op.dryerJobState ?? op.washerJobState) : op.machineState)?.timestamp ?? "");
        const endMs = !isNaN(endTs) && st.runAt && endTs >= st.runAt * 1000 && endTs <= t * 1000 ? endTs : t * 1000;
        if (wrinkle && st.phase === "idle" && st.outAt && t - st.outAt < 900) {
          // 방금 문을 열어 꺼냈는데 구김 방지 상태가 늦게 바뀌는 중 → 새로 시작한 것으로 보지 않음
          st.next = t + RUN_POLL;
        } else if (wrinkle && st.phase !== "idle") {
          // 건조는 끝났고 구김 방지(약 2~3시간 간헐 회전) 중: 문을 열면 멈춤
          if (st.phase === "run") await notifyDone(env, l.items, d, st, t, endMs, "구김 방지 중");
          else if (await takenOut(env, l.items, d, st)) await markOut(env, d, st, t);
          if (st.phase === "done") st.wrinkle = true;
          st.next = t + RUN_POLL;
        } else if (machine === "run" || machine === "pause") {
          if (st.phase === "done") await addEvent(env.DB, "laundry", { name: d.name, ev: "restart" });
          if (st.phase !== "run") {
            await addEvent(env.DB, "laundry", { name: d.name, ev: "start", job });
            if (isDryer(d)) await washersOut(env, devs, d, t);
            // 구김 방지 자동 켜기 (스마트 컨트롤이 켜져 있을 때만 명령이 먹음)
            if (wp?.dryerWrinklePrevent?.value === "off" && remoteOk) {
              const c = await stGet(env, `/v1/devices/${d.id}/commands`, { commands: [{ component: "main", capability: "custom.dryerWrinklePrevent", command: "setDryerWrinklePrevent", arguments: ["on"] }] });
              await addEvent(env.DB, "laundry", { name: d.name, ev: "wrinkle_on", ok: c.ok, err: c.err ?? null });
            }
          }
          st.phase = "run";
          st.runAt = t;
          st.full = false;
          st.outAt = undefined;
          st.job = job;
          st.remindAt = undefined;
          // 완료 예정 1분 뒤에 맞추되 3~15분 사이
          const target = !isNaN(comp) ? Math.floor(comp / 1000) + 60 - t : RUN_POLL;
          st.next = t + Math.min(Math.max(target, RUN_POLL), 900);
        } else {
          const ds = Number((await kvGet(env.DB, "dryer_start")) || 0);
          if (st.phase === "run" && isWasher(d) && ds && t - ds < DRYER_GRACE) {
            // 세탁기 완료가 늦게 잡혔는데 건조기가 이미 돌고 있음 = 이미 꺼냄
            st.phase = "idle";
            st.remindAt = undefined;
            await addEvent(env.DB, "laundry", { name: d.name, ev: "done_after_dryer", job: st.job });
          } else if (st.phase === "run") {
            await notifyDone(env, l.items, d, st, t, endMs, "");
          } else if (st.phase === "done" && st.wrinkle && t - (st.doneAt ?? t) < WRINKLE_MAX) {
            // 구김 방지가 시간 전에 멈춤 = 문을 열었음
            st.phase = "idle";
            st.remindAt = undefined;
            st.wrinkle = false;
            st.full = false;
            await addEvent(env.DB, "laundry", { name: d.name, ev: "wrinkle_stop", after: Math.round((t - (st.doneAt ?? t)) / 60) });
          } else if (st.phase === "done" && (doorOpen || (await takenOut(env, l.items, d, st)))) {
            await markOut(env, d, st, t);
          }
          st.next = t + (st.phase === "done" ? RUN_POLL * 2 : IDLE_POLL);
        }
      }
      changed = true;
    }
    if (changed) await kvPut(env.DB, key, JSON.stringify(st), 7 * 86400);
  }
}

async function notifyDone(env: Env, all: D[], d: D, st: St, t: number, endMs: number, note: string): Promise<void> {
  st.phase = "done";
  st.doneAt = t;
  st.endMs = endMs;
  st.full = true;
  st.reminded = 0;
  st.wrinkle = false;
  st.remindAt = t + FIRST_REMIND;
  // 끝난 것을 알아채기 전에 이미 꺼냈으면 알리지 않음
  if (await takenOut(env, all, d, st)) {
    await addEvent(env.DB, "laundry", { name: d.name, ev: "done", job: st.job, note, quiet: true });
    await markOut(env, d, st, t);
    return;
  }
  const why = await holdReason(env);
  if (why) {
    // 밤·기상 전, 모두 외출 중에는 알리지 않음: 일어나거나 귀가한 뒤 아직 안 꺼냈으면 그때 알림
    st.quiet = true;
    st.why = why;
    st.heldDone = true;
    st.remindAt = nextCheck(t);
    await addEvent(env.DB, "laundry", { name: d.name, ev: "done", job: st.job, note, quiet: true });
    return;
  }
  st.quiet = false;
  await addEvent(env.DB, "laundry", { name: d.name, ev: "done", job: st.job, note });
  await broadcast(env, `🧺 ${d.name} 끝났어요 (${fmtKst(new Date(t * 1000).toISOString()).replace(" KST", "")}${note ? ", " + note : ""})${await dryerHint(env, all, d)}`, outButton(d.id));
}

// '꺼냈어요' 버튼
export async function laundryOut(env: Env, id: string): Promise<boolean> {
  const key = `ldr:${id}`;
  const raw = await kvGet(env.DB, key);
  if (!raw) return false;
  const st: St = JSON.parse(raw);
  st.full = false;
  if (st.phase !== "done") {
    await kvPut(env.DB, key, JSON.stringify(st), 7 * 86400);
    return false;
  }
  st.phase = "idle";
  st.remindAt = undefined;
  await kvPut(env.DB, key, JSON.stringify(st), 7 * 86400);
  await addEvent(env.DB, "laundry", { id, ev: "out_button" });
  return true;
}

const dur = (m: number) => (m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`);

const outButton = (id: string) => [[{ text: "꺼냈어요", callback_data: `ld ${id}` }]];

// 기기가 문 상태를 주면 사용 (모델마다 이름이 다름: doorState, door 등)
function findDoorOpen(main: any): boolean {
  for (const [cap, attrs] of Object.entries<any>(main)) {
    for (const [attr, v] of Object.entries<any>(attrs ?? {})) {
      if (/door/i.test(cap + attr) && String(v?.value).toLowerCase() === "open") return true;
    }
  }
  return false;
}

