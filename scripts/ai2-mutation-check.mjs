#!/usr/bin/env node
/**
 * Track B / AI-2 mutation check. For each critical protection: apply a one-line mutation that REMOVES or WEAKENS it, run the tests that are
 * supposed to guard it, and require at least one failure ("killed"). A mutation whose tests still pass ("survived") is reported and exits 1.
 * Files are restored with `git checkout -- <file>` after every mutation (the working tree must have no uncommitted changes to them).
 *
 *   TEST_DATABASE_URL=postgresql://... SEED_PASSWORD=... node scripts/ai2-mutation-check.mjs [id ...]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const U = "tests/customer-search.test.ts tests/customer-audience.test.ts";
const TOOLS = "tests/integration/customer-tools-db.test.ts";
const ANON = "tests/integration/customer-anonymous-db.test.ts";
const GUARD = "tests/intelligence-guards.test.ts";
const CORE = "tests/intelligence-core.test.ts tests/intelligence-pipeline.test.ts";

/** [id, description, file, find, replace, tests, occurrence] */
const M = [
  ["orders-owner", "order lookup no longer constrained by the authenticated owner (single order)", "lib/intelligence/services/orders.ts", "where: { orderNumber: number, userId }", "where: { orderNumber: number }", TOOLS],
  ["orders-list-owner", "order list no longer constrained by owner", "lib/intelligence/services/orders.ts", "findMany({ where: { userId }, orderBy", "findMany({ where: {}, orderBy", TOOLS],
  ["address-gate", "delivery address disclosed even when the customer did not ask", "lib/intelligence/customer/address-intent.ts", "return true;\n  return false;", "return true;\n  return true;", TOOLS],
  ["address-select", "shippingAddress column always selected", "lib/intelligence/services/orders.ts", "...(args.includeDeliveryAddress ? { shippingAddress: true } : {}),", "shippingAddress: true,", TOOLS],
  ["audience-default", "tools default to anonymous-capable instead of signed-in only", "lib/intelligence/tools/define.ts", 'definition.audience ?? "signedIn"', 'definition.audience ?? "anyone"', U],
  // The anonymous-vs-signed-in-only rule is enforced in THREE independent layers: (1) the pipeline audience check, (2) RegisteredTool.authorize,
  // (3) a guard inside the order tool itself, and the order service additionally refuses a missing owner id. Removing one layer alone must be
  // survivable (defense in depth, reported as "REDUNDANT"); removing two or three must be caught.
  ["audience-layer1-only", "REDUNDANT-OK: only the pipeline audience check removed (layer 2 still denies)", "lib/intelligence/tools/pipeline.ts", 'if (isAnonymousActor(principal) && tool.audience !== "anyone") return reject("unauthorized");', "", TOOLS, 0, true],
  ["audience-layers-1+2", "pipeline audience check AND RegisteredTool.authorize removed (the order tool's own guard remains)", [["lib/intelligence/tools/pipeline.ts", 'if (isAnonymousActor(principal) && tool.audience !== "anyone") return reject("unauthorized");', ""], ["lib/intelligence/tools/define.ts", 'if (isAnonymousActor(actor)) return audience === "anyone" ? { allowed: true } : { allowed: false };', "if (isAnonymousActor(actor)) return { allowed: true };"]], "", "", TOOLS],
  ["audience-layers-1+2+3", "all three layers removed: the order service's missing-owner refusal is the last line", [["lib/intelligence/tools/pipeline.ts", 'if (isAnonymousActor(principal) && tool.audience !== "anyone") return reject("unauthorized");', ""], ["lib/intelligence/tools/define.ts", 'if (isAnonymousActor(actor)) return audience === "anyone" ? { allowed: true } : { allowed: false };', "if (isAnonymousActor(actor)) return { allowed: true };"], ["lib/intelligence/customer/tools.ts", 'if (isAnonymousActor(ctx.principal)) throw new Error("own-order tool called without a signed-in principal");', ""]], "", "", TOOLS],
  ["orders-owner-id-guard", "the order service no longer rejects a missing owner id", "lib/intelligence/services/orders.ts", 'if (typeof userId !== "string" || !USER_ID_PATTERN.test(userId)) throw new Error("getOwnOrders requires the authenticated user\'s id");', "", TOOLS],
  ["visibility-images", "products without images become visible", "lib/intelligence/services/catalog-db.ts", "  productImages: { some: {} },\n", "", TOOLS],
  ["visibility-status", "non-ACTIVE products become visible", "lib/intelligence/services/catalog-db.ts", '  status: "ACTIVE" as const,\n  category:', "  category:", TOOLS],
  ["context-visibility", "page context ignores the visibility rule", "lib/intelligence/services/page-context.ts", "where: { ...PUBLIC_PRODUCT_WHERE, slug }", "where: { slug }", TOOLS],
  ["anon-aggregate-ceiling", "anonymous aggregate ceiling not enforced", "lib/intelligence/quota.ts", 'if (anonymousCount >= limits.anonymousPlatformDaily) return { granted: false, scope: "anonymous_platform" } as const;', "", ANON],
  ["anon-session-limit", "per-session anonymous limit not enforced", "lib/intelligence/quota.ts", 'if (sessionCount >= limits.perSessionDaily) return { granted: false, scope: "session" } as const;', "", ANON],
  ["anon-platform-ceiling", "platform ceiling not enforced for anonymous reservations", "lib/intelligence/quota.ts", 'if (platformCount >= limits.platformDaily) return { granted: false, scope: "platform" } as const;\n\n      const row = await tx.aiQuotaReservation.create({\n        data: { assistant: "CUSTOMER", userId: principal.sessionId', 'const row = await tx.aiQuotaReservation.create({\n        data: { assistant: "CUSTOMER", userId: principal.sessionId', ANON],
  ["anon-lock", "advisory lock removed from the anonymous reservation (race)", "lib/intelligence/quota.ts", "await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:quota', 0))::text AS locked`;\n\n      const sessionCount", "\n      const sessionCount", ANON],
  ["session-cap-lock", "advisory lock removed from anonymous session creation (cap race)", "lib/intelligence/quota.ts", "await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:anon-session', 0))::text AS locked`;", "", TOOLS],
  ["anon-reserve-skipped", "orchestrator skips the anonymous reservation (provider called without a slot)", "lib/intelligence/orchestrator.ts", "const decision = anon ? await reserveAnonymousModelCall(db, anon, anonymousLimits, deps.now())", "const decision = anon ? ({ granted: true, reservationId: 'x' } as const)", ANON],
  ["session-expiry", "expired anonymous sessions remain valid", "lib/intelligence/anonymous.ts", "where: { tokenHash: hashSessionToken(token), expiresAt: { gt: now } },", "where: { tokenHash: hashSessionToken(token) },", ANON],
  ["token-hash", "raw token stored instead of its hash", "lib/intelligence/anonymous.ts", 'return createHash("sha256").update(token, "utf8").digest("hex");', "return token.padEnd(64, '0').toLowerCase();", TOOLS],
  ["signed-in-refused", "signed-in visitors allowed on the anonymous endpoint", "lib/intelligence/http-anonymous.ts", 'if (await deps.getSessionUserId()) return { ok: false, response: errorResponse(409, "signed_in") };', "", ANON],
  ["anon-conv-id", "anonymous client may send a conversation id", "lib/intelligence/http-anonymous.ts", "chatBodySchema.omit({ conversationId: true })", "chatBodySchema", ANON],
  ["config-ceiling", "anonymous ceiling may equal or exceed the platform ceiling", "lib/intelligence/config.ts", "data.NEXORA_AI_ANON_GLOBAL_DAILY_CALL_CEILING >= data.NEXORA_AI_GLOBAL_DAILY_CALL_CEILING", "false", ANON],
  ["similar-basis", "price proximity alone makes products 'similar'", "lib/intelligence/customer/similar.ts", "if (!sameCategory && !sameBrand) continue;", "", U],
  ["budget-basis", "'budget includes shipping' ignored", "lib/intelligence/customer/budget.ts", "if (!(args.includesShipping ? fitsWithShipping : fitsItemsOnly)) continue;", "if (!fitsItemsOnly) continue;", U],
  ["policy-invented", "a missing policy topic is answered with invented content", "lib/intelligence/customer/policy.ts", 'return { topic, status: "unavailable", details: null, source: null, nextStep: CONTACT_SUPPORT };', 'return { topic, status: "verified", details: { note: "30 days" }, source: "invented", nextStep: null };', TOOLS],
  ["fuzzy-unbounded", "typo tolerance made aggressive (distance 3, no first-letter rule)", "lib/intelligence/customer/search/normalize.ts", "return length <= 7 ? 1 : 2;", "return 3;", U],
  ["fuzzy-first-letter", "first-letter rule for short fuzzy matches removed", "lib/intelligence/customer/search/normalize.ts", "if (length <= 5 && [...query][0] !== [...field][0]) return false;", "", U],
  ["digits-only-search", "digit-only queries may carry a text search", "lib/intelligence/customer/search/rank.ts", "const searchable = significant.some((t) => !/^\\p{N}+$/u.test(t));", "const searchable = significant.length > 0;", U],
  ["references-from-text", "product-card extraction broken for one tool shape", "lib/intelligence/customer/references.ts", 'case "getProductDetails": {', 'case "getStorePolicy": {', "tests/customer-references.test.ts"],
  ["tool-output-validation", "tool output no longer validated (raw output passed through)", "lib/intelligence/tools/define.ts", "return parsed.success ? { ok: true, value: parsed.data } : { ok: false };", "return { ok: true, value: output };", CORE + " " + TOOLS],
];

