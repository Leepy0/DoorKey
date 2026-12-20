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
    if (u.pathname === "/asr") { res.end(u.searchParams.get("t")); return; }
    res.end("{}");
  });
}).listen(9999, () => console.log("mock 9999"));
