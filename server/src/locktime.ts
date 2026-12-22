// 가상 스위치 → 문 열기 루틴 지연 재기 (읽기만 함, 명령 안 보냄)
//   도어락 이름이 들어간 스위치들이 켜진 시각과 도어락이 열린 시각을 SmartThings 기록(초 단위)으로 비교
import type { Env } from "./env";
import { deviceList, stGet } from "./st";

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
  const locks = l.items.filter((d) => d.caps.some((c) => /lock/i.test(c)) && !/kidsLock|childLock/i.test(d.caps.join(",")));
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
    L.push(`🔒 ${d.name}: ${found.length ? found.join(" / ") : "잠금 값 없음"}`);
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
  L.push("※ 문이 이미 열린(unlocked) 상태면 열림 시각이 안 바뀌어요. 먼저 잠근 뒤 스위치를 켜고, 문이 열리면 /locktime");
  return L.join("\n");
}
