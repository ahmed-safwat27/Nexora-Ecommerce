import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildGoogleMapsScriptUrl,
  createGoogleMapsLoader,
  GOOGLE_MAPS_CALLBACK_NAME,
  GOOGLE_MAPS_SCRIPT_ATTRIBUTE,
  GoogleMapsLoadError,
  isRetryableFailure,
  type GoogleMapsFailureReason,
  type MapsDocument,
  type MapsScriptElement,
  type MapsWindow,
} from "../lib/maps/google-maps-loader";

/* -------------------------------------------------------------------------- */
/* Fakes — no real key, network or DOM is involved anywhere in this file.     */
/* -------------------------------------------------------------------------- */

type FakeScript = MapsScriptElement & { attrs: Map<string, string>; removed: boolean };

function fakeScript(): FakeScript {
  const attrs = new Map<string, string>();
  const script: FakeScript = {
    src: "",
    async: false,
    onerror: null,
    attrs,
    removed: false,
    setAttribute: (name, value) => { attrs.set(name, value); },
    remove: () => { script.removed = true; },
  };
  return script;
}

type Harness = {
  win: MapsWindow;
  scripts: FakeScript[];
  imported: string[];
  loader: ReturnType<typeof createGoogleMapsLoader>;
  /** What the real bootstrap does when Google's script finishes: define importLibrary, then call the callback. */
  googleFinishesLoading: (options?: { failImport?: string; omitClass?: string }) => void;
};

function harness(options: { apiKey?: string; timeoutMs?: number; nonce?: string; noWindow?: boolean; preloaded?: boolean } = {}): Harness {
  const win: MapsWindow = {};
  const scripts: FakeScript[] = [];
  const imported: string[] = [];
  const doc: MapsDocument = {
    createElement: () => fakeScript(),
    head: { appendChild: (node) => { scripts.push(node as FakeScript); } },
    querySelector: (selector) => {
      if (selector === "script[nonce]") return options.nonce ? { nonce: options.nonce } : null;
      if (selector === `script[${GOOGLE_MAPS_SCRIPT_ATTRIBUTE}]`) return scripts.find((s) => !s.removed) ?? null;
      return null;
    },
  };

  function installGoogle(opts: { failImport?: string; omitClass?: string } = {}) {
    const maps: NonNullable<NonNullable<MapsWindow["google"]>["maps"]> = {};
    maps.importLibrary = async (name: string) => {
      imported.push(name);
      if (opts.failImport === name) throw new Error(`cannot import ${name}`);
      if (name === "maps") {
        if (opts.omitClass !== "Map") maps.Map = function Map() {};
        if (opts.omitClass !== "Marker") maps.Marker = function Marker() {};
      }
      if (name === "geocoding" && opts.omitClass !== "Geocoder") maps.Geocoder = function Geocoder() {};
      return {};
    };
    win.google = { maps };
  }

  if (options.preloaded) installGoogle();

  const loader = createGoogleMapsLoader({
    getApiKey: () => options.apiKey ?? "TEST_KEY",
    getWindow: () => (options.noWindow ? undefined : win),
    getDocument: () => (options.noWindow ? undefined : doc),
    timeoutMs: options.timeoutMs ?? 5_000,
  });

  return {
    win, scripts, imported, loader,
    googleFinishesLoading: (opts) => {
      installGoogle(opts);
      win.__nexoraGoogleMapsReady?.();
    },
  };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function reasonOf(promise: Promise<unknown>): Promise<GoogleMapsFailureReason> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof GoogleMapsLoadError, "failures are typed GoogleMapsLoadError");
    return error.reason;
  }
  assert.fail("expected the load to fail");
}

/* -------------------------------------------------------------------------- */

describe("4A loader: script URL", () => {
  it("uses loading=async with the documented callback, never a library list that onload could race", () => {
    const url = new URL(buildGoogleMapsScriptUrl({ apiKey: "K", language: "ar" }));
    assert.equal(url.origin + url.pathname, "https://maps.googleapis.com/maps/api/js");
    assert.equal(url.searchParams.get("loading"), "async");
    assert.equal(url.searchParams.get("callback"), GOOGLE_MAPS_CALLBACK_NAME);
    assert.equal(url.searchParams.get("key"), "K");
    assert.equal(url.searchParams.get("language"), "ar");
    assert.equal(url.searchParams.get("region"), "EG");
  });

  it("encodes the key and ignores a malformed language instead of injecting parameters", () => {
    const url = new URL(buildGoogleMapsScriptUrl({ apiKey: "a&b=c", language: "ar&key=evil" }));
    assert.equal(url.searchParams.get("key"), "a&b=c");
    assert.equal(url.searchParams.has("language"), false);
    assert.equal(url.searchParams.getAll("key").length, 1);
  });
});

