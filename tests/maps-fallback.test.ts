import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";

import { LocationPicker } from "../components/checkout/location-picker";
import { LocaleProvider } from "../components/shared/locale-provider";
import { getTranslations } from "../lib/i18n";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const picker = read("components/checkout/location-picker.tsx");
const hook = read("lib/hooks/use-google-maps-loader.ts");
const form = read("components/checkout/checkout-form.tsx");
const controller = read("lib/maps/map-picker-controller.ts");
const session = read("lib/maps/location-picker-session.ts");
const geocoding = read("lib/maps/geocoding.ts");

// Typed with optional children so children can be passed as createElement arguments (react/no-children-prop).
const Provider = LocaleProvider as ComponentType<{ locale: "en" | "ar"; children?: ReactNode }>;

function renderPicker(
  locale: "en" | "ar",
  initial?: { latitude: number; longitude: number; formattedAddress?: string },
  addressText = { address: "12 Tahrir St", city: "Cairo" },
) {
  return renderToStaticMarkup(
    createElement(
      Provider,
      { locale },
      createElement(LocationPicker, { initialLocation: initial, addressText, onApplyAddress: () => undefined }),
    ),
  );
}

describe("manual address fallback: picker render", () => {
  it("renders without throwing when Maps is not configured (no key, SSR) in both languages", () => {
    for (const locale of ["en", "ar"] as const) {
      const html = renderPicker(locale);
      assert.ok(html.includes(getTranslations(locale).refineDeliveryLocationOnMap));
      // Map-failure UI is only for after the customer opens the sheet.
      assert.equal(html.includes(getTranslations(locale).mapUnavailable), false);
    }
  });

  it("submits a previously confirmed pin through hidden inputs while it still matches the address text", () => {
    const html = renderPicker("en", { latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Giza" });
    assert.match(html, /name="latitude"[^>]*value="30.0444"|value="30.0444"[^>]*name="latitude"/);
    assert.match(html, /name="longitude"[^>]*value="31.2357"|value="31.2357"[^>]*name="longitude"/);
    assert.match(html, /12 Tahrir St, Giza/);
  });

  it("submits empty coordinate fields (never a partial pair) when there is no pin", () => {
    const html = renderPicker("en");
    assert.match(html, /name="latitude"[^>]*value=""|value=""[^>]*name="latitude"/);
    assert.match(html, /name="longitude"[^>]*value=""|value=""[^>]*name="longitude"/);
  });
});

describe("manual address fallback: failures cannot disturb checkout", () => {
  it("the picker never reads, writes or resets form fields itself", () => {
    for (const source of [picker, controller, session, geocoding]) {
      assert.doesNotMatch(source, /getElementById|querySelector|FormData|\bform\w*\.reset\(|form\.elements|requestSubmit|document\./);
    }
  });

  it("the written address stays editable and required no matter what the map does", () => {
    assert.doesNotMatch(form, /useGoogleMapsLoader|google-maps-loader|window\.google/);
    for (const field of ["fullName", "address", "city", "postalCode", "country", "phone"]) {
      assert.ok(form.includes(`"${field}"`), `field ${field} still rendered by the form`);
    }
    // Phase 4C: every field is controlled by the single form model (the picker reads street and city from it).
    assert.match(form, /value=\{values\[name\]\}/);
    assert.match(form, /onChange=\{\(event\) => editField\(name, event\.target\.value\)\}/);
  });

  it("SDK construction is guarded so it can never reach the route error boundary", () => {
    const tryIndex = picker.indexOf("try {");
    const createIndex = picker.indexOf("createMapPickerController(");
    const catchIndex = picker.indexOf("} catch {", createIndex);
    assert.ok(tryIndex !== -1 && tryIndex < createIndex && catchIndex > createIndex, "controller creation is inside try/catch");
    assert.match(picker, /if \(!cancelled\) setInitFailed\(true\)/);
  });

  it("every failure reason maps to a localized message, with a retry only for retryable ones", () => {
    assert.match(picker, /missing-key[\s\S]*t\.mapNotConfigured/);
    assert.match(picker, /auth-failure[\s\S]*t\.mapAuthFailed/);
    assert.match(picker, /t\.mapLoadFailed/);
    assert.match(picker, /isRetryableFailure\(failureReason\)/);
    assert.match(picker, /role="alert"/);
    assert.match(picker, /t\.writtenAddressStillUsed/);
  });

  it("retry after an initialization failure rebuilds the map: the attempt counter is an effect dependency", () => {
    assert.match(picker, /function handleRetry\(\) \{\s*if \(initFailed\) \{\s*setInitFailed\(false\);\s*setMapAttempt\(\(value\) => value \+ 1\);/);
    assert.match(picker, /\[status, open, mapAttempt, session, markerTitle\]/);
  });

  it("geocoding failures are statuses, not exceptions: every lookup resolves to an outcome", () => {
    assert.match(geocoding, /catch \(error\) \{\s*return isZeroResults\(error\)/);
    assert.doesNotMatch(geocoding, /\bthrow\b/, "geocoding helpers never throw; failures are outcomes");
  });
});

describe("4B lifecycle: the map is built once and never rebuilt by pin moves", () => {
  it("the map-creating effect depends only on sheet/SDK/retry state, never on the pin or the session state", () => {
    const effect = picker.slice(picker.indexOf("// Creates the map exactly once per sheet visit"), picker.indexOf("function handleOpenChange"));
    assert.match(effect, /\[status, open, mapAttempt, session, markerTitle\]/);
    assert.doesNotMatch(effect, /\[[^\]]*\b(draft|picker|confirmed|addressText)\b[^\]]*\]\s*\);/);
  });

  it("the component never constructs Google objects itself; only the controller does", () => {
    assert.doesNotMatch(picker, /new (window\.)?(google\.)?maps\.(Map|Marker)/);
    assert.match(picker, /createMapPickerController\(/);
    assert.match(controller, /new maps\.Map\(/);
    assert.match(controller, /new maps\.Marker\(/);
    assert.equal((controller.match(/new maps\.Map\(/g) ?? []).length, 1);
    assert.equal((controller.match(/new maps\.Marker\(/g) ?? []).length, 1);
  });

  it("cleans up on close/unmount: effect cleanup destroys the controller, detaches the marker and cancels the session", () => {
    assert.match(picker, /session\.attachMarker\(undefined\);\s*controller\.destroy\(\);/);
    assert.match(picker, /useEffect\(\(\) => \(\) => session\.cancel\(\), \[session\]\)/);
    assert.match(picker, /else \{\s*session\.cancel\(\);\s*\}/);
  });

  it("does not suppress React lifecycle lint rules", () => {
    for (const source of [picker, hook, form]) assert.doesNotMatch(source, /eslint-disable/);
  });

  it("the legacy Marker is isolated in the controller (single migration point), with its documented rationale", () => {
    assert.doesNotMatch(picker, /google\.maps\.Marker|new \w*Marker|AdvancedMarker/);
    assert.match(controller, /Marker technology decision/);
    assert.match(controller, /legacy `google\.maps\.Marker`/);
  });
});

describe("4B text safety: the written address changes only on explicit customer action", () => {
  it("onApplyAddress is called from exactly two handlers: explicit apply and explicit undo", () => {
    assert.equal((picker.match(/onApplyAddress\(/g) ?? []).length, 2);
    const apply = picker.slice(picker.indexOf("function handleApplySuggestion"), picker.indexOf("function handleUndo"));
    assert.match(apply, /session\.applySuggestion\(\)/);
    assert.match(apply, /setUndoText\(addressText\.address\)/);
    const undo = picker.slice(picker.indexOf("function handleUndo"), picker.indexOf("function statusMessage"));
    assert.match(undo, /onApplyAddress\(undoText\)/);
  });

  it("the apply buttons are real user-triggered buttons wired to those handlers", () => {
    assert.match(picker, /onClick=\{handleApplySuggestion\}/);
    assert.match(picker, /onClick=\{handleUndo\}/);
    assert.match(picker, /onClick=\{\(\) => session\.dismissSuggestion\(\)\}/);
  });

  it("the session has no way to write text; the picker passes a copy of the form text and receives nothing back", () => {
    // `setAddressText` only REPORTS the form's text to the session; nothing here can write text.
    assert.doesNotMatch(session, /onApplyAddress|\bsetAddress\(|input\.address\s*=|formData|\.value\s*=/);
    assert.match(session, /applySuggestion\(\): string \| undefined/);
  });

  it("an address lookup is an explicit button, never triggered by typing", () => {
    assert.match(picker, /onClick=\{handleFind\}/);
    assert.doesNotMatch(picker, /useEffect\([^)]*findAddress/);
    assert.doesNotMatch(form, /findAddress|geocode/);
  });

  it("only a pin confirmed for the current address text is submitted", () => {
    assert.match(picker, /const submitted = confirmed && !stale \? confirmed\.location : undefined/);
    assert.match(picker, /isPinStale\(confirmed\.snapshot, addressText\)/);
    assert.match(picker, /snapshot: normalizeAddressText\(addressText\)/);
  });

  it("no automatic geolocation anywhere in the picker stack", () => {
    for (const source of [picker, hook, controller, session, geocoding, read("lib/maps/google-maps-loader.ts")]) {
      assert.doesNotMatch(source, /navigator\.geolocation|getCurrentPosition|watchPosition/);
    }
  });
});

describe("4B accessibility: keyboard-operable location controls", () => {
  it("offers non-drag alternatives: find address, place at map center, four nudge buttons, and click/tap to place", () => {
    for (const key of ["mapFindAddress", "mapPlacePinAtCenter"]) assert.match(picker, new RegExp(`t\\.${key}`));
    assert.match(picker, /onClick=\{handlePlaceAtCenter\}/);
    for (const direction of ["north", "south", "east", "west"]) assert.match(picker, new RegExp(`direction: "${direction}"`));
    assert.match(picker, /onClick=\{\(\) => handleNudge\(direction\)\}/);
    assert.match(controller, /map\.addListener\("click"/);
  });

  it("every control is a native <button type=button> (focusable, Enter/Space), icon-only ones carry an accessible name", () => {
    assert.doesNotMatch(picker, /<div[^>]*onClick/);
    assert.match(picker, /aria-label=\{t\[labelKey\]\}/);
    assert.match(picker, /title=\{t\[labelKey\]\}/);
    const buttons = picker.match(/<Button\b[^>]*>/g) ?? [];
    for (const button of buttons.filter((b) => !b.includes("render="))) {
      assert.match(button, /type="button"/, `Button without type=button: ${button}`);
    }
  });

  it("confirm and cancel are keyboard accessible buttons; confirm explains why it is disabled", () => {
    assert.match(picker, /<SheetClose render=\{<Button type="button" variant="outline" \/>\}>\{t\.cancel\}<\/SheetClose>/);
    assert.match(picker, /onClick=\{handleConfirm\}[\s\S]*disabled=\{!ready \|\| !draft\}[\s\S]*aria-describedby=\{ready && !draft \? "map-pin-hint" : undefined\}/);
    assert.match(picker, /id="map-pin-hint"/);
  });

  it("the map region and the marker have accessible names; status changes are announced politely", () => {
    assert.match(picker, /role="region"[\s\S]*aria-label=\{t\.mapRegionLabel\}/);
    assert.match(picker, /labels: \{ markerTitle \}/);
    assert.match(controller, /title: options\.labels\.markerTitle/);
    assert.match(picker, /aria-live="polite"/);
    assert.match(picker, /role="group" aria-label=\{t\.mapNudgeGroupLabel\}/);
  });

  it("nudge arrows keep geographic meaning (left = west) in RTL", () => {
    assert.match(picker, /role="group"[^>]*dir="ltr"/);
  });

  it("keeps the map's own keyboard panning/zoom enabled and tells the customer how to use the keyboard", () => {
    assert.match(controller, /keyboardShortcuts: true/);
    assert.match(picker, /t\.mapKeyboardHelp/);
  });
});

describe("4B messaging: Arabic and English", () => {
  const keys = [
    "mapNotConfigured", "mapAuthFailed", "mapLoadFailed", "tryAgain",
    "mapFindAddress", "mapFindingAddress", "mapFindNeedsAddress", "mapFindNoResult", "mapFindFailed", "mapFindStale",
    "mapOutsideDeliveryArea", "mapInvalidPosition", "mapFoundMoved", "mapFoundApproximate",
    "mapPlacePinAtCenter", "mapNudgeGroupLabel", "mapNudgeNorth", "mapNudgeSouth", "mapNudgeEast", "mapNudgeWest",
    "mapRegionLabel", "mapMarkerTitle", "mapKeyboardHelp", "mapSuggestionLoading", "mapSuggestedAddressTitle",
    "mapCurrentAddressText", "mapUseSuggestedAddress", "mapKeepMyAddress", "mapSuggestionUnchangedNote",
    "mapSuggestionNoResult", "mapSuggestionFailed", "mapAddressUpdated", "mapUndo",
    "mapPinMismatchTitle", "mapPinMismatchBody", "mapKeepPinForAddress", "mapPlacePinFirst",
  ] as const;

  it("every picker message exists in both languages, is non-empty, and is genuinely translated", () => {
    const en = getTranslations("en");
    const ar = getTranslations("ar");
    for (const key of keys) {
      assert.ok(en[key].trim().length > 0, `en.${key}`);
      assert.ok(ar[key].trim().length > 0, `ar.${key}`);
      assert.notEqual(en[key], ar[key], `${key} must differ between languages`);
      assert.match(ar[key], /[\u0600-\u06FF]/, `ar.${key} contains Arabic text`);
    }
  });

  it("every message the picker renders is one of the translated keys", () => {
    const used = new Set([...picker.matchAll(/\bt(?:\.|\[")(map[A-Za-z]+|tryAgain)/g)].map((m) => m[1]));
    for (const key of used) assert.ok((keys as readonly string[]).includes(key) || key === "mapLocationSelected" || key === "mapUnavailable", `untested message key: ${key}`);
  });

  it("failure notices reassure that the written address is still used", () => {
    for (const locale of ["en", "ar"] as const) {
      const t = getTranslations(locale);
      assert.ok(t.mapSuggestionNoResult.length > 0 && t.mapSuggestionFailed.length > 0 && t.writtenAddressStillUsed.length > 0);
    }
  });
});

describe("loader hook: unmount safety and SSR safety", () => {
  it("guards every post-await state update with a cancelled flag and unsubscribes on cleanup", () => {
    assert.match(hook, /let cancelled = false/);
    assert.equal((hook.match(/if \(cancelled\)/g) ?? []).length >= 3, true);
    assert.match(hook, /cancelled = true;\s*unsubscribe\(\);/);
  });

  it("touches window/document only lazily behind typeof guards (no access at import time)", () => {
    const offenders = hook
      .split("\n")
      .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*") && !line.trim().startsWith("/*"))
      .filter((line) => /\b(window|document)\b/.test(line))
      .filter((line) => !/typeof (window|document) === "undefined"/.test(line));
    assert.deepEqual(offenders, [], "unguarded browser global access in the hook");
    assert.match(hook, /"use client"/);
    assert.match(hook, /createGoogleMapsLoader\(/);
  });

  it("only loads while enabled (the sheet is open), never on checkout page load", () => {
    assert.match(hook, /if \(!enabled\) return;/);
    assert.match(picker, /useGoogleMapsLoader\(open, locale\)/);
  });
});
