import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { slugify } from "../lib/slug";

describe("slugify", () => {
  it("lowercases, hyphenates, and strips punctuation", () => {
    assert.equal(slugify("Nike Air Max 270"), "nike-air-max-270");
    assert.equal(slugify("Men's Running Shoes!"), "men-s-running-shoes");
  });
  it("collapses repeated separators and trims leading/trailing hyphens", () => {
    assert.equal(slugify("  --Extra   Spaces--  "), "extra-spaces");
  });
  it("removes diacritics", () => {
    assert.equal(slugify("Café Décor"), "cafe-decor");
  });
  it("produces a slug matching the server's slugSchema pattern", () => {
    assert.match(slugify("Á Very Ünïcödé Ñame"), /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });
});