const only = process.argv.slice(2);

function runTests(tests) {
  const run = spawnSync("npx", ["tsx", "--test", ...tests.split(" ")], { env: process.env, encoding: "utf8", timeout: 280_000 });
  const out = `${run.stdout}\n${run.stderr}`;
  const fail = Number(/# fail (\d+)/.exec(out)?.[1] ?? "0");
  const pass = Number(/# pass (\d+)/.exec(out)?.[1] ?? "0");
  const cancelled = Number(/# cancelled (\d+)/.exec(out)?.[1] ?? "0");
  return { fail, pass, cancelled, status: run.status };
}

// PREFLIGHT: the guarding tests must PASS and actually RUN on unmutated code. Otherwise a crash (database down, broken fixtures) would be
// indistinguishable from a test that caught the mutation, and every mutation would look "killed".
const selected = M.filter(([id]) => !only.length || only.includes(id));
const sets = [...new Set(selected.map((m) => m[5]))];
for (const tests of sets) {
  const base = runTests(tests);
  if (base.fail !== 0 || base.cancelled !== 0 || base.pass === 0 || base.status !== 0) {
    console.error(`PREFLIGHT FAILED for [${tests}]: pass=${base.pass} fail=${base.fail} cancelled=${base.cancelled} status=${base.status}. Not mutating.`);
    process.exit(2);
  }
  console.log(`preflight ok [${tests.split(" ").length} file(s)] pass=${base.pass}`);
}

const results = [];
for (const [id, desc, fileOrEdits, find, replace, tests, nth = 0, redundant = false] of selected) {
  const edits = Array.isArray(fileOrEdits) ? fileOrEdits.map(([file, f, r]) => ({ file, find: f, replace: r, nth: 0 })) : [{ file: fileOrEdits, find, replace, nth }];
  const originals = edits.map((e) => readFileSync(e.file, "utf8"));
  const positions = edits.map((e, i) => { let at = -1; for (let n = 0; n <= e.nth; n += 1) at = originals[i].indexOf(e.find, at + 1); return at; });
  if (positions.some((p) => p === -1)) { results.push({ id, status: "NOT-APPLICABLE (pattern not found)", desc }); console.log(`N/A      ${id}`); continue; }
  edits.forEach((e, i) => writeFileSync(e.file, originals[i].slice(0, positions[i]) + e.replace + originals[i].slice(positions[i] + e.find.length)));
  let status = "";
  let detail = "";
  try {
    const r = runTests(tests);
    detail = `fail=${r.fail} pass=${r.pass} cancelled=${r.cancelled}`;
    if (r.pass + r.fail === 0) status = "ERROR (no tests executed)";
    else status = r.fail > 0 || r.cancelled > 0 ? "KILLED" : redundant ? "REDUNDANT" : "SURVIVED";
  } finally {
    for (const e of edits) execFileSync("git", ["checkout", "--", e.file]);
  }
  results.push({ id, status, detail, desc });
  console.log(`${status.padEnd(9)} ${id} (${detail})`);
}
console.log(JSON.stringify({ total: results.length, killed: results.filter((r) => r.status === "KILLED").length, survived: results.filter((r) => r.status === "SURVIVED").map((r) => r.id), redundantLayers: results.filter((r) => r.status === "REDUNDANT").map((r) => r.id), errors: results.filter((r) => r.status.startsWith("ERROR")).map((r) => r.id), notApplicable: results.filter((r) => r.status.startsWith("NOT")).map((r) => r.id) }));
process.exit(results.some((r) => r.status !== "KILLED" && r.status !== "REDUNDANT") ? 1 : 0);
