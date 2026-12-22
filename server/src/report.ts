// 귀가 기록 요약 (주간 리포트·/report). 숫자는 코드가 계산한다
import { kst, kstHour, now } from "./env";
import { eventsSince, kvGet, lastEvents, type StoredEvent } from "./store";
import { KIND_KO } from "./ntfy";

const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sec = (ms: number) => (ms / 1000).toFixed(1);

const OUTCOME_KO: Record<string, string> = {
  short: "외출이 짧음",
  replay: "재생 방지",
  auto_off: "자동 열기 꺼짐",
  hours: "허용 시간대 아님",
  st_wait: "ST 위치가 '집'으로 안 바뀜",
  cooldown: "같이 들어옴",
  boot_home: "부팅 직후",
};

export async function buildReport(db: D1Database, days: number): Promise<string> {
  const to = now();
  const from = to - days * 86400;
  const evs = await eventsSince(db, from, [
    "arrive", "label", "boot", "heap_reboot", "stale", "beacon_stale", "tag_reject", "stblock", "stcalls",
    "laundry", "away_check", "away_off", "st_cmd", "air", "air_alert", "scene_run",
  ]);
  const by = (ev: string) => evs.filter((e) => e.ev === ev);

  // 실제 귀가 = 외출 상태에서 돌아온 것 (집 안에서 신호만 끊겼다 잡힌 것은 뺌)
  const arr = by("arrive").filter((e) => e.data.from === "away");
  const opened = arr.filter((e) => e.data.opened);
  const failed = opened.filter((e) => {
    const c = e.data.unlock?.code;
    return !(c >= 200 && c < 300);
  });
  const notOpened = arr.filter((e) => !e.data.opened);
  const why = new Map<string, number>();
  for (const e of notOpened) {
    const k = OUTCOME_KO[e.data.outcome] ?? e.data.outcome ?? "?";
    why.set(k, (why.get(k) ?? 0) + 1);
  }
  const resp = median(opened.map((e) => e.data.unlock?.respDt).filter((v): v is number => typeof v === "number" && v >= 0));
  // +: 현관에 가장 가까워지기 전에 열림 (일찍), -: 지나간 뒤 (늦게)
  const lead = median(
    opened
      .map((e) => (typeof e.data.lockToPeak === "number" ? e.data.lockToPeak : e.data.openToPeak))
      .filter((v): v is number => typeof v === "number"),
  );
  const labels = new Map<string, number>();
  for (const e of by("label")) labels.set(e.data.kind, (labels.get(e.data.kind) ?? 0) + 1);
  const hours = new Map<number, number>();
  for (const e of arr) if (e.ts) hours.set(kstHour(e.ts), (hours.get(kstHour(e.ts)) ?? 0) + 1);
  const topHours = [...hours.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);

  const L: string[] = [];
  L.push(`귀가 기록 (${kst(from).split(" ")[0]}~${kst(to).split(" ")[0]}, ${days}일)`);
  if (!arr.length) {
    L.push("- 귀가 기록 없음 (기록 URL을 Worker로 바꿨는지, 외출 중이라 업로드가 미뤄졌는지 확인)");
  } else {
    L.push(`- 귀가 ${arr.length}회 · 자동 열림 ${opened.length} · 열기 실패 ${failed.length} · 안 열어줌 ${notOpened.length}`);
    if (why.size) L.push(`  안 열어준 이유: ${[...why.entries()].map(([k, n]) => `${k} ${n}`).join(", ")}`);
    if (resp != null) {
      let s = `- 감지→열림 중앙 ${sec(resp)}초`;
      if (lead != null) s += ` · 현관 도착보다 ${sec(Math.abs(lead))}초 ${lead >= 0 ? "일찍" : "늦게"}`;
      L.push(s);
    }
    // 열림 시점 분포: 현관 도착(RSSI 최고점)보다 5초 넘게 일찍 / ±5초 / 5초 넘게 늦게
    const leads = opened.map((e) => (typeof e.data.lockToPeak === "number" ? e.data.lockToPeak : e.data.openToPeak)).filter((v): v is number => typeof v === "number");
    if (leads.length) {
      const early = leads.filter((v) => v > 5000).length;
      const late = leads.filter((v) => v < -5000).length;
      L.push(`  열린 시점: 5초 넘게 일찍 ${early} · 제때 ${leads.length - early - late} · 5초 넘게 늦게 ${late}${early >= 3 && early > leads.length / 2 ? " → 엘리베이터 조기 열림 의심 (문 열기 지연 검토)" : ""}`);
    }
    if (topHours.length) L.push(`- 많이 온 시간: ${topHours.map(([h, n]) => `${h}시 ${n}회`).join(", ")}`);
  }
  if (labels.size)
    L.push(`- 평가: ${[...labels.entries()].map(([k, n]) => `${KIND_KO[k] ?? k} ${n}`).join(" · ")}`);
  const inc: string[] = [];
  const cnt = (ev: string, ko: string) => {
    const n = by(ev).length;
    if (n) inc.push(`${ko} ${n}`);
  };
  cnt("boot", "재부팅");
  cnt("heap_reboot", "메모리 재부팅");
  cnt("stale", "위치 조회 안 됨");
  cnt("beacon_stale", "비컨 멈춤");
  cnt("tag_reject", "시간 코드 거부");
  cnt("stblock", "ST 한도");
  if (inc.length) L.push(`- 장애: ${inc.join(" · ")}`);
  // 펌웨어 1.0.18부터 calls에 전날 호출 수 (이전 버전은 값이 순번에 덮여 없음)
  const calls = by("stcalls").map((e) => Number(e.data.calls)).filter((n) => n > 0);
  if (calls.length) L.push(`- ESP SmartThings 호출 하루 평균 ${Math.round(calls.reduce((a, b) => a + b, 0) / calls.length).toLocaleString("en-US")}회 (${calls.length}일)`);
  // 집 상태
  const done = by("laundry").filter((e) => e.data.ev === "done");
  if (done.length) {
    const per = new Map<string, number>();
    for (const e of done) per.set(e.data.name, (per.get(e.data.name) ?? 0) + 1);
    L.push(`- 세탁 완료: ${[...per.entries()].map(([k, n]) => `${k} ${n}회`).join(", ")}`);
  }
  const aw = by("away_check").filter((e) => Array.isArray(e.data.on) && e.data.on.length);
  if (aw.length) L.push(`- 외출 때 켜져 있던 날 ${aw.length}회 · 봇으로 끔 ${by("away_off").length}회`);
  const sch = by("st_cmd").filter((e) => e.data.via === "sched").length;
  if (sch) L.push(`- 예약 실행 ${sch}건`);
  const co2 = by("air").map((e) => e.data.co2).filter((v): v is number => typeof v === "number");
  if (co2.length) L.push(`- 실내 CO₂ 평균 ${Math.round(co2.reduce((a, b) => a + b, 0) / co2.length)}ppm · 최고 ${Math.round(Math.max(...co2))} · 공기 알림 ${by("air_alert").length}회`);
  if (failed.length) {
    L.push("열기 실패:");
    for (const e of failed.slice(-5)) L.push(`  ${kst(e.ts)} ${e.who ?? ""} HTTP ${e.data.unlock?.code ?? "응답 없음"}`);
  }
  return L.join("\n");
}

