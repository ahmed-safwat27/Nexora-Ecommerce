import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseOptionalLocation } from "../lib/commerce/location";

function formDataWith(entries: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [key, value] of Object.entries(entries)) formData.set(key, value);
  return formData;
}

describe("parseOptionalLocation", () => {
  it("returns undefined when no location fields are submitted (manual checkout)", () => {
    const formData = formDataWith({ fullName: "Test User" });
    assert.equal(parseOptionalLocation(formData), undefined);
  });

  it("parses a valid confirmed Egypt location with formatted address and place ID", () => {
    const formData = formDataWith({
      latitude: "30.0444",
      longitude: "31.2357",
      formattedAddress: "Downtown Cairo, Egypt",
      placeId: "ChIJx8RH2n0FQBQRHIRIz-l1D2E",
    });
    const location = parseOptionalLocation(formData);
    assert.ok(location);
    assert.equal(location?.latitude, 30.0444);
    assert.equal(location?.longitude, 31.2357);
    assert.equal(location?.formattedAddress, "Downtown Cairo, Egypt");
    assert.equal(location?.placeId, "ChIJx8RH2n0FQBQRHIRIz-l1D2E");
  });

  it("parses a valid location with only coordinates (no reverse-geocoded address)", () => {
    const formData = formDataWith({ latitude: "30.0444", longitude: "31.2357" });
    const location = parseOptionalLocation(formData);
    assert.ok(location);
    assert.equal(location?.formattedAddress, undefined);
    assert.equal(location?.placeId, undefined);
  });

  it("drops latitude submitted without longitude", () => {
    const formData = formDataWith({ latitude: "30.0444" });
    assert.equal(parseOptionalLocation(formData), undefined);
  });

  it("drops longitude submitted without latitude", () => {
    const formData = formDataWith({ longitude: "31.2357" });
    assert.equal(parseOptionalLocation(formData), undefined);
  });

  it("drops an invalid latitude instead of failing", () => {
    const formData = formDataWith({ latitude: "999", longitude: "31.2357" });
    assert.equal(parseOptionalLocation(formData), undefined);
  });

  it("drops an invalid longitude instead of failing", () => {
    const formData = formDataWith({ latitude: "30.0444", longitude: "999" });
    assert.equal(parseOptionalLocation(formData), undefined);
  });

  it("drops coordinates outside Egypt's delivery area instead of failing", () => {
    // Tokyo — a valid lat/lng pair globally, but nowhere near Egypt.
    const formData = formDataWith({ latitude: "35.6762", longitude: "139.6503" });
    assert.equal(parseOptionalLocation(formData), undefined);
  });

  it("ignores blank location fields the same as absent ones", () => {
    const formData = formDataWith({ latitude: "", longitude: "" });
    assert.equal(parseOptionalLocation(formData), undefined);
  });
});
