// scripts/ops-health-queries.sql is meant to be run against PRODUCTION with a read-only role by an operator under pressure.
// It must therefore never contain a statement that changes data or schema.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const sql = readFileSync(path.resolve(__dirname, "../scripts/ops-health-queries.sql"), "utf8");
const statements = sql.split("\n").filter((l) => !l.trim().startsWith("--") && !l.trim().startsWith("\\") && l.trim()).join("\n");

describe("Phase 9: ops-health-queries.sql is read-only", () => {
  it("contains no data- or schema-changing keyword", () => {
    assert.doesNotMatch(statements, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|VACUUM|REINDEX|COPY|CALL|DO)\b/i);
  });
  it("selects no personal data columns", () => {
    assert.doesNotMatch(statements, /"(email|name|content|lastMessagePreview|shippingAddress|phone|password)"|\b(email|content)\b/i);
  });
  it("is not empty", () => assert.ok((statements.match(/SELECT/gi) ?? []).length >= 10));
});
