import { createRequire } from "node:module"; import fs from "node:fs";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const p = await b.newPage(); await p.setContent('<html lang="en"><body><img src="x.png"><input type="text"><button></button></body></html>');
await p.evaluate(fs.readFileSync("/tmp/axe/node_modules/axe-core/axe.min.js", "utf8"));
const r = await p.evaluate(() => axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } }));
console.log("NEGATIVE CONTROL axe finds:", r.violations.map((v) => v.id).sort().join(", ")); await b.close();
