import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync("app/asset/styles/globals.css", "utf8");

describe("Nexora design tokens", () => {
  it("keeps the approved dark-first brand palette in the root theme", () => {
    const expectedTokens = {
      primary: "#8a2be2",
      secondary: "#00bfff",
      accent: "#ff8c00",
      background: "#0d0d0d",
      card: "#161616",
      "surface-2": "#1e1e1e",
      border: "#2a2a2a",
      foreground: "#ffffff",
      "muted-foreground": "#b3b3b3",
    };

    for (const [token, value] of Object.entries(expectedTokens)) {
      assert.match(css, new RegExp(`--${token}:\\s*${value.replace("#", "\\#")}`));
    }
  });

  it("provides an explicit light override and reduced-motion fallback", () => {
    assert.match(css, /\.light\s*\{/);
    assert.match(css, /prefers-reduced-motion:\s*reduce/);
  });
});
