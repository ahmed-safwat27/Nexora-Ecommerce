import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { getSafeLocale, isRtl, LOCALES } from "../lib/i18n";

describe("locale helpers", () => {
  it("accepts only the supported locales and defaults safely", () => {
    assert.deepEqual(LOCALES, ["en", "ar"]);
    assert.equal(getSafeLocale("ar"), "ar");
    assert.equal(getSafeLocale("fr"), "en");
    assert.equal(getSafeLocale(undefined), "en");
  });

  it("marks Arabic as RTL and English as LTR", () => {
    assert.equal(isRtl("ar"), true);
    assert.equal(isRtl("en"), false);
    assert.equal(isRtl(undefined), false);
  });
});