// 사람별 마지막 귀가·외출로 지금 상태 추정 (기록 업로드가 늦을 수 있음)
export async function buildStatus(db: D1Database): Promise<string> {
  const evs = await lastEvents(db, ["arrive", "away", "boot", "arrive_rt"], 60);
  const L: string[] = [];
  // 1) SmartThings 폰 위치 (봇이 10분마다 직접 확인 — 가장 최신). ESP 귀가 기록은 외출 중엔 업로드가 미뤄져 늦음
  const pr = await kvGet(db, "presence");
  const prTs = Number((await kvGet(db, "presence_ts")) || 0);
  if (pr) {
    const m: Record<string, string> = JSON.parse(pr);
    const names = Object.keys(m);
    const home = names.filter((n) => m[n] === "present");
    L.push(`폰 위치 (SmartThings, ${prTs ? kst(prTs) : "?"} 확인): ${home.length ? `집 ${home.join(", ")}` : "모두 외출"}${home.length && home.length < names.length ? ` · 외출 ${names.filter((n) => m[n] !== "present").join(", ")}` : ""}`);
    L.push("ESP 귀가 기록 (외출 기록은 귀가 뒤에 늦게 올라옴 — 지금 집에 있는지는 위 폰 위치를 따를 것):");
  }
  const people = new Map<string, StoredEvent>();
  for (const e of evs) {
    if (!e.who) continue;
    if (e.ev === "arrive" && e.data.from !== "away") continue;
    if (e.ev !== "arrive" && e.ev !== "away") continue;
    if (!people.has(e.who)) people.set(e.who, e);
  }
  if (people.size) {
    for (const [who, e] of people) {
      L.push(e.ev === "away" ? `- ${who}: 외출 (${kst(e.ts)}부터)` : `- ${who}: 집 (${kst(e.ts)} 귀가${e.data.opened ? ", 자동 열림" : ""})`);
    }
  } else {
    L.push("- 사람별 기록 없음");
  }
  const rt = evs.find((e) => e.ev === "arrive_rt");
  if (rt) L.push(`- 마지막 귀가 알림: ${kst(rt.ts)}`);
  const boot = evs.find((e) => e.ev === "boot");
  if (boot) L.push(`- ESP 마지막 부팅: ${kst(boot.ts)} (v${boot.data.fw ?? "?"})`);
  L.push("기록은 외출 중엔 미뤄 올라와서 몇 분~십여 분 늦을 수 있어요. ESP에 바로 물으려면 /esp status");
  return L.join("\n");
}

// /esp status 즉시 답: 봇이 알고 있는 ESP 마지막 소식
export async function buildEspStatus(db: D1Database, seen: any, status: any): Promise<string> {
  const L: string[] = [];
  const ago = (ts: number) => {
    const m = Math.round((now() - ts) / 60);
    return m < 1 ? "방금" : m < 60 ? `${m}분 전` : m < 48 * 60 ? `${Math.round(m / 60)}시간 전` : `${Math.round(m / 1440)}일 전`;
  };
  L.push(seen?.ts ? `- 마지막 소식: ${ago(seen.ts)} (${seen.via})` : "- 마지막 소식: 아직 없음");
  if (status?.ts) L.push(`- 마지막 상태 답 (${ago(status.ts)}): ${status.msg}`);
  const boot = (await lastEvents(db, ["boot"], 1))[0];
  if (boot) L.push(`- 마지막 부팅: ${kst(boot.ts)} (v${boot.data.fw ?? "?"})`);
  return L.join("\n");
}
