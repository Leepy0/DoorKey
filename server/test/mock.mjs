// 로컬 테스트용 가짜 텔레그램·ntfy·Apps Script (node test/mock.mjs)
import http from "node:http";
const sizes = {};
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
    if (u.pathname === "/v1/messages") {
      // 가짜 Claude: 도구 결과가 없으면 질문에 따라 도구를 부르고, 있으면 그 결과로 답한다
      const j = JSON.parse(body.toString());
      const last = j.messages[j.messages.length - 1];
      const usage = { input_tokens: 1000, output_tokens: 100 };
      res.setHeader("Content-Type", "application/json");
      const mk = (content, stop) => JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: j.model, content, stop_reason: stop, usage });
      if (Array.isArray(last.content) && last.content[0]?.type === "tool_result") { res.end(mk([{ type: "text", text: "도구 결과: " + String(last.content[0].content).slice(0, 80) }], "end_turn")); return; }
      const q = String(last.content);
      const tool = q.includes("재부팅") ? ["request_esp_admin", { action: "reboot" }] : q.includes("누가") ? ["home_status", {}] : null;
      if (tool) { res.end(mk([{ type: "tool_use", id: "tu_1", name: tool[0], input: tool[1] }], "tool_use")); return; }
      res.end(mk([{ type: "text", text: "안녕하세요 (모델 " + j.model + ", 도구 " + j.tools.length + "개, 기록 " + j.messages.length + ")" }], "end_turn")); return;
    }
    if (u.pathname === "/asr") { res.end(u.searchParams.get("t")); return; }
    res.end("{}");
  });
}).listen(9999, () => console.log("mock 9999"));
