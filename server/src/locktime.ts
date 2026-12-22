// 가상 스위치 → 문 열기 루틴 지연 재기 (읽기만 함, 명령 안 보냄)
//   도어락 이름이 들어간 스위치들이 켜진 시각과 도어락이 열린 시각을 SmartThings 기록(초 단위)으로 비교
import type { Env } from "./env";
import { deviceList, stGet, type Dev } from "./st";

const t3 = (iso: string) => {
  const t = Date.parse(iso);
  if (isNaN(t)) return "?";
  const d = new Date(t + 9 * 3600e3);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)}`;
};

export async function buildLockTime(env: Env): Promise<string> {
  const l = await deviceList(env);
  if (!l.items) return `기기 목록 실패 — ${l.err}`;
  // 도어락은 표준 lock이 아닌 제조사 기능일 수 있어서, 잠금 기능이 있는 기기의 전체 상태에서 'lock' 이름의 값을 찾는다
  // 가전에도 'lock' 이름 기능(버튼 잠금 등)이 있어서, 도어락 이름이거나 잠금 상태 기능이 있는 기기만
  const isAppliance = (c: string) => /airConditioner|washer|dryer|refrigeration|oven|dishwasher|steamCloset|robotCleaner|tv/i.test(c);
  const locks = l.items.filter(
    (d) => !d.caps.some(isAppliance) && (d.caps.some((c) => c === "lock" || /lockstate/i.test(c)) || (/우리집|도어락|현관/.test(d.name) && d.caps.some((c) => /lock/i.test(c)))),
  );
  const sws = l.items.filter((d) => /도어락|현관/.test(d.name) && d.caps.includes("switch") && !locks.includes(d));
  if (!locks.length) return "잠금 기기를 못 찾았어요";
  const L: string[] = [];
  let lockAt = NaN;
  for (const d of locks) {
    const r = await stGet(env, `/v1/devices/${d.id}/status`);
    if (!r.ok) {
      L.push(`🔒 ${d.name}: 조회 실패 ${r.err ?? ""}`);
      continue;
    }
    const found: string[] = [];
    for (const [cap, attrs] of Object.entries<any>(r.json?.components?.main ?? {})) {
      if (!/lock/i.test(cap)) continue;
      for (const [attr, v] of Object.entries<any>(attrs)) {
        if (!/lock/i.test(attr) || v?.value == null || typeof v.value === "object") continue;
        found.push(`${cap}.${attr}=${v.value} · ${t3(v.timestamp)}`);
        if (/unlock/i.test(String(v.value)) && v.timestamp) lockAt = Math.max(isNaN(lockAt) ? 0 : lockAt, Date.parse(v.timestamp));
      }
    }
    if (found.length) L.push(`🔒 ${d.name}: ${found.join(" / ")}`);
  }
  for (const d of sws) {
    const r = await stGet(env, `/v1/devices/${d.id}/components/main/capabilities/switch/status`);
    const v = r.json?.switch;
    if (!r.ok || !v) {
      L.push(`🔘 ${d.name}: 조회 실패 ${r.err ?? ""}`);
      continue;
    }
    const at = Date.parse(v.timestamp);
    const diff = !isNaN(lockAt) && !isNaN(at) && v.value === "on" ? (lockAt - at) / 1000 : NaN;
    L.push(`🔘 ${d.name}: ${v.value} · ${t3(v.timestamp)}${!isNaN(diff) && diff >= 0 && diff < 120 ? ` → 열림까지 ${diff.toFixed(1)}초` : ""}`);
  }
  // 기기 활동 기록: 스위치가 켜졌다 금방 꺼져도 켜진 시각이 남음
  const h = await historyPairs(env, locks, sws);
  L.push(h);
  return L.join("\n");
}

type Hist = { epoch: number; dev: string; cap: string; attr: string; value: string };

async function history(env: Env, d: { id: string; name: string }, locationId: string): Promise<Hist[] | string> {
  const q = `locationId=${locationId}&deviceId=${d.id}&limit=40`;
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

async function historyPairs(env: Env, locks: Dev[], sws: Dev[]): Promise<string> {
  const ls = await stGet(env, "/v1/locations");
  const loc = ls.json?.items?.[0]?.locationId;
  if (!loc) return "활동 기록: 위치를 못 읽음";
  const ons: Hist[] = [];
  const unl: Hist[] = [];
  for (const d of sws) {
    const h = await history(env, d, loc);
    if (typeof h === "string") return `활동 기록: ${h}`;
    ons.push(...h.filter((x) => x.attr === "switch" && x.value === "on"));
  }
  const raw: Hist[] = [];
  for (const d of locks) {
    const h = await history(env, d, loc);
    if (typeof h === "string") return `활동 기록: ${h}`;
    raw.push(...h);
    unl.push(...h.filter((x) => /lock/i.test(x.attr) && /unlock/i.test(x.value)));
  }
  const day = Date.now() - 3 * 86400e3;
  const pairs: string[] = [];
  for (const on of ons.filter((x) => x.epoch > day).sort((a, b) => b.epoch - a.epoch).slice(0, 5)) {
    const u = unl.filter((x) => x.epoch >= on.epoch && x.epoch - on.epoch < 60_000).sort((a, b) => a.epoch - b.epoch)[0];
    pairs.push(`- ${on.dev} 켜짐 ${t3(new Date(on.epoch).toISOString())}${u ? ` → ${u.dev} 열림 ${t3(new Date(u.epoch).toISOString()).slice(6)} (${((u.epoch - on.epoch) / 1000).toFixed(1)}초)` : " → 1분 안에 열림 기록 없음"}`);
  }
  const lockLog = raw
    .sort((a, b) => b.epoch - a.epoch)
    .slice(0, 8)
    .map((x) => `- ${t3(new Date(x.epoch).toISOString())} ${x.dev} ${x.attr}=${x.value.slice(0, 30)}`);
  return [
    pairs.length ? `활동 기록 (최근 3일, 스위치 켜짐 → 열림)\n${pairs.join("\n")}` : `활동 기록: 최근 3일 스위치 켜짐 없음`,
    `도어락 기록 (최근 ${lockLog.length}건, 값이 바뀔 때만 남음)\n${lockLog.join("\n") || "- 없음"}`,
  ].join("\n");
}
