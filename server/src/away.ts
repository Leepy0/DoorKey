// 외출 점검: SmartThings 폰 위치(presenceSensor)가 모두 '외출'이 되면 켜진 조명·에어컨·히터 등을 알리고 [모두 끄기] 버튼
//   위치 조회 10분마다 (폰 2대면 월 약 8,600회). 말로 "켜진 거 있어?"라고 물어도 같은 점검
import { type Env, now } from "./env";
import { addEvent, kvGet, kvPut, kvTake } from "./store";
import { broadcast, reply, type Button } from "./telegram";
import { deviceList, stGet, stRun, type Dev, type StJob } from "./st";

const POLL_SEC = 600;
const COOLDOWN_SEC = 3600;
// 꺼 버리면 안 되는 것 (세탁 중 기계, 냉장고, 네트워크·보안 장비, 도어락)
const NEVER_NAME = /도어락|현관|우리집|lock|냉장|김치|정수|공유기|허브|카메라|cctv|와이파이|wifi|모뎀|가상/i;
const NEVER_CAP = /^(lock|washerOperatingState|dryerOperatingState|refrigeration|custom\.steamClosetOperatingState|samsungce\.steamClosetAutoCycleLink)$/;
// 외출 때 볼 것: 조명·냉난방·TV·전열 기구
const WATCH_CAP = /^(switchLevel|colorTemperature|colorControl|airConditionerMode|tvChannel|audioVolume|thermostatHeatingSetpoint|airPurifierFanMode)$/;
const WATCH_NAME = /등|조명|램프|라이트|light|에어컨|히터|매트|난로|tv|티비|선풍기|가습기|제습기|오븐|인덕션|다리미|고데기|보일러|온풍|전기/i;

const phones = (items: Dev[]) => items.filter((d) => d.caps.includes("presenceSensor"));

// 폰마다 지금 위치. since = 그 값으로 바뀐 시각(ms, 모르면 0). 조회에 실패한 폰은 마지막으로 읽은 값
export async function readPresence(env: Env): Promise<Record<string, { v: string; since: number }>> {
  const ps = phones((await deviceList(env)).items ?? []);
  const cur: Record<string, { v: string; since: number }> = {};
  let read = 0;
  for (const p of ps) {
    // 30일 넘게 '외출'에서 안 바뀐 폰(안 쓰는 옛 폰 등)은 하루에 한 번만 다시 봄 (호출 아끼기)
    const skip = await kvGet(env.DB, `pres_skip:${p.id}`);
    if (skip) {
      cur[p.name] = { v: skip, since: 0 };
      read++;
      continue;
    }
    const r = await stGet(env, `/v1/devices/${p.id}/components/main/capabilities/presenceSensor/status`);
    if (!r.ok) {
      const old = JSON.parse((await kvGet(env.DB, "presence")) || "{}")[p.name];
      cur[p.name] = { v: String(old ?? ""), since: 0 };
      continue;
    }
    read++;
    const v = String(r.json?.presence?.value ?? "");
    const since = Date.parse(r.json?.presence?.timestamp ?? "") || 0;
    cur[p.name] = { v, since };
    if (v === "not present" && since && Date.now() - since > 30 * 86400e3) await kvPut(env.DB, `pres_skip:${p.id}`, v, 86400);
  }
  if (!read) return {};
  await kvPut(env.DB, "presence", JSON.stringify(Object.fromEntries(Object.entries(cur).map(([k, x]) => [k, x.v]))), 7 * 86400);
  await kvPut(env.DB, "presence_ts", String(now()), 7 * 86400);
  return cur;
}

