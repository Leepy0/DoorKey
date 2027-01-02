// 로컬 테스트용 가짜 텔레그램·ntfy·Apps Script (node test/mock.mjs)
import http from "node:http";
const sizes = {};
let washer = "stop";
let dryer = "stop";
let pres = "present";
const sw = { d1: "on", d3: "off", d6: "on" };
const AIR = { a1: { carbonDioxideMeasurement: { carbonDioxide: { value: 800 } }, relativeHumidityMeasurement: { humidity: { value: 76 } }, fineDustSensor: { fineDustLevel: { value: 12 } }, temperatureMeasurement: { temperature: { value: 22.5 } } }, h1: { relativeHumidityMeasurement: { humidity: { value: 66.8 } }, temperatureMeasurement: { temperature: { value: 23.9 } } } };
// 현관문 센서: /setdoor?t=<epoch ms>,… 로 열린 시각 지정, ?slow=ms 로 응답 지연
let opens = [];
let slow = 0;
let rules = [];
let doorName = "현관문 센서";
const log = [];
http.createServer((req, res) => {
  let b = [];
  req.on("data", (c) => b.push(c));
  req.on("end", () => {
    const body = Buffer.concat(b);
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/log") { res.end(JSON.stringify(log)); log.length = 0; return; }
    log.push({ m: req.method, p: u.pathname + u.search, auth: req.headers.authorization || "", body: body.toString() });
    if (u.pathname.startsWith("/bot")) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ ok: true, result: { message_id: 1 } })); return; }
    if (u.pathname === "/as") {
      const d = u.searchParams.get("d"), off = +u.searchParams.get("off"), len = body.length, size = sizes[d] || 0;
      let out;
      if (off + len <= size) out = "ok " + size; else if (off !== size) out = "need " + size; else { sizes[d] = size + len; out = "ok " + sizes[d]; }
      res.writeHead(302, { Location: "http://127.0.0.1:9999/asr?t=" + encodeURIComponent(out) }); res.end(); return;
    }
    if (u.pathname === "/v1/devices") {
      const inc = u.searchParams.get("includeStatus") === "true";
      const mk = (id, label, caps, roomId = "r1") => ({ deviceId: id, label, locationId: "L1", roomId, components: [{ id: "main", capabilities: caps.map((c) => (inc && c === "switch" && sw[id] ? { id: c, status: { switch: { value: sw[id] } } } : inc && AIR[id]?.[c] ? { id: c, status: AIR[id][c] } : { id: c })) }] });
      res.end(JSON.stringify({ items: [mk("p1", "평영 폰", ["presenceSensor", "occupancySensor"]), mk("p2", "와이프 폰", ["presenceSensor"]), mk("a1", "에어모니터", ["carbonDioxideMeasurement", "relativeHumidityMeasurement", "fineDustSensor", "temperatureMeasurement"]), mk("h1", "온습도센서", ["relativeHumidityMeasurement", "temperatureMeasurement", "battery"], "r3"), mk("d1", "복도등", ["switch"]), mk("d2", "도어락 스위치", ["switch"]), mk("d3", "로윤 히터", ["switch", "powerMeter"]), mk("d4", "커튼", ["windowShade"]), mk("d5", "커튼", ["windowShade"], "r2"), mk("d6", "거실 에어컨", ["switch", "airConditionerMode", "thermostatCoolingSetpoint"]), mk("f1", "냉장고", ["contactSensor", "refrigeration"]), mk("c1", doorName, ["contactSensor", "battery"]), mk("w1", "세탁기", ["switch", "washerOperatingState"], "r2"), mk("y1", "건조기", ["switch", "dryerOperatingState"], "r2")] })); return;
    }
    if (u.pathname === "/setdoor") { opens = (u.searchParams.get("t") || "").split(",").filter(Boolean).map(Number); slow = +(u.searchParams.get("slow") || 0); doorName = u.searchParams.get("name") || doorName; res.end("ok"); return; }
    if (u.pathname === "/v1/locations") { res.end(JSON.stringify({ items: [{ locationId: "L1" }] })); return; }
    if (u.pathname === "/v1/history/devices") {
      const id = u.searchParams.get("deviceId");
      const items = id === "c1" ? opens.flatMap((t) => [{ epoch: t, capability: "contactSensor", attribute: "contact", value: "open" }, { epoch: t + 4000, capability: "contactSensor", attribute: "contact", value: "closed" }]) : id === "d2" && opens.length ? [{ epoch: opens[0] - 6200, capability: "switch", attribute: "switch", value: "on" }] : [];
      setTimeout(() => res.end(JSON.stringify({ items })), slow); return;
    }
    if (u.pathname === "/v1/devices/c1/components/main/capabilities/contactSensor/status") { res.end(JSON.stringify({ contact: { value: "closed", timestamp: new Date((opens.at(-1) || 0) + 4000).toISOString() } })); return; }
    if (u.pathname === "/v1/locations/L1/rooms") { res.end(JSON.stringify({ items: [{ roomId: "r1", name: "거실" }, { roomId: "r2", name: "안방" }, { roomId: "r3", name: "아이방" }] })); return; }
    const hm = u.pathname.match(/^\/v1\/devices\/(\w+)\/health$/);
    if (hm) { res.end(JSON.stringify({ deviceId: hm[1], state: hm[1] === "d1" ? "OFFLINE" : "ONLINE" })); return; }
    const cmdm = u.pathname.match(/^\/v1\/devices\/(\w+)\/commands$/);
    if (cmdm) { const c = JSON.parse(body.toString()).commands[0]; if (cmdm[1] !== "d1" && c.capability === "switch") sw[cmdm[1]] = c.command; res.end(JSON.stringify({ results: [{ status: "ACCEPTED" }] })); return; }
    const swm = u.pathname.match(/^\/v1\/devices\/(\w+)\/components\/main\/capabilities\/switch\/status$/);
    if (swm) { res.end(JSON.stringify({ switch: { value: sw[swm[1]] ?? "off" } })); return; }
    if (u.pathname === "/setp") { pres = u.searchParams.get("v"); res.end("ok"); return; }
    if (/^\/v1\/devices\/p\d\/components\/main\/capabilities\/presenceSensor\/status$/.test(u.pathname)) { res.end(JSON.stringify({ presence: { value: pres } })); return; }
    if (u.pathname === "/v1/devices/a1/status") { res.end(JSON.stringify({ components: { main: { carbonDioxideMeasurement: { carbonDioxide: { value: 1650, unit: "ppm" } }, relativeHumidityMeasurement: { humidity: { value: 28 } }, fineDustSensor: { fineDustLevel: { value: 12 } }, temperatureMeasurement: { temperature: { value: 22.5 } } } } })); return; }
    if (u.pathname.startsWith("/v1/rules")) { if (req.method === "POST") { const r = { ...JSON.parse(body.toString()), id: "R" + Date.now() + rules.length }; rules.push(r); res.end(JSON.stringify(r)); return; } if (req.method === "DELETE") { rules = rules.filter((r) => r.id !== u.pathname.split("/")[3]); res.end(""); return; } res.end(JSON.stringify({ items: rules })); return; }
    if (u.pathname === "/v1/devices/a1/components/main/capabilities/temperatureMeasurement/status") { res.end(JSON.stringify(AIR.a1.temperatureMeasurement)); return; }
    if (u.pathname === "/v1/devices/d3") { res.end(JSON.stringify({ deviceId: "d3", locationId: "L1" })); return; }
    if (u.pathname === "/v1/scenes") { res.end(JSON.stringify({ items: [{ sceneId: "s1", sceneName: "취침" }, { sceneId: "s2", sceneName: "귀가 모드" }] })); return; }
    if (/^\/v1\/scenes\/s\d\/execute$/.test(u.pathname)) { res.end(JSON.stringify({ status: "success" })); return; }
    if (u.pathname === "/sety") { dryer = u.searchParams.get("m"); res.end("ok"); return; }
    if (u.pathname === "/v1/devices/y1/status") { res.end(JSON.stringify({ components: { main: { dryerOperatingState: { machineState: { value: dryer }, dryerJobState: { value: dryer === "run" ? "drying" : "none" } } } } })); return; }
    if (u.pathname === "/setw") { washer = u.searchParams.get("m"); res.end("ok"); return; }
    if (u.pathname === "/v1/devices/w1/status") {
      const st = washer === "open" ? "stop" : washer === "wrinkle" ? "run" : washer;
      res.end(JSON.stringify({ components: { main: { washerOperatingState: { machineState: { value: st }, washerJobState: { value: washer === "wrinkle" ? "wrinklePrevent" : st === "run" ? "wash" : "none" }, completionTime: { value: new Date(Date.now() + 3600e3).toISOString() } }, ...(washer === "open" ? { "samsungce.doorState": { doorState: { value: "open" } } } : {}) } } })); return;
    }
    if (u.pathname.startsWith("/v1/devices/")) { res.end("{}"); return; }
    if (u.pathname === "/v1/messages") {
      // 가짜 Claude: 도구 결과가 없으면 질문에 따라 도구를 부르고, 있으면 그 결과로 답한다
      const j = JSON.parse(body.toString());
      const last = j.messages[j.messages.length - 1];
      const usage = { input_tokens: 1000, output_tokens: 100 };
      res.setHeader("Content-Type", "application/json");
      const mk = (content, stop) => JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: j.model, content, stop_reason: stop, usage });
      if (Array.isArray(last.content) && last.content[0]?.type === "tool_result") { res.end(mk([{ type: "text", text: "도구 결과: " + String(last.content[0].content).slice(0, 80) }], "end_turn")); return; }
      const q = String(last.content).replace(/^\[[^\]]*\]\n/, "");
      const tm = q.match(/^TOOL (\S+) (.*)$/);
      if (tm) { res.end(mk([{ type: "tool_use", id: "tu_1", name: tm[1], input: JSON.parse(tm[2]) }], "tool_use")); return; }
      const bm = q.match(/^BULK (\S+) (\S+) (.+)$/);
      if (bm) { res.end(mk([{ type: "tool_use", id: "tu_1", name: "smartthings_command", input: { names: bm[3].split(","), capability: bm[1], command: bm[2] } }], "tool_use")); return; }
      const cm = q.match(/^CMD (\S+) (\S+) (\S+) ?(.*)$/);
      if (cm) { res.end(mk([{ type: "tool_use", id: "tu_1", name: "smartthings_command", input: { name: cm[1].replace(/_/g, " "), capability: cm[2], command: cm[3], arguments: cm[4] ? [isNaN(+cm[4]) ? cm[4] : +cm[4]] : [] } }], "tool_use")); return; }
      const tool = q.includes("재부팅") ? ["request_esp_admin", { action: "reboot" }] : q.includes("누가") ? ["home_status", {}] : null;
      if (tool) { res.end(mk([{ type: "tool_use", id: "tu_1", name: tool[0], input: tool[1] }], "tool_use")); return; }
      res.end(mk([{ type: "text", text: "안녕하세요 (모델 " + j.model + ", 도구 " + j.tools.length + "개, 기록 " + j.messages.length + ")" }], "end_turn")); return;
    }
    if (u.pathname === "/asr") { res.end(u.searchParams.get("t")); return; }
    res.end("{}");
  });
}).listen(9999, () => console.log("mock 9999"));