describe("4A loader: missing key and non-browser environments", () => {
  it("rejects with missing-key and never injects a script", async () => {
    const h = harness({ apiKey: "   " });
    assert.equal(await reasonOf(h.loader.load()), "missing-key");
    assert.equal(h.scripts.length, 0);
  });

  it("a missing key is not cached: configuring it later works", async () => {
    let key = "";
    const h = harness();
    const loader = createGoogleMapsLoader({ getApiKey: () => key, getWindow: () => h.win, getDocument: () => ({
      createElement: () => fakeScript(), head: { appendChild: (n) => { h.scripts.push(n as FakeScript); } }, querySelector: () => null,
    }), timeoutMs: 1_000 });
    assert.equal(await reasonOf(loader.load()), "missing-key");
    key = "TEST_KEY";
    const pending = loader.load();
    assert.equal(h.scripts.length, 1);
    h.googleFinishesLoading();
    await pending;
  });

  it("without window/document (SSR) it rejects with init-failure instead of throwing", async () => {
    const h = harness({ noWindow: true });
    let thrown: unknown;
    let promise: Promise<void> | undefined;
    try { promise = h.loader.load(); } catch (error) { thrown = error; }
    assert.equal(thrown, undefined, "load() must never throw synchronously");
    assert.equal(await reasonOf(promise!), "init-failure");
  });
});

describe("4A loader: readiness (the race-condition fix)", () => {
  it("is not ready when the script has merely been added; only the callback + library import make it ready", async () => {
    const h = harness();
    let settled = false;
    const pending = h.loader.load().then(() => { settled = true; });
    assert.equal(h.scripts.length, 1);
    assert.equal(h.scripts[0].async, true);
    await tick();
    assert.equal(settled, false, "must not resolve before Google calls the callback");
    h.googleFinishesLoading();
    await pending;
    assert.equal(settled, true);
  });

  it("imports exactly the libraries Nexora uses and exposes the classes before resolving", async () => {
    const h = harness();
    const pending = h.loader.load();
    h.googleFinishesLoading();
    await pending;
    assert.deepEqual([...h.imported].sort(), ["geocoding", "maps"]);
    const maps = h.win.google?.maps;
    assert.equal(typeof maps?.Map, "function");
    assert.equal(typeof maps?.Marker, "function");
    assert.equal(typeof maps?.Geocoder, "function");
  });

  it("does not report ready when the callback fires but importLibrary() is missing", async () => {
    const h = harness();
    const pending = h.loader.load();
    h.win.google = { maps: {} };
    h.win.__nexoraGoogleMapsReady?.();
    assert.equal(await reasonOf(pending), "init-failure");
  });

  it("does not report ready when a library import rejects", async () => {
    const h = harness();
    const pending = h.loader.load();
    h.googleFinishesLoading({ failImport: "geocoding" });
    assert.equal(await reasonOf(pending), "init-failure");
  });

  it("does not report ready when a required class is still undefined after import", async () => {
    for (const omitClass of ["Map", "Marker", "Geocoder"]) {
      const h = harness();
      const pending = h.loader.load();
      h.googleFinishesLoading({ omitClass });
      assert.equal(await reasonOf(pending), "init-failure", `missing ${omitClass}`);
    }
  });

  it("copies the page's CSP nonce onto the injected script so Google can reuse it", async () => {
    const h = harness({ nonce: "abc123" });
    const pending = h.loader.load();
    assert.equal(h.scripts[0].nonce, "abc123");
    assert.equal(h.scripts[0].attrs.get("nonce"), "abc123");
    h.googleFinishesLoading();
    await pending;
  });
});

