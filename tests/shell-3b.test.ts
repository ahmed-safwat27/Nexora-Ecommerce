import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (f: string) => readFileSync(f, "utf8");

describe("Sheet direction handling", () => {
  const sheet = read("components/ui/sheet.tsx");
  it("keeps the physical left/right/top/bottom variants for existing callers", () => {
    for (const side of ["left", "right", "top", "bottom"]) assert.match(sheet, new RegExp(`data-\\[side=${side}\\]:`));
    assert.match(sheet, /side = "right"/); // default unchanged
  });
  it("adds logical start/end variants with logical edges and borders", () => {
    assert.match(sheet, /data-\[side=start\]:start-0/);
    assert.match(sheet, /data-\[side=start\]:border-e/);
    assert.match(sheet, /data-\[side=end\]:end-0/);
    assert.match(sheet, /data-\[side=end\]:border-s/);
  });
  it("slide-in/out offsets flip with the reading direction", () => {
    // end sheet: enters from the right in LTR, from the left in RTL (and vice versa for start)
    assert.match(sheet, /data-\[side=end\]:ltr:data-starting-style:translate-x-\[2\.5rem\]/);
    assert.match(sheet, /data-\[side=end\]:rtl:data-starting-style:translate-x-\[-2\.5rem\]/);
    assert.match(sheet, /data-\[side=start\]:ltr:data-starting-style:translate-x-\[-2\.5rem\]/);
    assert.match(sheet, /data-\[side=start\]:rtl:data-starting-style:translate-x-\[2\.5rem\]/);
  });
  it("close button stays on the logical end corner", () => {
    assert.match(sheet, /absolute top-3 end-3/);
  });
  it("the header drawer uses the logical side instead of a locale ternary", () => {
    const menu = read("components/shared/header/menu.tsx");
    assert.match(menu, /<SheetContent side="end"/);
    assert.equal(/isRtl/.test(menu), false);
  });
  it("other Sheet callers are unchanged (checkout location picker still uses bottom)", () => {
    assert.match(read("components/checkout/location-picker.tsx"), /<SheetContent side="bottom"/);
  });
});

describe("header shell", () => {
  const menu = read("components/shared/header/menu.tsx");
  it("renders the shared CartLink in desktop and tablet/mobile positions and no duplicate inline cart links", () => {
    assert.equal((menu.match(/<CartLink /g) ?? []).length, 2);
    assert.equal(/ShoppingBagIcon/.test(menu), false);
  });
  it("marks the current destination with aria-current in both navigations", () => {
    assert.equal((menu.match(/aria-current=\{active \? "page" : undefined\}/g) ?? []).length, 2);
  });
  it("uses no physical left/right utilities", () => {
    for (const f of ["components/shared/header/menu.tsx", "components/shared/header/cart-link.tsx", "components/shared/header/index.tsx", "components/footer.tsx"]) {
      assert.equal(/\b(?:ml|mr|pl|pr|left|right)-\S|text-(?:left|right)\b/.test(read(f)), false, `${f} has a physical direction utility`);
    }
  });
  it("keeps the logo at its intrinsic aspect ratio (1232x202)", () => {
    const header = read("components/shared/header/index.tsx");
    const m = header.match(/width=\{(\d+)\}\s+height=\{(\d+)\}/);
    assert.ok(m);
    assert.ok(Math.abs(Number(m[1]) / Number(m[2]) - 1232 / 202) < 0.05);
  });
});

describe("theme and language switchers", () => {
  it("theme menu uses radio items so the active choice is exposed", () => {
    const src = read("components/shared/header/mode-toggle.tsx");
    assert.match(src, /DropdownMenuRadioGroup/);
    assert.equal((src.match(/<DropdownMenuRadioItem value=/g) ?? []).length, 3);
    assert.match(src, /aria-label=\{t\.chooseColorTheme\}/);
  });
  it("language menu stays open on failure (error visible) and keeps current-language semantics", () => {
    const src = read("components/shared/header/language-switcher.tsx");
    assert.match(src, /closeOnClick=\{false\}/);
    assert.match(src, /aria-current=/);
    assert.match(src, /setOpen\(false\)/);
  });
});

describe("footer", () => {
  const footer = read("components/footer.tsx");
  it("uses only footer tokens (no hex, zinc, white, black)", () => {
    assert.equal(/#[0-9a-fA-F]{3,8}\b|\b(?:text|bg|border)-(?:zinc|white|black|gray|slate)/.test(footer), false);
  });
  it("labels each link group and keeps every previous destination", () => {
    assert.equal((footer.match(/aria-labelledby/g) ?? []).length, 1); // rendered once per group via map
    for (const href of ["/search", "/categories", "/cart", "/account/orders", "/account/profile"]) assert.ok(footer.includes(`"${href}"`), href);
    assert.match(footer, /lang="en"/);
  });
});
