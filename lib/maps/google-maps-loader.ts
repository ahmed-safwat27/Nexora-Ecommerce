/**
 * Framework-free Google Maps JavaScript API loader (Phase 4A).
 *
 * Why this exists
 * ---------------
 * The previous loader resolved on the <script> `load` event while requesting
 * `loading=async`. Google documents that with `loading=async` the API is NOT
 * guaranteed to be usable at script `load`: code must run from the `callback`
 * parameter and then pull each library in with
 * `google.maps.importLibrary()` (Dynamic Library Import). Constructing
 * `google.maps.Map` straight from `onload` could therefore throw and — because
 * it ran inside a React effect — take down the whole checkout page.
 *
 * What this module guarantees
 * ---------------------------
 * - "Ready" means the libraries Nexora uses were actually imported and the
 *   classes exist (`Map`, `Marker`, `Geocoder`), not merely that bytes arrived.
 * - One shared in-flight Promise per page: concurrent callers never inject a
 *   second script, and a loaded API is never loaded again.
 * - Every failure is a typed `GoogleMapsLoadError` with a `reason`; `load()`
 *   never throws synchronously and never touches browser globals at import
 *   time, so it is safe to import from code that is also rendered on the
 *   server. Callers decide what to do with a failure — checkout always falls
 *   back to the written address.
 * - Script load errors and timeouts are retryable (state is reset and the
 *   failed <script> removed). A missing key never starts a request. A Google
 *   authentication failure (`gm_authFailure`) is sticky for the page lifetime,
 *   because Google cannot recover an API instance whose key was rejected.
 *
 * The browser environment is injected so the whole state machine is unit
 * tested with fakes — no real key, network or DOM is needed.
 */

export type GoogleMapsFailureReason =
  | "missing-key"
  | "script-error"
  | "timeout"
  | "auth-failure"
  | "init-failure";

export class GoogleMapsLoadError extends Error {
  readonly reason: GoogleMapsFailureReason;

  constructor(reason: GoogleMapsFailureReason, message?: string) {
    super(message ?? reason);
    this.name = "GoogleMapsLoadError";
    this.reason = reason;
  }
}

/** Reasons where trying again can plausibly succeed. */
export function isRetryableFailure(reason: GoogleMapsFailureReason): boolean {
  return reason === "script-error" || reason === "timeout" || reason === "init-failure";
}

export const GOOGLE_MAPS_SCRIPT_ORIGIN = "https://maps.googleapis.com/maps/api/js";
export const GOOGLE_MAPS_CALLBACK_NAME = "__nexoraGoogleMapsReady";
export const GOOGLE_MAPS_SCRIPT_ATTRIBUTE = "data-nexora-google-maps";
/** `maps` provides Map + Marker; `geocoding` provides Geocoder. */
export const GOOGLE_MAPS_LIBRARIES = ["maps", "geocoding"] as const;
const REQUIRED_CLASSES = ["Map", "Marker", "Geocoder"] as const;
export const GOOGLE_MAPS_LOAD_TIMEOUT_MS = 15_000;
/** Nexora delivers inside Egypt only (EGP, Egypt bounding box in validators). */
export const GOOGLE_MAPS_REGION = "EG";

const LANGUAGE_PATTERN = /^[a-z]{2,3}(?:-[A-Za-z]{2})?$/;

/** Minimal structural types so tests can supply fakes. */
export type MapsScriptElement = {
  src: string;
  async: boolean;
  nonce?: string;
  onerror: ((event?: unknown) => void) | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
};

export type MapsDocument = {
  createElement(tag: "script"): MapsScriptElement;
  head: { appendChild(node: MapsScriptElement): unknown };
  querySelector(selector: string): { nonce?: string } | null;
};

type MapsNamespaceLike = {
  importLibrary?: (name: string) => Promise<unknown>;
  Map?: unknown;
  Marker?: unknown;
  Geocoder?: unknown;
};

export type MapsWindow = {
  google?: { maps?: MapsNamespaceLike };
  gm_authFailure?: () => void;
  __nexoraGoogleMapsReady?: () => void;
};

export type GoogleMapsLoaderEnv = {
  getApiKey: () => string;
  getWindow: () => MapsWindow | undefined;
  getDocument: () => MapsDocument | undefined;
  /** Override the CSP nonce; defaults to the nonce of the first nonced <script>. */
  getNonce?: () => string | undefined;
  timeoutMs?: number;
};

export function buildGoogleMapsScriptUrl(options: { apiKey: string; language?: string }): string {
  const params = new URLSearchParams({
    key: options.apiKey,
    loading: "async",
    callback: GOOGLE_MAPS_CALLBACK_NAME,
    region: GOOGLE_MAPS_REGION,
  });
  if (options.language && LANGUAGE_PATTERN.test(options.language)) params.set("language", options.language);
  return `${GOOGLE_MAPS_SCRIPT_ORIGIN}?${params.toString()}`;
}