describe("4A loader: duplicate prevention and shared Promise", () => {
  it("concurrent callers share one Promise and one <script>", async () => {
    const h = harness();
    const a = h.loader.load();
    const b = h.loader.load();
    assert.equal(a, b, "same shared Promise");
    assert.equal(h.scripts.length, 1);
    h.googleFinishesLoading();
    await Promise.all([a, b]);
  });

  it("an already loaded API is never loaded again", async () => {
    const h = harness();
    const first = h.loader.load();
    h.googleFinishesLoading();
    await first;
    const second = h.loader.load();
    await second;
    assert.equal(second, first);
    assert.equal(h.scripts.length, 1);
    assert.equal(h.imported.length, 2, "libraries imported once");
  });

  it("reuses a Google API that something else already bootstrapped (no script injected)", async () => {
    const h = harness({ preloaded: true });
    await h.loader.load();
    assert.equal(h.scripts.length, 0);
    assert.deepEqual([...h.imported].sort(), ["geocoding", "maps"]);
  });

  it("does not inject a second script when another instance's tagged script is still loading", async () => {
    const h = harness();
    // Simulate a script injected by another module instance (e.g. dev hot reload).
    const foreign = fakeScript();
    h.scripts.push(foreign);
    const pending = h.loader.load();
    assert.equal(h.scripts.length, 1, "no additional script");
    await tick();
    h.googleFinishesLoading();
    await pending;
  });
});

describe("4A loader: failures and retry", () => {
  it("script load error → script-error, failed <script> removed, retry injects a fresh one and succeeds", async () => {
    const h = harness();
    const first = h.loader.load();
    h.scripts[0].onerror?.();
    assert.equal(await reasonOf(first), "script-error");
    assert.equal(h.scripts[0].removed, true);
    assert.equal(isRetryableFailure("script-error"), true);

    const retry = h.loader.load();
    assert.notEqual(retry, first);
    assert.equal(h.scripts.length, 2);
    h.googleFinishesLoading();
    await retry;
  });

  it("timeout → timeout, script removed, retryable", async () => {
    const h = harness({ timeoutMs: 15 });
    assert.equal(await reasonOf(h.loader.load()), "timeout");
    assert.equal(h.scripts[0].removed, true);
    const retry = h.loader.load();
    assert.equal(h.scripts.length, 2);
    h.googleFinishesLoading();
    await retry;
  });

  it("a late callback from an abandoned attempt is harmless", async () => {
    const h = harness({ timeoutMs: 10 });
    await reasonOf(h.loader.load());
    assert.doesNotThrow(() => h.win.__nexoraGoogleMapsReady?.());
  });

  it("init-failure is retryable and a retry can succeed", async () => {
    const h = harness();
    const first = h.loader.load();
    h.googleFinishesLoading({ failImport: "maps" });
    assert.equal(await reasonOf(first), "init-failure");
    // The transient problem clears (importLibrary works again), then the customer retries.
    h.googleFinishesLoading();
    const retry = h.loader.load();
    assert.equal(h.scripts.length, 1, "bootstrap already present: no second script");
    await retry;
  });

  it("missing-key and auth-failure are not offered a retry", () => {
    assert.equal(isRetryableFailure("missing-key"), false);
    assert.equal(isRetryableFailure("auth-failure"), false);
  });
});

describe("4A loader: Google authentication errors (gm_authFailure)", () => {
  it("installs the global handler and chains any pre-existing one", async () => {
    let previousCalled = 0;
    const h = harness();
    h.win.gm_authFailure = () => { previousCalled += 1; };
    const pending = h.loader.load();
    h.googleFinishesLoading();
    await pending;
    h.win.gm_authFailure?.();
    assert.equal(previousCalled, 1);
    assert.equal(h.loader.hasAuthFailed(), true);
  });

  it("a failure while loading rejects with auth-failure and is sticky (no further requests)", async () => {
    const h = harness();
    const pending = h.loader.load();
    h.win.gm_authFailure?.();
    assert.equal(await reasonOf(pending), "auth-failure");
    assert.equal(await reasonOf(h.loader.load()), "auth-failure");
    assert.equal(h.scripts.length, 1, "no second script after an auth failure");
  });

  it("a failure after the map is ready notifies subscribers; unsubscribed listeners stay quiet", async () => {
    const h = harness();
    const pending = h.loader.load();
    h.googleFinishesLoading();
    await pending;

    let notified = 0;
    let silent = 0;
    h.loader.onAuthFailure(() => { notified += 1; });
    h.loader.onAuthFailure(() => { silent += 1; })();
    h.win.gm_authFailure?.();
    assert.equal(notified, 1);
    assert.equal(silent, 0);
    assert.equal(await reasonOf(h.loader.load()), "auth-failure");
  });
});
