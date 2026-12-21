import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { getTranslations } from "../lib/i18n";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const MIGRATION_PATH = "prisma/migrations/20261128090000_add_address_book/migration.sql";
const migration = read(MIGRATION_PATH);
const backfillScript = read("scripts/address-backfill.sql");
const schema = read("prisma/schema.prisma");
const book = read("lib/addresses/address-book.ts");
const actions = read("lib/actions/address.actions.ts");
const orderActions = read("lib/actions/order.actions.ts");
const profileActions = read("lib/actions/profile.actions.ts");

/** Source without comments, so rules about CODE are not tripped by words in explanations. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/^\s*--.*$/gm, "");
const sqlCode = (source: string) => source.replace(/^\s*--.*$/gm, "");
const squash = (source: string) => source.replace(/\s+/g, " ").trim();

function modelBlock(name: string): string {
  const start = schema.indexOf(`model ${name} {`);
  assert.notEqual(start, -1, `model ${name} exists`);
  return schema.slice(start, schema.indexOf("\n}\n", start) + 3);
}

describe("4D migration SQL: integrity lives in the database", () => {
  const sql = sqlCode(migration);

  it("creates the Address table with the approved columns and types", () => {
    for (const column of [
      '"id"               UUID NOT NULL DEFAULT gen_random_uuid()', '"userId"           UUID NOT NULL', '"label"            VARCHAR(40)',
      '"fullName"         VARCHAR(100) NOT NULL', '"address"          VARCHAR(200) NOT NULL', '"city"             VARCHAR(100) NOT NULL',
      '"postalCode"       VARCHAR(20) NOT NULL', '"country"          VARCHAR(100) NOT NULL', '"phone"            VARCHAR(20)',
      '"latitude"         DOUBLE PRECISION', '"longitude"        DOUBLE PRECISION', '"formattedAddress" VARCHAR(300)', '"placeId"          VARCHAR(300)',
      '"isDefault"        BOOLEAN NOT NULL DEFAULT false', '"createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP', '"updatedAt"        TIMESTAMP(3) NOT NULL',
    ]) assert.ok(sql.includes(column), column);
  });

  it("enforces ONE default per user with a PARTIAL unique index, not a compound unique on (userId, isDefault)", () => {
    assert.match(squash(sql), /CREATE UNIQUE INDEX "Address_one_default_per_user" ON "Address"\("userId"\) WHERE "isDefault" = true;/);
    assert.doesNotMatch(sql, /UNIQUE[^;]*\("userId",\s*"isDefault"\)/i, "a compound unique would cap users at one NON-default address");
    assert.doesNotMatch(schema, /@@unique\(\[userId, isDefault\]\)/);
  });

  it("enforces coordinate integrity: stored together, valid ranges, metadata only with a pin", () => {
    const flat = squash(sql);
    assert.match(flat, /CONSTRAINT|ADD CONSTRAINT "Address_coordinates_pair_check" CHECK \(\("latitude" IS NULL\) = \("longitude" IS NULL\)\)/);
    assert.match(flat, /"Address_latitude_range_check" CHECK \("latitude" IS NULL OR "latitude" BETWEEN -90 AND 90\)/);
    assert.match(flat, /"Address_longitude_range_check" CHECK \("longitude" IS NULL OR "longitude" BETWEEN -180 AND 180\)/);
    assert.match(flat, /"Address_map_metadata_requires_pin_check" CHECK \("latitude" IS NOT NULL OR \("formattedAddress" IS NULL AND "placeId" IS NULL\)\)/);
    assert.match(flat, /"Address_required_text_not_blank_check"/);
    assert.match(flat, /"Address_label_not_blank_check"/);
  });

  it("scopes ownership with a foreign key to User only (cascade), and has NO foreign key to or from Order", () => {
    const foreignKeys = [...squash(sql).matchAll(/FOREIGN KEY \("(\w+)"\) REFERENCES "(\w+)"/g)].map((m) => `${m[1]}->${m[2]}`);
    assert.deepEqual(foreignKeys, ["userId->User"]);
    assert.match(squash(sql), /REFERENCES "User"\("id"\) ON DELETE CASCADE/);
  });

  it("is additive: it never alters, drops, updates or deletes existing data or structure", () => {
    // The only DELETE/UPDATE words allowed are the referential actions of the NEW Address -> User foreign key
    // (what happens to a user's addresses when the user changes or is deleted), not statements on existing data.
    const statements = sql.replace(/ON DELETE CASCADE ON UPDATE CASCADE/g, "");
    assert.equal((sql.match(/ON DELETE CASCADE ON UPDATE CASCADE/g) ?? []).length, 1, "one referential action clause, on the Address foreign key");
    assert.doesNotMatch(statements, /\bDROP\b|\bTRUNCATE\b|\bDELETE\b/i);
    assert.doesNotMatch(statements, /\bUPDATE\b/i);
    assert.doesNotMatch(sql, /ALTER TABLE "(?!Address")/i);
    assert.doesNotMatch(sql, /"Order"/, "historical order snapshots are never touched or referenced");
    assert.doesNotMatch(sql, /"shippingAddress"/);
    // "User" appears only as the FK target and as the read-only backfill source.
    const userMentions = sql.split("\n").filter((line) => /"User"/.test(line));
    for (const line of userMentions) assert.doesNotMatch(line.replace(/ON DELETE CASCADE ON UPDATE CASCADE/g, ""), /\b(UPDATE|SET|ALTER|DROP|DELETE)\b/i);
  });

  it("copies from the legacy column with INSERT ... SELECT only; the legacy column is never modified", () => {
    assert.equal((sql.match(/INSERT INTO/g) ?? []).length, 1);
    assert.match(sql, /INSERT INTO "Address"/);
    assert.match(sql, /FROM "User" u/);
    assert.doesNotMatch(sql, /"address"\s*=\s*NULL|SET "address"/);
  });

  it("reports counts (never customer data) when it runs", () => {
    assert.match(sql, /RAISE NOTICE 'Phase 4D address backfill:/);
    assert.doesNotMatch(squash(sql.slice(sql.indexOf("RAISE NOTICE"))), /fullName|phone|postalCode/);
  });

  it("includes the rollback note and the forward-only policy", () => {
    assert.match(migration, /ROLLBACK/);
    assert.match(migration, /DROP TABLE "Address"/);
  });
});

describe("4D backfill script stays identical to the migration's backfill", () => {
  const statementOf = (text: string) => squash(code(text.slice(text.indexOf('INSERT INTO "Address"'))).split("-- Report what happened")[0]);

  it("the re-runnable script and the migration contain the same INSERT statement", () => {
    const fromScript = statementOf(backfillScript);
    const fromMigration = statementOf(migration).replace(/DO \$\$[\s\S]*$/, "").trim();
    assert.ok(fromScript.length > 1500, "the statement was found");
    assert.equal(fromMigration, fromScript);
  });

  it("is re-runnable: skips users that already have an address, and never touches legacy or orders", () => {
    const sql = sqlCode(backfillScript);
    assert.match(squash(sql), /NOT EXISTS \(SELECT 1 FROM "Address" existing WHERE existing\."userId" = u\."id"\)/);
    assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\b|\bDROP\b|"Order"/i);
  });

  it("does not invent anything: no label, no default text, coordinates only as a valid pair", () => {
    const flat = squash(sqlCode(backfillScript));
    assert.doesNotMatch(flat, /"label"/);
    assert.match(flat, /"latN" BETWEEN 21\.5 AND 32 AND "lngN" BETWEEN 24\.5 AND 37|f\."latN" BETWEEN 21\.5 AND 32 AND f\."lngN" BETWEEN 24\.5 AND 37/);
  });
});

describe("4D Prisma schema", () => {
  it("defines Address owned by one user, with no relation to Order or Payment", () => {
    const address = modelBlock("Address");
    assert.match(address, /user\s+User\s+@relation\(fields: \[userId\], references: \[id\], onDelete: Cascade\)/);
    assert.doesNotMatch(address, /\bOrder\b|\bPayment\b/);
    for (const unrelated of ["Order", "Payment", "OrderItem"]) {
      if (schema.includes(`model ${unrelated} {`)) assert.doesNotMatch(modelBlock(unrelated), /\bAddress\b/, `${unrelated} must not reference Address`);
    }
  });

  it("keeps the legacy User.address column and the order snapshot column untouched", () => {
    assert.match(modelBlock("User"), /address\s+Json\?\s+@db\.Json/);
    assert.match(modelBlock("Order"), /shippingAddress\s+Json\s+@db\.Json/);
  });

  it("documents the raw-SQL constraints that future migrations must preserve", () => {
    const address = modelBlock("Address");
    for (const name of ["Address_one_default_per_user", "Address_coordinates_pair_check", "Address_latitude_range_check", "Address_longitude_range_check", "Address_map_metadata_requires_pin_check"]) {
      assert.ok(address.includes(name) || schema.includes(name), name);
    }
  });
});

describe("4D data layer: every operation is scoped to the authenticated owner", () => {
  const body = code(book);

  it("every exported operation takes the owner's userId as its first argument", () => {
    const exported = [...body.matchAll(/export async function (\w+)\(\s*(\w+)\s*:\s*string/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(exported.map(([name]) => name).sort(), ["createAddress", "deleteAddress", "getAddress", "getCheckoutAddressState", "getSavedAddress", "listAddresses", "saveAddressIfNew", "saveProfileAddress", "setDefaultAddress", "updateAddress"]);
    for (const [name, param] of exported) assert.equal(param, "userId", `${name} takes userId first`);
  });

  it("every Address query or write names userId in its filter (no unscoped lookups, no bare-id updates or deletes)", () => {
    const calls = [...body.matchAll(/\.address\.(findFirst|findMany|findUnique|update|updateMany|delete|deleteMany|count|create)\(/g)];
    assert.ok(calls.length >= 15, "the data layer's Address calls were found");
    for (const call of calls) {
      let depth = 0;
      let end = call.index! + call[0].length - 1;
      for (; end < body.length; end += 1) {
        if (body[end] === "(") depth += 1;
        if (body[end] === ")") { depth -= 1; if (depth === 0) break; }
      }
      const text = body.slice(call.index!, end + 1);
      assert.match(text, /\buserId\b/, `unscoped Address.${call[1]}: ${text.slice(0, 90)}`);
    }
  });

  it("serializes each customer's mutations with a row lock on their User row", () => {
    assert.match(body, /SELECT "id" FROM "User" WHERE "id" = \$\{userId\}::uuid FOR UPDATE/);
    assert.equal((body.match(/withUserLock\(userId/g) ?? []).length, 6, "create, update, delete, set-default, profile save and the checkout save (Phase 4E) all lock");
  });

  it("never logs or returns address contents or database error text", () => {
    assert.doesNotMatch(body, /console\.|reportServerError|JSON\.stringify|error\.message/);
  });

  it("deleting the last address clears the legacy copy, so the fallback cannot resurrect it", () => {
    assert.match(body, /if \(remaining === 0\) \{\s*await tx\.user\.update\(\{ where: \{ id: userId \}, data: \{ address: Prisma\.DbNull \} \}\);/);
  });

  it("promotes the most recently updated remaining address, with a stable id tie-break", () => {
    assert.match(body, /REPLACEMENT_ORDER = \[\{ updatedAt: "desc" as const \}, \{ id: "asc" as const \}\]/);
  });

  it("falls back to the legacy column only for customers with NO address rows", () => {
    const fn = body.slice(body.indexOf("export async function getSavedAddress"));
    assert.ok(fn.indexOf("if (row)") < fn.indexOf("prisma.user.findUnique"));
    assert.match(fn, /if \(row\) \{[\s\S]*?return parsed\.success \? parsed\.data : undefined;\s*\}/);
  });
});

describe("4D Server Actions: authentication, ownership and curated results", () => {
  const body = code(actions);

  it("exposes only the four mutations, all async (listing is a server-side data function, not a public action)", () => {
    const exports = [...body.matchAll(/^export (async function|type|const|function) (\w+)/gm)].map((m) => `${m[1]} ${m[2]}`);
    assert.deepEqual(exports.sort(), [
      "async function createAddressAction", "async function deleteAddressAction", "async function setDefaultAddressAction",
      "async function updateAddressAction", "type AddressActionState",
    ]);
  });

  it("authenticates before doing anything else, in every action", () => {
    for (const name of ["createAddressAction", "updateAddressAction", "deleteAddressAction", "setDefaultAddressAction"]) {
      const start = body.indexOf(`export async function ${name}`);
      const fn = body.slice(start, body.indexOf("\nexport async function", start + 10) === -1 ? undefined : body.indexOf("\nexport async function", start + 10));
      assert.match(fn.split("\n").slice(0, 3).join("\n"), /const userId = await sessionUserId\(\);/, name);
      assert.match(fn.split("\n").slice(0, 4).join("\n"), /if \(!userId\) return \{ success: false, message: SIGN_IN \}/, name);
    }
  });

  it("derives the owner only from the session; no client-submitted user id is ever read", () => {
    assert.match(body, /const session = await auth\(\);\s*return session\?\.user\?\.id;/);
    assert.doesNotMatch(body, /formData\.get\(["']userId["']\)|\.get\(["']user["']\)|\bowner\b/);
    assert.equal((body.match(/formData\.get\("/g) ?? []).every(Boolean), true);
    const readFields = [...body.matchAll(/formData\.get\("(\w+)"\)/g)].map((m) => m[1]);
    assert.ok(!readFields.includes("userId"));
  });

  it("validates every id as a UUID and every field with Zod before touching the database", () => {
    assert.equal((body.match(/addressIdSchema\.safeParse\(formData\.get\("addressId"\)\)/g) ?? []).length, 3);
    assert.equal((body.match(/addressBookSchema\.safeParse/g) ?? []).length, 1);
    assert.equal((body.match(/parseAddressForm\(formData\)/g) ?? []).length, 2);
  });

  it("returns curated messages only, and logs failures without address contents", () => {
    assert.doesNotMatch(body, /error\.message|error\.stack|String\(error\)|JSON\.stringify|console\./);
    assert.match(body, /reportServerError\(event, \{ userId \}, error\)/);
    assert.doesNotMatch(body, /reportServerError\([^)]*(formData|parsed|address)/);
  });

  it("revalidates the account, profile and checkout paths after every successful mutation", () => {
    assert.match(body, /revalidatePath\("\/account\/addresses"\);\s*revalidatePath\("\/account\/profile"\);\s*revalidatePath\("\/checkout"\);/);
    assert.equal((body.match(/revalidateAddressPaths\(\)/g) ?? []).length, 5, "one definition call site + the four mutations");
  });

  it("every message the actions return has an Arabic translation", () => {
    const messages = [...new Set([...body.matchAll(/(?:message: |SIGN_IN = |CORRECT_FIELDS = |fallback: string|"(You can save[^"]*|We couldn't find[^"]*|Address [a-z]+\.|Default address updated\.|Unable to [^"]*|Your addresses changed[^"]*))/g)])];
    assert.ok(messages.length > 0);
    const en = getTranslations("en") as Record<string, string>;
    const ar = getTranslations("ar") as Record<string, string>;
    const keyOf = (text: string) => Object.keys(en).find((key) => en[key] === text);
    for (const text of ["Address saved.", "Address updated.", "Address deleted.", "Default address updated.", "You can save up to 10 addresses. Delete one to add another.", "We couldn't find that address.", "Please sign in to manage your addresses.", "Unable to save your address right now. Please try again.", "Unable to delete your address right now. Please try again.", "Unable to change your default address right now. Please try again.", "Your addresses changed at the same time. Please try again.", "Please correct the highlighted fields.", "Label must be 40 characters or fewer"]) {
      const key = keyOf(text);
      assert.ok(key, `translation key exists for "${text}"`);
      assert.ok(ar[key!] && ar[key!] !== text, `Arabic exists for "${text}"`);
      assert.ok(body.includes(text) || read("lib/validators.ts").includes(text) || text === "Please correct the highlighted fields.", `"${text}" is really used`);
    }
  });
});

describe("4D the legacy writers are gone and the legacy readers go through the address book", () => {
  it("checkout no longer overwrites the customer's saved address after an order", () => {
    assert.doesNotMatch(code(orderActions), /user\.update|\.user\.update/);
    assert.doesNotMatch(code(orderActions), /data: \{ address/);
    assert.match(orderActions, /deliberately NOT written back/);
    // The order still gets its own immutable snapshot.
    assert.match(code(orderActions), /shippingAddress: address/);
  });

  it("the profile saves the name on the user and the address in the address book (default row, in place)", () => {
    const body = code(profileActions);
    assert.match(body, /saveProfileAddress\(\s*session\.user\.id,\s*name,/);
    assert.doesNotMatch(body, /prisma\.user\.update/);
    assert.doesNotMatch(body, /data: \{ name, address \}/);
    assert.match(body, /readLocationFields\(formData\)/);
  });

  it("the checkout and profile pages read the default address (legacy fallback lives in getSavedAddress only)", () => {
    for (const page of ["app/(root)/checkout/page.tsx", "app/(root)/account/profile/page.tsx"]) {
      const body = code(read(page));
      // Phase 4E: checkout reads through `getCheckoutAddressState`, which calls `getSavedAddress` itself and
      // only for a customer with no saved addresses; the profile still calls `getSavedAddress` directly.
      const reader = page.includes("checkout") ? /getCheckoutAddressState\(session\.user\.id\)/ : /getSavedAddress\(session\.user\.id\)/;
      assert.match(body, reader, page);
      assert.doesNotMatch(body, /user\??\.address|address: true/, page);
    }
    assert.match(code(book), /const prefill = initial \? addressViewToShipping\(initial\) : await getSavedAddress\(userId\);/);
  });

  it("nothing outside the address book touches the legacy column", () => {
    for (const file of ["lib/actions/order.actions.ts", "lib/actions/profile.actions.ts", "app/(root)/checkout/page.tsx", "app/(root)/account/profile/page.tsx", "components/checkout/checkout-form.tsx", "components/account/profile-form.tsx"]) {
      assert.doesNotMatch(code(read(file)), /\.user\.(update|upsert)\([^)]*address/, file);
    }
  });
});

describe("4D customer UI", () => {
  const book = read("components/account/address-book.tsx");
  const formSource = read("components/account/address-form.tsx");
  const page = read("app/(root)/account/addresses/page.tsx");
  const layout = read("app/(root)/account/layout.tsx");

  it("is reachable from the account navigation at /account/addresses, behind sign-in", () => {
    assert.match(layout, /href="\/account\/addresses"/);
    assert.match(layout, /\{t\.addressBookNav\}/);
    assert.match(page, /redirect\("\/auth\/signin\?callbackUrl=\/account\/addresses"\)/);
    assert.match(page, /listAddresses\(session\.user\.id\)/);
  });

  it("never shows coordinates as address text, only that a pin is saved", () => {
    for (const source of [book, formSource]) assert.doesNotMatch(code(source), /\.latitude|\.longitude|toFixed/);
    assert.match(book, /t\.addressPinSaved/);
  });

  it("uses a localized fallback for a missing label and never stores one", () => {
    assert.match(book, /address\.label \?\? t\.savedAddressFallback/);
    assert.doesNotMatch(formSource, /savedAddressFallback/);
    assert.match(formSource, /initialAddressFormValues\(address/);
    assert.match(read("lib/addresses/form-state.ts"), /label: address\?\.label \?\? ""/);
  });

  it("identifies the default, and offers set-default only on non-default addresses", () => {
    assert.match(book, /address\.isDefault \? \(/);
    assert.match(book, /t\.defaultLabel/);
    assert.match(book, /!address\.isDefault \? <SetDefaultControl/);
  });

  it("confirms deletion in an accessible two-step group, focusing the safe choice, and explains orders are unaffected", () => {
    assert.match(book, /role="group" aria-labelledby=\{`confirm-delete-\$\{addressId\}`\}/);
    assert.match(book, /autoFocus/);
    assert.match(book, /t\.confirmDeleteBody/);
  });

  it("covers empty, loading/pending, success and error states", () => {
    assert.match(book, /addresses\.length === 0/);
    assert.match(book, /t\.noAddressesTitle/);
    assert.match(book, /role="status" aria-live="polite"/);
    assert.match(book, /role="alert"/);
    assert.match(book, /pending \? t\.savingEllipsis : t\.setAsDefault/);
    assert.match(book, /pending \? t\.addressDeleting : t\.confirmDeleteYes/);
  });

  it("the form keeps typed values on a failed save: controlled fields and a take-over submit, no automatic reset", () => {
    assert.doesNotMatch(formSource, /defaultValue|defaultChecked/);
    assert.match(formSource, /useReducer\(addressFormReducer, null, \(\) => initialAddressFormValues\(address, \{ fullName: defaultFullName \}\)\)/);
    assert.match(formSource, /event\.preventDefault\(\);[\s\S]*startTransition\(\(\) => formAction\(data\)\)/);
    assert.match(formSource, /if \(pending \|\| submittingRef\.current\) return;/);
    assert.doesNotMatch(formSource, /\.reset\(|requestFormReset|eslint-disable/);
  });

  it("reuses the single existing map picker (no second map implementation) and sends its fields with the form", () => {
    assert.match(formSource, /<LocationPicker\s+initialLocation=\{address\?\.location \?\? undefined\}/);
    assert.doesNotMatch(code(formSource) + code(book), /google\.maps|createMapPickerController|useGoogleMapsLoader/);
  });

  it("uses logical (RTL-safe) spacing, semantic tokens and labelled controls", () => {
    for (const source of [book, formSource]) {
      assert.doesNotMatch(source, /\b(ml|mr|pl|pr|left|right)-\d|text-left|text-right/, "physical-direction utilities break RTL");
      assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|\b(bg|text|border)-(red|green|blue|gray|slate)-\d/, "use semantic tokens");
    }
    assert.match(formSource, /aria-labelledby="address-form-title"/);
    assert.match(formSource, /aria-invalid=\{Boolean\(error\)\}/);
    assert.match(book, /<ul aria-label=\{t\.addressListLabel\}/);
    assert.match(formSource, /htmlFor=\{name\}/);
  });

  it("every UI string exists in English and Arabic and is really translated", () => {
    const keys = ["addressBookNav", "addressBookTitle", "addressBookIntro", "addressListLabel", "addAddress", "addressFormAddTitle", "addressFormEditTitle", "deleteAddressButton", "setAsDefault", "savedAddressFallback", "addressLabelField", "addressLabelHome", "addressLabelWork", "addressLabelOther", "addressLabelHint", "addressPhoneOptional", "addressMakeDefault", "saveAddress", "addressPinSaved", "noAddressesTitle", "noAddressesBody", "confirmDeleteTitle", "confirmDeleteBody", "confirmDeleteYes", "keepAddress", "addressDeleting"] as const;
    const en = getTranslations("en");
    const ar = getTranslations("ar");
    for (const key of keys) {
      assert.ok(en[key].trim() && ar[key].trim(), key);
      assert.notEqual(en[key], ar[key], `${key} differs between languages`);
      assert.match(ar[key], /[\u0600-\u06FF]/, `${key} contains Arabic text`);
    }
    const used = new Set([...(book + formSource).matchAll(/\bt\.(\w+)/g)].map((m) => m[1]));
    for (const key of used) assert.ok(key in en && key in ar, `used key ${key} exists in both languages`);
  });
});