export async function awayTick(env: Env): Promise<void> {
  const t = now();
  if (Number((await kvGet(env.DB, "pres_next")) || 0) > t) return;
  await kvPut(env.DB, "pres_next", String(t + POLL_SEC), 3 * POLL_SEC);
  const cur = await readPresence(env);
  if (!Object.keys(cur).length) return;
  const allAway = Object.values(cur).every((x) => x.v === "not present");
  // away_state: home | checked (외출 점검을 이번 외출에 이미 함). 처음 보거나 집→외출이면 점검 1번
  const st = await kvGet(env.DB, "away_state");
  if (!allAway) {
    if (st !== "home") await kvPut(env.DB, "away_state", "home", 30 * 86400);
    return;
  }
  if (st === "checked") return;
  await kvPut(env.DB, "away_state", "checked", 30 * 86400);
  if (Number((await kvGet(env.DB, "away_last")) || 0) > t - COOLDOWN_SEC) return;
  await kvPut(env.DB, "away_last", String(t), 2 * COOLDOWN_SEC);
  const scan = await scanOn(env);
  await addEvent(env.DB, "away_check", { on: scan.on?.map((d) => d.name) ?? null, offline: scan.offline?.map((d) => d.name) ?? null, err: scan.err ?? null, mode: scan.mode });
  if (scan.err || (!scan.on?.length && !scan.offline?.length)) return; // 켜진 게 없으면 조용히
  const { msg, buttons } = await offer(env, scan.on ?? [], "🚪 모두 외출했어요. 켜져 있는 것", scan.offline ?? []);
  await broadcast(env, msg, buttons);
}

// 사용자가 물었을 때 (말로/명령) — 결과를 그 채팅에 버튼과 함께 보낸다
export async function awayCheckNow(env: Env, chat: string | number): Promise<string> {
  const scan = await scanOn(env);
  if (scan.err) return `켜진 기기 점검 실패 — ${scan.err}`;
  if (!scan.on?.length && !scan.offline?.length) return "켜져 있는 조명·냉난방·전열 기구 없음";
  const { msg, buttons } = await offer(env, scan.on ?? [], "지금 켜져 있는 것", scan.offline ?? []);
  await reply(env, chat, msg, buttons);
  return `${msg}\n(${buttons.length ? "모두 끄기 버튼을 사용자에게 보냄. 아직 끄지 않음" : "목록을 사용자에게 보냄"})`;
}

async function offer(env: Env, on: Dev[], head: string, offline: Dev[] = []): Promise<{ msg: string; buttons: Button[][] }> {
  const nm = (d: Dev) => `${d.room && !d.name.includes(d.room) ? `${d.room} ` : ""}${d.name}`;
  const L: string[] = [];
  if (on.length) L.push(`${head} ${on.length}개`, ...on.map((d) => `- ${nm(d)}`));
  if (offline.length)
    L.push(`${on.length ? "" : `${head} 없음\n`}오프라인 ${offline.length}개 (마지막 값이 '켜짐'이라 실제 상태 모름, 봇으로 못 끔 — 전원·와이파이 확인)`, ...offline.map((d) => `- ${nm(d)}`));
  if (!on.length) return { msg: L.join("\n"), buttons: [] };
  const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  await kvPut(env.DB, `aoff:${nonce}`, JSON.stringify(on.map((d) => ({ id: d.id, name: d.room ? `${d.name}(${d.room})` : d.name }))), 12 * 3600);
  return { msg: L.join("\n"), buttons: [[{ text: "모두 끄기", callback_data: `ao ${nonce}` }, { text: "그냥 둠", callback_data: `ax ${nonce}` }]] };
}

