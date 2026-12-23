// /lockinfo: 도어락 기기가 어떻게 붙어 있는지, '도어락 스위치'를 쓰는 규칙이 있는지 (읽기만 함)
//   기기 연결 방식(Zigbee·Z-Wave·Matter·클라우드 연동·가상), 실행 위치(허브 안/클라우드),
//   규칙(Rules API)의 실행 위치. 결과는 텔레그램으로만 보낸다 (로그에 남기지 않음)
import { type Env } from "./env";
import { isAppliance } from "./door";
import { deviceList, stGet } from "./st";

const KIND: Record<string, string> = {
  ZIGBEE: "Zigbee (허브에 직접 붙음)",
  ZWAVE: "Z-Wave (허브에 직접 붙음)",
  MATTER: "Matter",
  LAN: "같은 Wi-Fi(LAN, 허브 경유)",
  VIRTUAL: "가상 기기",
  VIPER: "클라우드 연동 (제조사 서버 ↔ SmartThings 서버)",
  ENDPOINT_APP: "클라우드 연동 앱(SmartApp)",
  MQTT: "Samsung 직접 연결(Wi-Fi)",
  OCF: "Samsung 직접 연결(Wi-Fi)",
  HUB: "허브",
};

function kind(d: any): string {
  const t = String(d.type ?? "?");
  const parts = [KIND[t] ?? t];
  const sub = d[t.toLowerCase()] ?? d.virtual ?? d.viper ?? {};
  if (sub.hubId) parts.push("허브 있음");
  if (sub.driverId) parts.push("Edge 드라이버");
  if (sub.manufacturerName || sub.modelName) parts.push(`${sub.manufacturerName ?? ""} ${sub.modelName ?? ""}`.trim());
  if (d.deviceManufacturerCode) parts.push(d.deviceManufacturerCode);
  if (d.parentDeviceId) parts.push("다른 기기의 하위 기기");
  return parts.join(" · ");
}

const ctx = (v: any) => (v === "LOCAL" ? "허브 안(로컬)" : v === "CLOUD" ? "클라우드" : v ? String(v) : "표시 없음");

export async function buildLockInfo(env: Env): Promise<string> {
  const list = await deviceList(env, true);
  if (!list.items) return `기기 목록 조회 실패 — ${list.err}`;
  const locks = list.items.filter((d) => /도어락|현관|우리집|lock/i.test(d.name) && !isAppliance(d));
  const L: string[] = ["🔐 도어락 기기 연결 방식 (읽기만 함)"];
  const ids = new Set<string>();
  const locIds = new Set<string>();
  for (const d of locks) {
    const r = await stGet(env, `/v1/devices/${d.id}`);
    if (!r.ok) {
      L.push(`- ${d.name}: 조회 실패 ${r.err}`);
      continue;
    }
    const j = r.json ?? {};
    ids.add(d.id);
    if (j.locationId) locIds.add(j.locationId);
    L.push(`- ${d.name}: ${kind(j)} · 실행 ${ctx(j.executionContext)}${j.createTime ? ` · 등록 ${String(j.createTime).slice(0, 10)}` : ""}`);
  }

  L.push("", "⚙️ 이 기기들을 쓰는 규칙 (Rules API)");
  let found = 0;
  let total = 0;
  for (const loc of locIds) {
    const r = await stGet(env, `/v1/rules?locationId=${loc}`);
    if (!r.ok) {
      L.push(`- 규칙 조회 실패 ${r.err}${r.status === 403 ? " (r:rules:* 권한으로 /st/login 다시)" : ""}`);
      continue;
    }
    const items: any[] = r.json?.items ?? [];
    total += items.length;
    for (const x of items) {
      const s = JSON.stringify(x.actions ?? x);
      const hit = [...ids].filter((id) => s.includes(id));
      if (!hit.length) continue;
      found++;
      const names = locks.filter((d) => hit.includes(d.id)).map((d) => d.name).join(", ");
      L.push(`- ${x.name ?? "(이름 없음)"} · 실행 ${x.executionLocation === "Local" ? "허브 안(로컬)" : x.executionLocation === "Cloud" ? "클라우드" : (x.executionLocation ?? "표시 없음")} · ${x.status ?? ""} · 쓰는 기기: ${names}`);
    }
  }
  if (!found) L.push(`- 없음 (봇이 볼 수 있는 규칙 ${total}개 중)`);
  L.push(
    "",
    "※ SmartThings Rules API는 이 봇(같은 앱 권한)으로 만든 규칙만 보여 줘요. SmartThings 앱이나 다른 연동 앱에서 만든 루틴·규칙은 여기 안 나와요.",
  );
  return L.join("\n").slice(0, 3800);
}
