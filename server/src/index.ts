// DoorKey 텔레그램 집사 봇 — Cloudflare Worker 입구
//   POST /tg            텔레그램 webhook
//   GET  /setup?k=..    텔레그램 webhook 등록 (최초 1회)
//   POST /ntfy/<경로>   ESP 일반 알림 (ntfy 형식)
//   POST /ntfy          ESP 귀가 평가 알림 (ntfy JSON 형식)
//   POST /trace         ESP 귀가 기록 (Apps Script 규약)
//   GET  /cmd/<경로>/json ESP 명령 읽기 (ntfy poll 형식, ESP 명령 토픽 주소를 여기로)
//   GET  /st/login?k=.. SmartThings 로그인 (봇 전용 OAuth 앱)
//   GET  /st/callback   SmartThings 로그인 뒤 돌아오는 곳
//   GET  /health        살아 있음
import { type Env, text } from "./env";
import { ensureMenu, handleTelegram, handleSetup } from "./bot";
import { handleCmdPoll, handleNtfyJson, handleNtfyText } from "./ntfy";
import { handleTrace } from "./trace";
import { handleStCallback, handleStLogin } from "./st";
import { buildReport } from "./report";
import { broadcast } from "./telegram";
import { cleanup, kvPut } from "./store";
import { laundryTick } from "./laundry";
import { morningTick } from "./briefing";
import { schedTick } from "./sched";
import { awayTick } from "./away";
import { airTick } from "./air";
import { budgetTick } from "./budget";
import { doorWatchTick } from "./doorwatch";
import { driveTick } from "./drive";
import { upgradeHeat } from "./heat";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (req.method === "POST") {
        if (path === "/tg") return await handleTelegram(env, req, ctx);
        if (path === "/ntfy") return await handleNtfyJson(env, req, ctx);
        if (path.startsWith("/ntfy/")) return await handleNtfyText(env, req, decodeURIComponent(path.slice(6)), ctx);
        if (path === "/trace") return await handleTrace(env, req, url);
      } else if (req.method === "GET") {
        if (path === "/setup") return await handleSetup(env, url);
        if (path === "/health") return text("ok");
        const cm = /^\/cmd\/([^/]+)\/json$/.exec(path);
        if (cm) return await handleCmdPoll(env, req, decodeURIComponent(cm[1]), url);
        if (path === "/st/login") return await handleStLogin(env, url);
        if (path === "/st/callback") return await handleStCallback(env, url);
      }
    } catch (e) {
      console.log(`${req.method} ${path} 오류: ${e}`);
      return text("error", 500);
    }
    return text("not found", 404);
  },

  async scheduled(ev: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    await kvPut(env.DB, ev.cron === "*/1 * * * *" ? "door_cron_last" : ev.cron === "*/2 * * * *" ? "drive_cron_last" : "cron_last", JSON.stringify({ ts: Math.floor(Date.now() / 1000), cron: ev.cron }), 86400).catch(() => {});
    if (ev.cron === "* * * * *") {
      // 텔레그램 명령 메뉴가 코드와 다르면 다시 등록 (배포 뒤 1번)
      ctx.waitUntil(ensureMenu(env).catch((e) => console.log(`메뉴 등록 오류: ${e}`)));
      // 세탁 알림: SmartThings 로그인돼 있을 때만 (기기마다 다음 조회 시각이 돼야 실제로 조회)
      if (env.ST_CLIENT_ID) {
        ctx.waitUntil(laundryTick(env).catch((e) => console.log(`세탁 확인 오류: ${e}`)));
        ctx.waitUntil(morningTick(env).catch((e) => console.log(`아침 브리핑 오류: ${e}`)));
        ctx.waitUntil(schedTick(env).catch((e) => console.log(`예약 실행 오류: ${e}`)));
        // 공기 알림은 외출 여부를 보므로 폰 위치 확인 뒤에
        ctx.waitUntil(
          (async () => {
            await awayTick(env).catch((e) => console.log(`외출 점검 오류: ${e}`));
            await airTick(env).catch((e) => console.log(`실내 공기 오류: ${e}`));
          })(),
        );
        ctx.waitUntil(budgetTick(env).catch((e) => console.log(`호출 한도 확인 오류: ${e}`)));
      }
      return;
    }
    // 현관문 알림은 따로 실행 (무료 요금제는 실행 1번에 D1 조회 50번까지라 위 작업들과 나눔)
    if (ev.cron === "*/1 * * * *") {
      if (env.ST_CLIENT_ID) ctx.waitUntil(doorWatchTick(env).catch((e) => console.log(`현관문 확인 오류: ${e}`)));
      return;
    }
    // Drive 기록(봇이 본 현관문 기록)도 D1 조회 한도 때문에 따로
    if (ev.cron === "*/2 * * * *") {
      ctx.waitUntil(driveTick(env).catch((e) => console.log(`Drive 기록 오류: ${e}`)));
      if (env.ST_CLIENT_ID) ctx.waitUntil(upgradeHeat(env).catch((e) => console.log(`히터 자동화 갱신 오류: ${e}`)));
      return;
    }
    if (ev.cron === "0 0 * * MON") {
      ctx.waitUntil(
        (async () => {
          await broadcast(env, "주간 " + (await buildReport(env.DB, 7)), undefined, true);
          await cleanup(env.DB);
        })(),
      );
    }
  },
};