// 버튼: 모두 끄기
export async function allOff(env: Env, nonce: string, cancel = false): Promise<string | null> {
  const v = await kvTake(env.DB, `aoff:${nonce}`);
  if (!v) return null;
  if (cancel) return "그냥 둠";
  const list: { id: string; name: string }[] = JSON.parse(v);
  const fails: string[] = [];
  const sent: { id: string; name: string }[] = [];
  for (const d of list) {
    const job: StJob = { id: d.id, name: d.name, cap: "switch", cmd: "off", args: [] };
    const r = await stRun(env, job);
    if (r.includes("실패")) fails.push(`${d.name}(명령 실패)`);
    else sent.push(d);
  }
  // SmartThings는 기기가 오프라인이어도 명령을 받아 줌 → 몇 초 뒤 실제로 꺼졌는지 다시 읽는다
  await new Promise((res) => setTimeout(res, 5000));
  let ok = 0;
  for (const d of sent) {
    const s = await stGet(env, `/v1/devices/${d.id}/components/main/capabilities/switch/status`);
    const val = s.ok ? String(s.json?.switch?.value ?? "") : "";
    if (val === "off") {
      ok++;
      continue;
    }
    const h = await stGet(env, `/v1/devices/${d.id}/health`);
    fails.push(`${d.name}(${h.ok && h.json?.state === "OFFLINE" ? "오프라인이라 안 꺼짐" : val === "on" ? "아직 켜짐" : "확인 실패"})`);
  }
  await addEvent(env.DB, "away_off", { n: list.length, ok, fail: fails });
  return `${ok}개 꺼짐 확인${fails.length ? ` · 안 꺼짐 ${fails.length}: ${fails.join(", ")}` : ""}`;
}

// 켜진 기기 찾기. 먼저 목록 한 번에 상태까지 (includeStatus), 안 되면 기기마다 스위치 상태 조회 (최대 25개)
async function scanOn(env: Env): Promise<{ on?: Dev[]; offline?: Dev[]; err?: string; mode: string }> {
  const l = await deviceList(env);
  if (!l.items) return { err: l.err, mode: "" };
  const cand = l.items.filter(
    (d) => d.caps.includes("switch") && !NEVER_NAME.test(d.name) && !d.caps.some((c) => NEVER_CAP.test(c)) && (d.caps.some((c) => WATCH_CAP.test(c)) || WATCH_NAME.test(d.name)),
  );
  if (!cand.length) return { on: [], offline: [], mode: "none" };
  const r = await stGet(env, "/v1/devices?includeStatus=true&includeHealth=true");
  const sw = new Map<string, string>();
  const health = new Map<string, string>();
  if (r.ok)
    for (const it of r.json?.items ?? []) {
      const main = it.components?.find((c: any) => c.id === "main");
      const cap = main?.capabilities?.find((c: any) => c.id === "switch");
      const v = cap?.status?.switch?.value ?? main?.status?.switch?.switch?.value;
      if (typeof v === "string") sw.set(it.deviceId, v);
      const h = it.healthState?.state ?? it.health?.state;
      if (typeof h === "string") health.set(it.deviceId, h);
    }
  let mode = "bulk";
  if (!cand.some((d) => sw.has(d.id))) {
    mode = "each";
    for (const d of cand.slice(0, 25)) {
      const s = await stGet(env, `/v1/devices/${d.id}/components/main/capabilities/switch/status`);
      if (s.ok) sw.set(d.id, String(s.json?.switch?.value ?? ""));
    }
  }
  // 켜짐으로 나온 기기는 연결 상태도 본다: 오프라인이면 SmartThings에 남은 마지막 값일 뿐이고 끌 수도 없음
  const onList = cand.filter((d) => sw.get(d.id) === "on");
  for (const d of onList.filter((d) => !health.has(d.id)).slice(0, 10)) {
    const h = await stGet(env, `/v1/devices/${d.id}/health`);
    if (h.ok && typeof h.json?.state === "string") health.set(d.id, h.json.state);
  }
  if (health.size) mode += "+health";
  await kvPut(env.DB, "away_mode", mode, 30 * 86400);
  return {
    on: onList.filter((d) => health.get(d.id) !== "OFFLINE"),
    offline: onList.filter((d) => health.get(d.id) === "OFFLINE"),
    mode,
  };
}

// 지금 모두 외출인가 (폰 위치 기준, 30분 안에 확인한 값만)
export async function everyoneAway(env: Env): Promise<boolean> {
  const ts = Number((await kvGet(env.DB, "presence_ts")) || 0);
  const pr = await kvGet(env.DB, "presence");
  if (!pr || now() - ts > 1800) return false;
  const m: Record<string, string> = JSON.parse(pr);
  return Object.keys(m).length > 0 && Object.values(m).every((v) => v === "not present");
}
