// 가짜 DoorKey: WebPage.h의 화면을 그대로 띄우고 /api 응답을 흉내 낸다. 값은 모두 지어낸 것
import http from "node:http";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../firmware/DoorKey/WebPage.h", import.meta.url), "utf8");
export const page = src.slice(src.indexOf('R"HTML(') + 7, src.lastIndexOf(')HTML"'));

const UUID = "00000000-0000-4000-8000-00000000000";
const spark = Array.from({ length: 60 }, (_, i) => (i % 3 ? -127 : -62 - (i % 9)));
const dev = (slot, name, o = {}) => ({
  slot, name, enabled: true, irk: "0".repeat(31) + slot, idAddr: `00:00:00:00:00:0${slot}`, st: "home", stFor: 8040, seenAgo: 3, rssi: -61, ema: -63,
  itv: 1200, maxGap: 48, exitPeak: -70, addr: "", event: "감지됨 (-61 dBm)", presId: UUID + slot, chk: "", tagRej: 0, stWait: false,
  pres: { val: 1, since: 1798000000, ok: 1200, try: 1200, code: 200, err: "", run: 0 }, spark, ...o,
});
export function state() {
  return {
    status: {
      now: 1798120000, uptime: 34000, fw: "1.0.22", ap: false, ip: "192.168.0.10", ssid: "MyWiFi", rssi: -55, heap: 120000, minHeap: 60000, maxBlk: 50000, psram: 8000000,
      auto: true, defaultPass: false, logId: 3, params: { arriveRssi: -90, exitRssi: -65 },
      ble: { scanning: true, adv: 12345, rpa: 4000, hit: 3000, drop: 0, rate: 12, app: { ago: 5, rssi: -60, slot: 0, name: "폰 A", tag: 1 } },
      enroll: { st: "idle", name: "", msg: "", left: 0 },
      devices: [dev(0, "폰 A", { bkey: "a".repeat(32) }), dev(1, "폰 B", { st: "away", seenAgo: 5400, stFor: 5100, exitPeak: -60, pres: { val: 0, since: 1798110000, ok: 900, try: 900, code: 200, err: "", run: 2 } })],
      st: {
        hasToken: true, broken: false, expIn: 60000, refAgo: 3000, refCode: 200, warm: true, warmN: 4, warmLife: 300, tls: 700, err: "", tlsPin: true, tlsInsecure: false, tlsFailed: false,
        cmd: { code: 200, http: 1650, total: 1900, ago: 7200, who: "폰 A", body: "{}" }, check: { code: 0, ago: -1, body: "" },
        calls: { today: 67, yday: 81, block: 0, blockCode: 0, blockMsg: "" }, hb: { on: true, ago: 60, code: 200, fails: 0 },
        ntfyCmd: { on: true, ago: 7, code: 200, last: "새 메시지 없음" },
        trace: { mounted: true, on: true, files: 11, usedKB: 640, totalKB: 9900, pending: 512, lines: 90, dropped: 0, ago: 500, code: 200, msg: "OK" },
      },
      upd: { st: "latest", latest: "1.0.22", notes: "", checkedAgo: 1500, progress: 0, err: "", verifying: false, rolled: "" },
    },
    config: {
      params: { autoEnabled: true, arriveRssi: -90, confirmCount: 1, exitRssi: -65, exitWindowSec: 180, absentSec: 300, minAwaySec: 600, requireNewAddr: true, cooldownSec: 30, unlockDelaySec: 0, activeFrom: 0, activeTo: 24, keepWarm: true, presFallback: false, labelAsk: true, requireStHome: true, autoUpdate: false },
      st: { clientId: "cid", hasSecret: true, redirect: "https://httpbin.org/get", deviceId: UUID + "9", component: "main", capability: "lock", command: "unlock", args: "[]" },
      ntfy: "https://bot.example.com/ntfy/x", hasNtfyToken: false, hb: "https://hc.example.com/x", cmd: "https://bot.example.com/cmd/x", trace: "https://bot.example.com/trace?k=x", wifiSsid: "MyWiFi",
    },
    log: [1, 2, 3].map((id) => ({ id, t: `12-24 10:0${id}:00`, m: `시험 로그 ${id}` })),
    posts: [], fail: {}, down: false,
  };
}
export function serve(ctx) {
  const srv = http.createServer((q, r) => {
    const m = ctx.s, u = new URL(q.url, "http://x"), p = u.pathname;
    const json = (o, c = 200) => { r.writeHead(c, { "Content-Type": "application/json" }); r.end(JSON.stringify(o)); };
    if (p === "/") { r.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return r.end(page); }
    if (m.down) return q.socket.destroy();
    if (m.fail[p]) return json({ ok: false, err: m.fail[p] }, 400);
    if (q.method === "GET") {
      if (p === "/api/status") return json(m.status);
      if (p === "/api/config") return json(m.config);
      if (p === "/api/log") return json(m.log.filter((e) => e.id > +u.searchParams.get("since")));
      if (p === "/api/trace/files") return json([{ d: "20261224", size: 4096, up: 2048 }]);
      return json({}, 404);
    }
    let b = "";
    q.on("data", (d) => (b += d)).on("end", () => {
      const o = JSON.parse(b || "{}");
      m.posts.push([p, o, q.headers["x-doorkey"]]);
      if (p === "/api/params") { Object.assign(m.config.params, o); if ("autoEnabled" in o) m.status.auto = o.autoEnabled; }
      if (p === "/api/device/update") Object.assign(m.status.devices.find((d) => d.slot === o.slot), { name: o.name, enabled: o.enabled });
      if (p === "/api/pres") o.items.forEach((i) => (m.status.devices.find((d) => d.slot === i.slot).presId = i.id));
      json({ ok: true, msg: "저장됨" });
    });
  });
  return new Promise((res) => srv.listen(0, "127.0.0.1", () => res({ srv, url: `http://127.0.0.1:${srv.address().port}/` })));
}