export function createGoogleMapsLoader(env: GoogleMapsLoaderEnv) {
  const timeoutMs = env.timeoutMs ?? GOOGLE_MAPS_LOAD_TIMEOUT_MS;
  let inflight: Promise<void> | null = null;
  let authFailed = false;
  let authHookInstalled = false;
  const authListeners = new Set<() => void>();

  function onAuthFailure(listener: () => void): () => void {
    authListeners.add(listener);
    return () => { authListeners.delete(listener); };
  }

  function installAuthHook(win: MapsWindow) {
    if (authHookInstalled) return;
    authHookInstalled = true;
    const previous = win.gm_authFailure;
    // Google calls this global when the key is invalid, restricted for this
    // origin, or billing/API access is off. Chain any pre-existing handler.
    win.gm_authFailure = () => {
      authFailed = true;
      for (const listener of [...authListeners]) listener();
      previous?.();
    };
  }

  function injectAndWait(win: MapsWindow, doc: MapsDocument, apiKey: string, language?: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const script = doc.createElement("script");
      let settled = false;
      let unsubscribeAuth: () => void = () => undefined;

      const settle = (error?: GoogleMapsLoadError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribeAuth();
        // A late callback from an abandoned attempt must stay harmless.
        win.__nexoraGoogleMapsReady = () => undefined;
        if (error) {
          script.remove();
          reject(error);
        } else {
          resolve();
        }
      };

      win.__nexoraGoogleMapsReady = () => settle();
      script.src = buildGoogleMapsScriptUrl({ apiKey, language });
      script.async = true;
      script.setAttribute(GOOGLE_MAPS_SCRIPT_ATTRIBUTE, "true");
      // Google reuses the nonce of an existing script to nonce what it inserts.
      const nonce = env.getNonce ? env.getNonce() : doc.querySelector("script[nonce]")?.nonce;
      if (nonce) {
        script.nonce = nonce;
        script.setAttribute("nonce", nonce);
      }
      script.onerror = () => settle(new GoogleMapsLoadError("script-error", "The Google Maps script failed to load."));
      const timer = setTimeout(() => settle(new GoogleMapsLoadError("timeout", "Google Maps did not finish loading in time.")), timeoutMs);
      unsubscribeAuth = onAuthFailure(() => settle(new GoogleMapsLoadError("auth-failure", "Google Maps rejected the API key.")));
      doc.head.appendChild(script);
    });
  }

  /** Another instance of this module (e.g. dev hot reload) already injected the script. */
  function waitForBootstrap(win: MapsWindow): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const poll = () => {
        if (typeof win.google?.maps?.importLibrary === "function") return resolve();
        if (authFailed) return reject(new GoogleMapsLoadError("auth-failure", "Google Maps rejected the API key."));
        if (Date.now() >= deadline) return reject(new GoogleMapsLoadError("timeout", "Google Maps did not finish loading in time."));
        setTimeout(poll, 50);
      };
      poll();
    });
  }

  async function importLibraries(win: MapsWindow): Promise<void> {
    const maps = win.google?.maps;
    const importLibrary = maps?.importLibrary;
    if (!maps || typeof importLibrary !== "function") {
      throw new GoogleMapsLoadError("init-failure", "Google Maps loaded without importLibrary().");
    }
    try {
      await Promise.all(GOOGLE_MAPS_LIBRARIES.map((name) => importLibrary.call(maps, name)));
    } catch {
      throw new GoogleMapsLoadError("init-failure", "A required Google Maps library could not be imported.");
    }
    for (const name of REQUIRED_CLASSES) {
      if (typeof maps[name] !== "function") {
        throw new GoogleMapsLoadError("init-failure", `Google Maps class "${name}" is unavailable after import.`);
      }
    }
  }

  function load(options: { language?: string } = {}): Promise<void> {
    const win = env.getWindow();
    const doc = env.getDocument();
    if (!win || !doc) return Promise.reject(new GoogleMapsLoadError("init-failure", "Google Maps can only load in a browser."));
    if (authFailed) return Promise.reject(new GoogleMapsLoadError("auth-failure", "Google Maps rejected the API key."));
    const apiKey = env.getApiKey().trim();
    if (!apiKey) return Promise.reject(new GoogleMapsLoadError("missing-key", "No Google Maps API key is configured."));
    if (inflight) return inflight;

    installAuthHook(win);
    const attempt = (async () => {
      if (typeof win.google?.maps?.importLibrary !== "function") {
        if (doc.querySelector(`script[${GOOGLE_MAPS_SCRIPT_ATTRIBUTE}]`)) await waitForBootstrap(win);
        else await injectAndWait(win, doc, apiKey, options.language);
      }
      await importLibraries(win);
      if (authFailed) throw new GoogleMapsLoadError("auth-failure", "Google Maps rejected the API key.");
    })();

    const shared = attempt.catch((error: unknown) => {
      inflight = null; // allow a retry; auth failure is blocked separately above
      throw error instanceof GoogleMapsLoadError
        ? error
        : new GoogleMapsLoadError("init-failure", error instanceof Error ? error.message : "Unknown Google Maps error.");
    });
    inflight = shared;
    return shared;
  }

  return {
    load,
    onAuthFailure,
    hasAuthFailed: () => authFailed,
  };
}

export type GoogleMapsLoader = ReturnType<typeof createGoogleMapsLoader>;
