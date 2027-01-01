// 문 열림 지연 재기 (읽기만 함, 명령 안 보냄): 현관문 열림 센서가 열린 시각을 기준으로 한다
//   1) 도어락 가상 스위치 켜짐 → 현관문 열림
//   2) ESP 귀가 감지 → 열기 신호 → 현관문 열림
import { type Env, kst } from "./env";
import { describeDoor, doorOpens, findDoorSensor, history, isAppliance, type DoorArrival, type Hist } from "./door";
import { deviceList, stGet } from "./st";
import { kvGet, lastEvents } from "./store";

const t3 = (t: number) => {
  if (isNaN(t)) return "?";
  const d = new Date(t + 9 * 3600e3);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)}`;
};

const PAIR_MS = 120_000; // 스위치를 켠 뒤 이 안에 열린 것만 짝으로 본다

export async function buildLockTime(env: Env): Promise<string> {
  const sensor = await findDoorSensor(env);
  if (typeof sensor === "string") return sensor;
  const L: string[] = [];

  const st = await stGet(env, `/v1/devices/${sensor.id}/components/main/capabilities/contactSensor/status`);
  const c = st.json?.contact;
  L.push(
    c?.value
      ? `🚪 ${sensor.name}: 지금 ${c.value === "open" ? "열림" : "닫힘"} (${t3(Date.parse(c.timestamp))}부터)`
      : `🚪 ${sensor.name}: 조회 실패 ${st.err ?? "값 없음"}`,
  );

  const opens = await doorOpens(env, sensor);
  if (typeof opens === "string") L.push(opens);
  else {
    // 스위치는 켜졌다 금방 꺼지므로 활동 기록에서 켜진 시각을 찾는다
    const items = (await deviceList(env)).items ?? [];
    const ons: Hist[] = [];
    for (const d of items.filter((d) => /도어락|현관/.test(d.name) && d.caps.includes("switch") && !isAppliance(d))) {
      const h = await history(env, d);
      if (typeof h === "string") L.push(h);
      else ons.push(...h.filter((x) => x.attr === "switch" && x.value === "on"));
    }
    const day = Date.now() - 3 * 86400e3;
    const pairs = ons
      .filter((x) => x.epoch > day)
      .sort((a, b) => b.epoch - a.epoch)
      .slice(0, 5)
      .map((on) => {
        const o = opens.find((t) => t >= on.epoch && t - on.epoch < PAIR_MS);
        return `- ${on.dev} ${t3(on.epoch)} → ${o ? `${((o - on.epoch) / 1000).toFixed(1)}초 뒤 문 열림` : "2분 안에 문 안 열림"}`;
      });
    L.push(pairs.length ? `스위치 켜짐 → 문 열림 (최근 3일)\n${pairs.join("\n")}` : "최근 3일 스위치 켜짐 없음");
    L.push(`문 열린 시각 (최근)\n${opens.slice(-5).reverse().map((t) => `- ${t3(t)}`).join("\n") || "- 없음"}`);
  }

  const arr = await lastEvents(env.DB, ["door"], 5);
  if (arr.length)
    L.push(
      `귀가 감지 기준 (최근 ${arr.length}건)\n${arr
        .map((e) => {
          const a = e.data as DoorArrival;
          return `- ${kst(Number(a.ep.split("-")[0]))} ${a.respMs != null ? `열기 신호 ${(a.respMs / 1000).toFixed(1)}초 · ` : ""}${describeDoor(a)}`;
        })
        .join("\n")}`,
    );
  L.push("※ 센서는 문짝이 열린 순간을 재요. 도어락이 풀린 뒤 사람이 문을 당기기까지의 시간도 들어가요");
  // 이 기록은 Drive의 귀가 기록 파일에도 자동으로 들어간다 (drive.ts)
  if (env.APPS_SCRIPT_URL) {
    const d = JSON.parse((await kvGet(env.DB, "drv_last")) || "null");
    const q = JSON.parse((await kvGet(env.DB, "drv_q")) || "[]");
    L.push(`📁 Drive 기록: ${d ? `${kst(d.ts)}에 마지막 저장` : "아직 저장 전"}${q.length ? ` · 대기 ${q.length}줄` : ""} (doorkey-날짜.jsonl, "src":"bot" 줄)`);
  }
  return L.join("\n");
}
