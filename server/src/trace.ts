// ESP 귀가 기록 받기: tools/apps-script/Code.gs 와 같은 규약
//   POST /trace?d=YYYYMMDD&off=<바이트>&k=<비밀값>, 본문 = JSON Lines 조각
//   응답 "ok <크기>" / "need <크기>"
// APPS_SCRIPT_URL이 있으면 조각을 그대로 넘기고 그 응답을 ESP에 돌려준다 (Drive가 기준, 지금과 똑같이 쌓임).
// 없으면 Worker가 날짜별 받은 크기를 직접 관리한다.
import { type Env, fixUrl, now, safeEqual, text } from "./env";
import { addEvents, kvGet, kvPut, setTraceSize, traceSize, tryLock, unlock, type EventRow } from "./store";
import { MUTEX, getExtra } from "./drive";
import { espSeen } from "./ntfy";

// 리포트·상태에 쓰는 것만 D1에 둔다 (나머지는 Drive 원본에만)
const KEEP = new Set([
  "arrive", "away", "unlock", "boot", "heap_reboot", "label", "stale", "beacon_stale", "tag_reject", "stblock", "stcalls",
]);
// 큰 필드는 D1에 안 넣음
const DROP = ["curve", "c0", "params", "lock"];

export async function handleTrace(env: Env, req: Request, url: URL): Promise<Response> {
  const res = await traceInner(env, req, url);
  // 진단용: 마지막 업로드 결과 (응답 코드·내용만, 비밀값 없음)
  const body = await res.clone().text();
  await kvPut(env.DB, "trace_last", JSON.stringify({ ts: now(), status: res.status, reply: body.slice(0, 80), d: url.searchParams.get("d"), off: url.searchParams.get("off") }));
  return res;
}

async function traceInner(env: Env, req: Request, url: URL): Promise<Response> {
  const p = url.searchParams;
  if (env.TRACE_KEY && !safeEqual(p.get("k"), env.TRACE_KEY)) return text("err key");
  const d = p.get("d") || "";
  if (!/^\d{8}$/.test(d)) return text("err d");
  const off = parseInt(p.get("off") || "0", 10);
  if (!Number.isFinite(off) || off < 0) return text("err off");
  const body = new Uint8Array(await req.arrayBuffer());
  const len = body.length;

  let reply: string;
  let accepted: boolean; // 이 조각이 기록으로 받아들여졌는가 (이미 받은 것 포함)
  if (env.APPS_SCRIPT_URL) {
    // 봇이 같은 파일에 기록을 쓰는 중이면 기다리게 한다 (ESP는 실패로 보고 잠시 뒤 다시 올림)
    if (!(await tryLock(env.DB, MUTEX, 90))) return text("busy", 503);
    try {
      // 같은 파일에 봇이 넣은 바이트만큼 위치를 옮겨 Apps Script와 주고받는다 (drive.ts)
      const extra = await getExtra(env, d);
      const fwd = new URL(fixUrl(env.APPS_SCRIPT_URL));
      fwd.searchParams.set("d", d);
      fwd.searchParams.set("off", String(off + extra));
      const k = p.get("k");
      if (k) {
        fwd.searchParams.set("k", k);
        if ((await kvGet(env.DB, "drv_k")) !== k) await kvPut(env.DB, "drv_k", k);
      }
      let r: Response;
      try {
        // Apps Script는 302로 결과 주소를 준다. fetch가 GET으로 따라간다 (ESP와 같은 동작)
        r = await fetch(fwd.toString(), { method: "POST", body, redirect: "follow" });
      } catch (e) {
        return text(`upstream error ${e}`, 502);
      }
      if (r.status !== 200) return text(`upstream HTTP ${r.status}`, 502);
      reply = (await r.text()).trim();
      const m = /^(ok|need) (\d+)$/.exec(reply);
      if (m) reply = `${m[1]} ${Math.max(0, parseInt(m[2], 10) - extra)}`;
      accepted = !!m && m[1] === "ok" && parseInt(m[2], 10) - extra >= off + len;
    } finally {
      await unlock(env.DB, MUTEX);
    }
  } else {
    const size = await traceSize(env.DB, d);
    if (off + len <= size) {
      reply = `ok ${size}`;
      accepted = true;
    } else if (off !== size) {
      return text(`need ${size}`);
    } else {
      await setTraceSize(env.DB, d, size + len);
      reply = `ok ${size + len}`;
      accepted = true;
    }
  }

  // 같은 조각이 다시 와도 (boot, n)이 같아 두 번 저장되지 않는다
  if (accepted) await addEvents(env.DB, extract(new TextDecoder().decode(body)));
  await espSeen(env.DB, "기록 업로드");
  return text(reply);
}

export function extract(chunk: string): EventRow[] {
  const rows: EventRow[] = [];
  for (const line of chunk.split("\n")) {
    const s = line.trim();
    if (!s || s[0] !== "{") continue;
    let o: any;
    try {
      o = JSON.parse(s);
    } catch {
      continue;
    }
    if (!o || !KEEP.has(o.ev)) continue;
    for (const k of DROP) delete o[k];
    rows.push({
      ts: Number(o.ts) || 0,
      ev: String(o.ev),
      who: o.who != null ? String(o.who) : null,
      boot: o.boot != null ? String(o.boot) : null,
      n: Number.isFinite(o.n) ? o.n : null,
      data: JSON.stringify(o),
    });
  }
  return rows;
}
