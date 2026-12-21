import https from "node:https"; import http from "node:http"; import fs from "node:fs";
const up = Number(process.env.UP || 3100), port = Number(process.env.TLS_PORT || 3443);
https.createServer({ key: fs.readFileSync(new URL("./tls/key.pem", import.meta.url)), cert: fs.readFileSync(new URL("./tls/cert.pem", import.meta.url)) }, (req, res) => {
  const headers = { ...req.headers, "x-forwarded-proto": "https", "x-forwarded-host": req.headers.host };
  const p = http.request({ host: "127.0.0.1", port: up, method: req.method, path: req.url, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  p.on("error", () => { res.writeHead(502); res.end(); }); req.pipe(p);
}).listen(port, () => console.log("tls proxy", port));
