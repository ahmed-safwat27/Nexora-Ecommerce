// Phase 5: server-side Paymob configuration. Each case runs `lib/env.ts` in a fresh child process (the schema is
// evaluated once, at import) so the real validation, not a copy of it, is what is tested.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(__dirname, "..");
function loadEnv(extra: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DATABASE_URL: "postgresql://u:p@localhost:5432/db", AUTH_SECRET: "config-test-secret", ...extra };
  const script = `import("./lib/env.ts").then((m) => { const e = m.env; console.log(JSON.stringify({ provider: e.PAYMENT_PROVIDER, hasSecret: Boolean(e.PAYMOB_SECRET_KEY) })); }, (error) => { console.error(String(error && error.message)); process.exit(3); });`;
  const run = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "-e", script], { cwd: root, env, encoding: "utf8" });
  return { status: run.status, out: run.stdout, err: run.stderr };
}
const VALID = { PAYMENT_PROVIDER: "PAYMOB", PAYMOB_SECRET_KEY: "sk_config_SECRETVALUE_1", PAYMOB_PUBLIC_KEY: "pk_config_PUBLICVALUE_1", PAYMOB_HMAC_SECRET: "hmac_config_SECRETVALUE_2", PAYMOB_INTEGRATION_ID: "424242" };

describe("Paymob server configuration", () => {
  it("a COD-only deployment starts without any Paymob credential", () => {
    const run = loadEnv({});
    assert.equal(run.status, 0, run.err);
    assert.deepEqual(JSON.parse(run.out.trim().split("\n").at(-1)!), { provider: "COD", hasSecret: false });
  });

  it("an explicit COD deployment ignores Paymob variables entirely", () => {
    const run = loadEnv({ PAYMENT_PROVIDER: "COD", PAYMOB_BASE_URL: "http://not-used.example" });
    assert.equal(run.status, 0, run.err);
  });

  it("enabling Paymob without credentials fails at startup and names the missing variables", () => {
    const run = loadEnv({ PAYMENT_PROVIDER: "PAYMOB" });
    assert.notEqual(run.status, 0);
    const text = run.err + run.out;
    for (const key of ["PAYMOB_SECRET_KEY", "PAYMOB_PUBLIC_KEY", "PAYMOB_HMAC_SECRET", "PAYMOB_INTEGRATION_ID"]) assert.match(text, new RegExp(key));
  });

  it("each credential is individually required", () => {
    for (const key of ["PAYMOB_SECRET_KEY", "PAYMOB_PUBLIC_KEY", "PAYMOB_HMAC_SECRET", "PAYMOB_INTEGRATION_ID"]) {
      const { [key]: _removed, ...rest } = VALID as Record<string, string>;
      void _removed;
      assert.notEqual(loadEnv(rest).status, 0, key);
    }
  });

  it("a complete configuration starts", () => {
    const run = loadEnv(VALID);
    assert.equal(run.status, 0, run.err);
    assert.deepEqual(JSON.parse(run.out.trim().split("\n").at(-1)!), { provider: "PAYMOB", hasSecret: true });
  });

  it("refuses a non-HTTPS base URL, because credentials are sent to it", () => {
    const run = loadEnv({ ...VALID, PAYMOB_BASE_URL: "http://accept.paymob.com" });
    assert.notEqual(run.status, 0);
    assert.match(run.err + run.out, /PAYMOB_BASE_URL/);
  });

  it("refuses a non-numeric or non-positive integration id", () => {
    for (const id of ["abc", "0", "-5", "1.5", ""]) assert.notEqual(loadEnv({ ...VALID, PAYMOB_INTEGRATION_ID: id }).status, 0, id);
  });

  it("a failure message never echoes any secret value", () => {
    const run = loadEnv({ ...VALID, PAYMOB_BASE_URL: "http://accept.paymob.com", PAYMOB_INTEGRATION_ID: "nope" });
    assert.notEqual(run.status, 0);
    const text = run.err + run.out;
    for (const secret of ["SECRETVALUE_1", "SECRETVALUE_2", "PUBLICVALUE_1"]) assert.equal(text.includes(secret), false, secret);
  });
});
