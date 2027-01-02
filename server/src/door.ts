// 현관문 열림 센서(contactSensor)로 문이 실제로 열린 시각을 읽는다 (읽기만 함)
//   도어락 잠금 값은 이미 '풀림'이면 시각이 새로 안 남을 때가 있어 열린 시각으로 쓰지 않는다
//   센서가 재는 것은 문짝이 벌어진 순간이다. 도어락이 풀린 순간이 아니다
import { type Env, now } from "./env";
import { addEvent, kvGet, kvPut } from "./store";
import { deviceList, stGet, type Dev } from "./st";

export type Hist = { epoch: number; dev: string; cap: string; attr: string; value: string };

// 가전에도 contactSensor(냉장고 문)나 'lock' 이름 기능(버튼 잠금)이 있어서 뺀다
export const isAppliance = (d: Dev) =>
  d.caps.some((c) => /airConditioner|washer|dryer|refrigerat|oven|dishwasher|steamCloset|robotCleaner|^tv|samsungce/i.test(c));

// 세탁기·건조기 문에 붙인 센서는 현관문 후보에서 뺀다 (이름에 '도어'가 있어도). 꺼냄 확인은 laundry.ts가 쓴다
const isLaundrySensor = (d: Dev) => !/현관/.test(d.name) && (/세탁|건조|washer|dryer/i.test(d.name) || /세탁/.test(d.room));
const isContact = (d: Dev) => d.caps.includes("contactSensor") && !isAppliance(d) && !isLaundrySensor(d);

// 세탁기 또는 건조기 문 센서. 이름으로 고르고, 없거나 여러 개면 쓰지 않는다
export function laundrySensor(items: Dev[], kind: "washer" | "dryer"): Dev | undefined {
  const w = (d: Dev) => /세탁(?!실)|washer/i.test(d.name);
  const y = (d: Dev) => /건조|dryer/i.test(d.name);
  const hits = items.filter((d) => d.caps.includes("contactSensor") && !isAppliance(d) && isLaundrySensor(d) && (kind === "washer" ? w(d) && !y(d) : y(d) && !w(d)));
  return hits.length === 1 ? hits[0] : undefined;
}

// sinceMs 뒤에 문이 열린 적이 있는가. 못 읽으면 null (모르는 것을 열림으로 보지 않는다)
export async function openedSince(env: Env, d: Dev, sinceMs: number): Promise<boolean | null> {
  const r = await stGet(env, `/v1/devices/${d.id}/components/main/capabilities/contactSensor/status`);
  const v = r.json?.contact;
  const ts = Date.parse(v?.timestamp ?? "");
  if (!r.ok || isNaN(ts) || (v?.value !== "open" && v?.value !== "closed")) return null;
  if (ts <= sinceMs) return false;
  // 시각이 새것이어도 센서가 같은 값을 다시 보낸 것일 수 있다 → 활동 기록에서 '닫힘 → 열림'으로 바뀐 것만 센다
  //   (세탁기 문은 습기 때문에 평소 열어 두므로 '지금 열려 있음'은 꺼냈다는 뜻이 아님, 사용자 01-02)
  const h = await history(env, d);
  if (typeof h === "string") return null;
  const c = h.filter((x) => x.attr === "contact").sort((a, b) => a.epoch - b.epoch);
  return c.some((x, i) => x.value === "open" && x.epoch > sinceMs && c[i - 1]?.value !== "open");
}

// 현관문 센서 하나를 고른다. 이름·방에 '현관'이나 '도어'가 있으면 그것, 없으면 하나뿐일 때만 그것
export async function findDoorSensor(env: Env): Promise<Dev | string> {
  let l = await deviceList(env);
  // 기기 목록은 1시간 캐시 → 방금 추가한 센서가 없으면 10분에 한 번까지 새로 읽는다
  if (l.items && !l.items.some(isContact) && !(await kvGet(env.DB, "door_miss"))) {
    await kvPut(env.DB, "door_miss", "1", 600);
    l = await deviceList(env, true);
  }
  if (!l.items) return `기기 목록 실패 — ${l.err}`;
  const all = l.items.filter(isContact);
  if (!all.length) return "SmartThings에서 문 열림 센서를 못 찾았어요 (봇 로그인 계정에 센서가 보이는지 /st로 확인)";
  const byName = all.filter((d) => /현관|도어|door/i.test(d.name));
  const hits = byName.length ? byName : all.filter((d) => /현관/.test(d.room));
  const pick = hits.length ? hits : all;
  if (pick.length === 1) return pick[0];
  return `문 열림 센서가 ${pick.length}개라 어느 것이 현관문인지 모르겠어요: ${pick.map((d) => d.name).join(", ")} — SmartThings 앱에서 현관문 센서 이름에만 '현관'을 넣어 주세요`;
}

