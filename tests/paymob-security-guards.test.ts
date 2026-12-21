// Phase 5: structural guards. They read source, so they prove what the code CONTAINS, not how it behaves; the behavior
// is proven by the database tests. They exist so a later change cannot quietly remove a payment protection.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(__dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
/** Source without comments, so a guard cannot be satisfied (or tripped) by prose. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(path.join(root, dir))) {
    if (["node_modules", ".next", "generated"].includes(entry)) continue;
    const rel = path.join(dir, entry);
    if (statSync(path.join(root, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(rel);
  }
  return out;
}
const source = [...walk("app"), ...walk("components"), ...walk("lib")];
const writes = /\.(update|updateMany|create|createMany|upsert|delete|deleteMany)\s*\(|\$executeRaw|\$queryRaw|\$transaction/;

describe("Paymob secrets stay on the server", () => {
  it("no public (NEXT_PUBLIC_) variable carries a Paymob value", () => {
    for (const file of [...source, ".env.example", "next.config.ts"]) assert.doesNotMatch(code(read(file)), /NEXT_PUBLIC_PAYMOB/i, file);
  });

  it("Paymob variables are read only by the validated server environment and the provider factory", () => {
    const allowed = new Set(["lib/env.ts", "lib/payments/index.ts"].map((file) => path.normalize(file)));
    for (const file of source) if (/PAYMOB_(SECRET_KEY|PUBLIC_KEY|HMAC_SECRET|INTEGRATION_ID|BASE_URL)|env\.PAYMOB_/.test(code(read(file)))) assert.ok(allowed.has(path.normalize(file)), `${file} reads Paymob configuration`);
  });

  it("no client component imports the payment layer, the environment or Prisma", () => {
    for (const file of source.filter((f) => f.endsWith(".tsx") || f.startsWith("components"))) {
      const text = read(file);
      if (!/^\s*["']use client["']/.test(text)) continue;
      assert.doesNotMatch(code(text), /from ["']@\/lib\/(payments|env|prisma)/, file);
    }
  });

  it("the payment modules that hold secrets are server-only", () => {
    for (const file of ["lib/payments/index.ts", "lib/payments/events.ts", "lib/payments/return-order.ts"]) assert.match(read(file), /import "server-only";/, file);
  });

  it(".env.example contains placeholders, never real credentials", () => {
    const example = read(".env.example");
    for (const line of example.split("\n").filter((l) => /^PAYMOB_(SECRET_KEY|PUBLIC_KEY|HMAC_SECRET)=/.test(l))) assert.match(line, /^[A-Z_]+=\s*(#.*)?$|=replace|=changeme|=your|=<|=""$/i, line.replace(/=.*/, "=…"));
  });
});

