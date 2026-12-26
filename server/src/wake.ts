// 기상 감지: 05시 이후 집 안 전등이 새로 켜지거나 동작 센서가 감지되면 "일어남"으로 본다 (사용자 지정 12-26)
//   밤에 보류한 알림(세탁 완료 등)을 보낼 때 쓴다. 필요할 때만 2분에 한 번 기기 목록을 한 번 조회
//   05시 전 신호(새벽 화장실 등)는 안 셈, 밤새 켜져 있던 전등도 안 셈(켜진 시각이 05시 전)
//   10시까지 아무 신호가 없으면 일어난 것으로 봄
import { type Env, kstHour, now } from "./env";
import { isAppliance } from "./door";
import { addEvent, kvGet, kvPut } from "./store";
import { deviceList, stGet, type Dev } from "./st";
import { everyoneAway } from "./away";

const WAKE_FROM = 5;
const WAKE_LATEST = 10;
const CHECK_EVERY = 120;
const NOT_LIGHT = /도어락|현관|우리집|lock|히터|매트|오븐|가습|제습|에어컨|공기\s*청정|청소|tv|티비|충전|플러그|선풍기|세탁|건조|드레서|냉장|김치/i;

export const isLight = (d: Dev) =>
  d.caps.includes("switch") &&
  !isAppliance(d) &&
  !NOT_LIGHT.test(d.name) &&
  (d.caps.includes("switchLevel") || d.caps.includes("colorTemperature") || /등|조명|전등|램프|라이트|light|스위치/i.test(d.name));
const isMotion = (d: Dev) => d.caps.includes("motionSensor") && !isAppliance(d);

// 오늘(KST) 05:00의 epoch 초
function todayAt(t: number, h: number): number {
  const k = new Date((t + 9 * 3600) * 1000);
  k.setUTCHours(h, 0, 0, 0);
  return Math.floor(k.getTime() / 1000) - 9 * 3600;
}
const dayKey = (t: number) => new Date((t + 9 * 3600) * 1000).toISOString().slice(0, 10);

// 지금 알림을 미뤄야 하는 이유: 모두 외출 중(사용자 지정 12-26) / 밤·기상 전 / 없음
export async function holdReason(env: Env): Promise<"away" | "night" | null> {
  if (await everyoneAway(env)) return "away";
  return (await mayNotify(env)) ? null : "night";
}

// 지금 알림을 보내도 되는가 (23~05시는 늘 보류, 05~10시는 기상 감지 전까지 보류)
export async function mayNotify(env: Env): Promise<boolean> {
  const t = now();
  const h = kstHour(t);
  if (h >= 23 || h < WAKE_FROM) return false;
  return awake(env, t);
}

// 다음에 다시 확인할 시각 (보류 중일 때)
export function nextCheck(t: number): number {
  const h = kstHour(t);
  if (h >= 23) return todayAt(t, WAKE_FROM) + 86400;
  if (h < WAKE_FROM) return todayAt(t, WAKE_FROM);
  return t + CHECK_EVERY;
}

export async function awake(env: Env, t = now()): Promise<boolean> {
  const key = `awake:${dayKey(t)}`;
  if (await kvGet(env.DB, key)) return true;
  const h = kstHour(t);
  if (h < WAKE_FROM) return false;
  if (h >= WAKE_LATEST) {
    await kvPut(env.DB, key, JSON.stringify({ ts: t, by: "10시까지 신호 없음" }), 2 * 86400);
    return true;
  }
  const last = Number((await kvGet(env.DB, "wake_chk")) || 0);
  if (t - last < CHECK_EVERY - 10) return false;
  await kvPut(env.DB, "wake_chk", String(t), 86400);

  const base = todayAt(t, WAKE_FROM);
  const devs = (await deviceList(env)).items ?? [];
  const lights = devs.filter(isLight);
  const motions = devs.filter(isMotion);
  if (!lights.length && !motions.length) return false;
  const r = await stGet(env, "/v1/devices?includeStatus=true");
  if (!r.ok) return false;
  const byId = new Map<string, any>((r.json?.items ?? []).map((it: any) => [it.deviceId, it]));
  // 켜진 시각을 못 받는 경우를 위해 처음 본 상태를 기억 (그 뒤 새로 켜진 것만 셈)
  const snapKey = `wake_snap:${dayKey(t)}`;
  const snap: string[] | null = JSON.parse((await kvGet(env.DB, snapKey)) || "null");
  const onNow: string[] = [];
  let by = "";
  const attr = (id: string, cap: string, a: string) => {
    const main = byId.get(id)?.components?.find((c: any) => c.id === "main");
    return main?.capabilities?.find((c: any) => c.id === cap)?.status?.[a];
  };
  const fresh = (v: any) => {
    const ts = Date.parse(v?.timestamp ?? "");
    return isNaN(ts) ? null : ts / 1000 >= base;
  };
  for (const d of lights) {
    const v = attr(d.id, "switch", "switch");
    if (v?.value !== "on") continue;
    onNow.push(d.id);
    const f = fresh(v);
    if (f === true || (f === null && snap && !snap.includes(d.id))) by ||= `${d.name} 켜짐`;
  }
  for (const d of motions) {
    const v = attr(d.id, "motionSensor", "motion");
    if (v?.value === "active" && fresh(v) !== false && (fresh(v) === true || snap)) by ||= `${d.name} 감지`;
  }
  if (!snap) await kvPut(env.DB, snapKey, JSON.stringify(onNow), 2 * 86400);
  if (!by) return false;
  await kvPut(env.DB, key, JSON.stringify({ ts: t, by }), 2 * 86400);
  await addEvent(env.DB, "wake", { by });
  return true;
}
