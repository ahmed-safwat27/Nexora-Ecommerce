/* eslint-disable @typescript-eslint/no-require-imports -- standalone CommonJS probe, run with plain node */
const Module = require("module"); const o = Module._load; Module._load = function (r, ...a) { if (r === "server-only") return {}; return o.call(this, r, ...a); };
require("tsx/cjs");
try { require("../../lib/env.ts"); console.log("   -> ACCEPTED"); } catch (e) { console.log("   -> REJECTED:" + String(e.message).split("\n").slice(1).join(" |").slice(0, 260)); }
