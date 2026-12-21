import { catalogUrl, type CatalogQuery, type CatalogSort } from "@/lib/catalog-utils";
import { parseProducts, type Product } from "@/lib/validators";

export type Category = { id: string; name: string; slug: string };

export type CatalogResult = {
  products: Product[];
  categories: Category[];
  page: number;
  totalPages: number;
  totalProducts: number;
};

/**
 * Shape returned by the server render and by `/api/search`: identical to
 * `CatalogResult` except `products` has crossed a serialization boundary
 * (Date -> ISO string) and still needs `parseProducts`.
 */
export type RawCatalogResult = Omit<CatalogResult, "products"> & { products: unknown[] };

export type SearchViewState = {
  /** The query that `result` actually reflects (what the URL shows). */
  applied: CatalogQuery;
  q: string;
  category: string;
  sort: CatalogSort;
  result: CatalogResult;
  isLoading: boolean;
  error: boolean;
};

export type SearchControllerDeps = {
  /** Fetches `/api/search?...`; must honour `signal`. */
  fetchJson: (url: string, signal: AbortSignal) => Promise<RawCatalogResult>;
  /** Mirrors the applied query into the address bar (no navigation). */
  replaceUrl: (url: string) => void;
  debounceMs?: number;
};

type FilterKey = Pick<CatalogQuery, "q" | "category" | "sort">;

const sameFilters = (a: FilterKey, b: FilterKey) => a.q === b.q && a.category === b.category && a.sort === b.sort;

const toResult = (raw: RawCatalogResult): CatalogResult => ({ ...raw, products: parseProducts(raw.products) });

export function searchApiUrl(query: CatalogQuery): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.category) params.set("category", query.category);
  if (query.sort !== "newest") params.set("sort", query.sort);
  if (query.page > 1) params.set("page", String(query.page));
  return `/api/search?${params.toString()}`;
}

/**
 * Framework-agnostic state machine behind the live `/search` listing.
 *
 * Key invariants (all covered by tests/search-sync.test.ts):
 *  - Only the newest request may write results: every request takes a
 *    sequence number and aborts its predecessor, so a slow response for an
 *    old query can never overwrite a newer one.
 *  - `adoptServer` replaces local state whenever the server renders a new
 *    snapshot (e.g. a header search submitted while already on `/search`),
 *    cancelling any pending debounce and in-flight request.
 *  - Typing updates the input immediately; the network request is debounced.
 */
export class CatalogSearchController {
  private state: SearchViewState;
  private listeners = new Set<() => void>();
  private sequence = 0;
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The query the current `state.result` reflects. */
  private applied: CatalogQuery;
  private lastServerResult: RawCatalogResult;
  private readonly debounceMs: number;

  constructor(initialQuery: CatalogQuery, initialResult: RawCatalogResult, private readonly deps: SearchControllerDeps) {
    this.debounceMs = deps.debounceMs ?? 300;
    this.applied = initialQuery;
    this.lastServerResult = initialResult;
    this.state = {
      applied: initialQuery,
      q: initialQuery.q,
      category: initialQuery.category,
      sort: initialQuery.sort,
      result: toResult(initialResult),
      isLoading: false,
      error: false,
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.state;

  private set(patch: Partial<SearchViewState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private cancelPending() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.sequence += 1; // invalidates any in-flight response
    this.abort?.abort();
    this.abort = null;
  }

  /** Adopt a fresh server snapshot. No-op if it is the one already adopted. */
  adoptServer(query: CatalogQuery, raw: RawCatalogResult) {
    if (raw === this.lastServerResult) return;
    this.lastServerResult = raw;
    this.cancelPending();
    this.applied = query;
    this.set({ applied: query, q: query.q, category: query.category, sort: query.sort, result: toResult(raw), isLoading: false, error: false });
  }

  setQuery(q: string) {
    if (q === this.state.q) return;
    this.set({ q });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.debounceMs);
  }

  setCategory(category: string) {
    this.set({ category });
    this.flush();
  }

  setSort(sort: CatalogSort) {
    this.set({ sort });
    this.flush();
  }

  clearFilters() {
    this.set({ q: "", category: "", sort: "newest" });
    this.flush();
  }

  /** Runs the search for the current inputs now (also used on form submit). */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const { q, category, sort } = this.state;
    if (sameFilters(this.applied, { q, category, sort }) && !this.state.error) return;
    this.request({ q, category, sort, page: 1 });
  }

  goToPage(page: number) {
    const { q, category, sort } = this.applied;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (page === this.applied.page && !this.state.error) return;
    this.request({ q, category, sort, page });
  }

  private request(query: CatalogQuery) {
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    const sequence = ++this.sequence;
    this.set({ isLoading: true, error: false });

    this.deps.fetchJson(searchApiUrl(query), controller.signal).then(
      (raw) => {
        if (sequence !== this.sequence || controller.signal.aborted) return; // stale
        this.abort = null;
        this.applied = { ...query, page: raw.page };
        // Input fields are left alone: they already hold what the user typed.
        this.set({ applied: this.applied, result: toResult(raw), isLoading: false, error: false });
        this.deps.replaceUrl(catalogUrl(this.applied, raw.page));
      },
      (error: unknown) => {
        if (sequence !== this.sequence || controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        this.abort = null;
        this.set({ isLoading: false, error: true });
      },
    );
  }

  /** Cancels timers and in-flight work (listeners are managed by `subscribe`). */
  dispose() {
    this.cancelPending();
  }
}