async function locationId(env: Env): Promise<string | null> {
  const c = await kvGet(env.DB, "st_loc");
  if (c) return c;
  const r = await stGet(env, "/v1/locations");
  const id = r.json?.items?.[0]?.locationId;
  if (!id) return null;
  await kvPut(env.DB, "st_loc", id, 30 * 86400);
  return id;
}

// 기기 활동 기록 (값이 바뀔 때마다 한 줄). 실패하면 이유
export async function history(env: Env, d: Dev, limit = 40): Promise<Hist[] | string> {
  const loc = await locationId(env);
  if (!loc) return "활동 기록: 위치를 못 읽음";
  const q = `locationId=${loc}&deviceId=${d.id}&limit=${limit}`;
  let r = await stGet(env, `/v1/history/devices?${q}`);
  if (!r.ok && (r.status === 404 || r.status === 400)) r = await stGet(env, `/history/devices?${q}`);
  if (!r.ok) return `${d.name} 기록 조회 실패 — ${r.err}`;
  return (r.json?.items ?? []).map((x: any) => ({
    epoch: Number(x.epoch) || Date.parse(x.time),
    dev: d.name,
    cap: String(x.capability ?? ""),
    attr: String(x.attribute ?? ""),
    value: String(typeof x.value === "object" ? JSON.stringify(x.value) : x.value),
  }));
}

// 문이 열린 시각들 (epoch ms, 오래된 것부터)
export async function doorOpens(env: Env, d: Dev): Promise<number[] | string> {
  const h = await history(env, d);
  if (typeof h !== "string") return h.filter((x) => x.attr === "contact" && x.value === "open").map((x) => x.epoch).sort((a, b) => a - b);
  // 활동 기록이 안 되면 현재 상태로: 지금 열려 있을 때만 열린 시각을 알 수 있다
  const r = await stGet(env, `/v1/devices/${d.id}/components/main/capabilities/contactSensor/status`);
  const v = r.json?.contact;
  const t = Date.parse(v?.timestamp ?? "");
  return r.ok && v?.value === "open" && !isNaN(t) ? [t] : h;
}

// openMs: 감지 → 문 열림 (음수 = 감지 전에 이미 열림, null = 그때까지 안 열림)
export type DoorArrival = { ep: string; openMs: number | null; respMs: number | null; waitSec: number };

const BEFORE_MS = 60_000; // 감지보다 먼저 손으로 연 경우로 볼 범위

// 귀가 알림의 ep("<감지 epoch 초>-<슬롯>")를 기준으로 문이 열린 시각을 찾는다. 센서를 못 읽으면 null
export async function doorForArrival(env: Env, ep: string, msg: string): Promise<DoorArrival | null> {
  const m = /^(\d{10})-\d+$/.exec(ep); // 시각 미동기면 'm…'이라 비교 불가
  if (!m || !env.ST_CLIENT_ID) return null;
  const d = await findDoorSensor(env);
  if (typeof d === "string") return null;
  const opens = await doorOpens(env, d);
  if (typeof opens === "string") {
    console.log(`문 센서: ${opens}`);
    return null;
  }
  const at = Number(m[1]) * 1000;
  const open = opens.find((t) => t >= at) ?? opens.filter((t) => t >= at - BEFORE_MS).pop();
  const r = /감지 후 ([\d.]+)초에 열림/.exec(msg);
  const res: DoorArrival = {
    ep,
    openMs: open != null ? open - at : null,
    respMs: r ? Math.round(parseFloat(r[1]) * 1000) : null,
    waitSec: Math.max(0, now() - Number(m[1])),
  };
  await addEvent(env.DB, "door", res);
  return res;
}

const s1 = (ms: number) => (ms / 1000).toFixed(1);

export function describeDoor(a: DoorArrival): string {
  if (a.openMs == null) return `${a.waitSec}초가 지나도록 현관문 안 열림`;
  if (a.openMs < 0) return `현관문은 감지 ${s1(-a.openMs)}초 전에 이미 열림`;
  return `${s1(a.openMs)}초에 현관문 열림`;
}

// 펌웨어의 "감지 후 N초에 열림"은 SmartThings가 열기 명령에 답한 시각이라, 센서 값이 있으면 말을 바로잡는다
export function withDoor(msg: string, a: DoorArrival): string {
  const re = /감지 후 ([\d.]+)초에 열림/;
  return re.test(msg) ? msg.replace(re, `감지 후 $1초에 열기 신호, ${describeDoor(a)}`) : `${msg}\n(${a.openMs != null && a.openMs >= 0 ? "감지 후 " : ""}${describeDoor(a)})`;
}
