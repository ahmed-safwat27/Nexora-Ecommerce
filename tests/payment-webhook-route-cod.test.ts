// Phase 5: a COD-only deployment has no Paymob credentials; the webhook endpoint must refuse safely, never crash,
// and never read a body or touch the database.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

describe("Paymob webhook route on a COD-only deployment", () => {
  it("answers 503 for every request and needs no Paymob configuration", async () => {
    for (const key of Object.keys(process.env)) if (key.startsWith("PAYMOB_") || key === "PAYMENT_PROVIDER") delete process.env[key];
    Object.assign(process.env, { DATABASE_URL: "postgresql://nobody:nothing@127.0.0.1:1/never", AUTH_SECRET: "cod-test-secret" });
    const req = createRequire(__filename);
    req.cache[req.resolve("server-only")] = { id: "server-only", filename: req.resolve("server-only"), loaded: true, exports: {} } as never;
    const { POST } = await import("../app/api/payments/paymob/webhook/route");
    const cases: Array<Record<string, string>> = [{ "content-type": "application/json" }, {}, { "content-type": "text/plain" }];
    for (const headers of cases) {
      const response = await POST(new Request("https://shop.test/api/payments/paymob/webhook?hmac=x", { method: "POST", headers, body: "{}" }));
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: "Paymob is not configured." });
    }
  });
});