describe("only the authenticated webhook can move a payment", () => {
  const files = { page: "app/(root)/payment/paymob/return/page.tsx", resolver: "lib/payments/return-order.ts", reference: "lib/payments/return-reference.ts", view: "lib/payments/online-payment-action.ts", orderPage: "app/(root)/order/[id]/page.tsx" };

  it("the return page, its resolver and the order-page logic never write to the database", () => {
    for (const file of Object.values(files)) assert.doesNotMatch(code(read(file)), writes, file);
  });

  it("the return page does not import the event processor or the provider", () => {
    const page = code(read(files.page));
    assert.doesNotMatch(page, /payments\/events|processVerifiedPaymentEvent|providers\/paymob|handleWebhook|getPaymentProvider/);
    assert.match(page, /findReturnOrderId/);
  });

  it("the return resolver only SELECTS, and scopes every lookup to the signed-in customer", () => {
    const resolver = code(read(files.resolver));
    assert.equal((resolver.match(/findFirst/g) ?? []).length, 2);
    assert.match(resolver, /order: \{ userId, paymentMethod: "ONLINE" \}/);
    assert.match(resolver, /where: \{ userId, paymentMethod: "ONLINE"/);
  });

  it("the event processor is imported only by the webhook route", () => {
    const importers = source.filter((file) => /payments\/events["']/.test(code(read(file))) && file !== path.normalize("lib/payments/events.ts"));
    assert.deepEqual(importers.map((f) => path.normalize(f)), [path.normalize("app/api/payments/paymob/webhook/route.ts")]);
  });

  it("the route authenticates (handleWebhook) strictly before it applies (processVerifiedPaymentEvent)", () => {
    const route = code(read("app/api/payments/paymob/webhook/route.ts"));
    const auth = route.indexOf("handleWebhook(");
    const apply = route.indexOf("processVerifiedPaymentEvent(");
    assert.ok(auth > 0 && apply > auth, "authenticate first");
    assert.equal((route.match(/processVerifiedPaymentEvent\(/g) ?? []).length, 1);
    assert.doesNotMatch(route, writes, "the route itself never writes");
  });

  it("an authentication failure is a 400, a processing failure is a retryable 500, and the body size is bounded while streaming", () => {
    const route = code(read("app/api/payments/paymob/webhook/route.ts"));
    assert.match(route, /status: 400/);
    assert.match(route, /status: 500/);
    assert.match(route, /status: 415/);
    assert.match(route, /status: 413/);
    assert.match(route, /readBodyWithLimit\(request\)/);
    assert.doesNotMatch(route, /arrayBuffer\(|request\.text\(|request\.json\(/);
  });

  it("the provider compares signatures in constant time", () => {
    const utils = code(read("lib/payments/providers/paymob-utils.ts"));
    assert.match(utils, /timingSafeEqual/);
    assert.match(utils, /createHmac\("sha512"/);
    assert.doesNotMatch(utils, /(?:signature|expected|hmac)\s*(?:===|!==)\s*(?:signature|expected|hmac)/i);
  });

  it("the event processor compares the callback with the persisted payment before any state change", () => {
    const events = code(read("lib/payments/events.ts"));
    assert.match(events, /payment\.amount\.toFixed\(2\)/);
    assert.match(events, /amount_mismatch/);
    assert.match(events, /currency_mismatch/);
    assert.ok(events.indexOf("amount_mismatch") < events.indexOf("tx.payment.update"), "amount is checked before the update");
    assert.ok(events.indexOf("amount_mismatch") < events.indexOf("tx.order.update"));
  });
});

describe("refunds stay unsupported, by design", () => {
  it("no code path calls a Paymob refund, void or capture endpoint", () => {
    for (const file of walk("lib/payments").concat(walk("lib/actions"), walk("app/api"))) assert.doesNotMatch(code(read(file)), /\/(refund|void|capture)\b|acceptance\/(void|capture)|payments\/refund/i, file);
  });

  it("the provider's refund and verify methods refuse, and say why", () => {
    const provider = code(read("lib/payments/providers/paymob.ts"));
    assert.match(provider, /async refundPayment\(\): Promise<PaymentResult> \{ throw new Error\("Paymob refunds are not enabled/);
    assert.match(provider, /async verifyPayment\(\): Promise<PaymentResult> \{ throw new Error\("Paymob payment status is confirmed through authenticated callbacks/);
  });

  it("nothing outside the provider adapters calls refundPayment", () => {
    for (const file of source) if (!file.startsWith(path.normalize("lib/payments/providers"))) assert.doesNotMatch(code(read(file)), /\.refundPayment\(/, file);
  });
});

describe("Paymob payload and logging boundaries", () => {
  it("the outbound Paymob call is bounded by a timeout and never logs a response body", () => {
    const provider = code(read("lib/payments/providers/paymob.ts"));
    assert.match(provider, /AbortSignal\.timeout\(/);
    assert.doesNotMatch(provider, /console\.|response\.text\(\)/);
  });

  it("the event processor and webhook route log identifiers only, never payloads", () => {
    for (const file of ["lib/payments/events.ts", "app/api/payments/paymob/webhook/route.ts"]) {
      const text = code(read(file));
      assert.doesNotMatch(text, /console\.(log|info|warn|error)\([^;]*(body|payload|obj\b|source_data|\bpan\b|signature|hmac)/i, file);
    }
  });
});
