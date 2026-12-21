import { z } from "zod";

/**
 * The single entry point for zod in application code (a guard test forbids importing "zod" anywhere else).
 *
 * Why: zod v4 probes `new Function("")` while an object schema is CONSTRUCTED, to decide whether it may JIT-compile a
 * fast parser. Under Nexora's CSP (no 'unsafe-eval') that probe is blocked: it is caught and harmless, but it still
 * raises a `script-src` violation / console error on every page that ships a schema to the browser.
 *
 * Setting `jitless` makes zod skip the probe entirely. It is applied in the browser only: the server keeps the JIT
 * fast path. Because the probe runs when `z.object()` executes, this has to be evaluated BEFORE any schema module,
 * which is exactly what importing `z` from this file guarantees (ES module evaluation order).
 */
if (typeof window !== "undefined") {
  z.config({ jitless: true });
}

export { z };
