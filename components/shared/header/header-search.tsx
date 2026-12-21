"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2Icon, SearchIcon } from "lucide-react";

import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { parseProducts, type Product } from "@/lib/validators";
import { getComboboxKeyResult } from "@/lib/combobox-keys";
import { formatProductsFound, getTranslations, type Locale } from "@/lib/i18n";

const SEARCH_DEBOUNCE_MS = 300;
const SUGGESTION_LIMIT = 5;

/**
 * Header search box with a small live-suggestions dropdown.
 *
 * Submitting the form (or pressing Enter with no suggestion highlighted)
 * still navigates to the full `/search` page — this only adds a fast
 * preview on top of that existing, shareable search flow.
 */
export default function HeaderSearch({ locale }: { locale: Locale }) {
  const t = getTranslations(locale);
  const router = useRouter();
  const listboxId = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<Product[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isLoading, setIsLoading] = useState(false);

  const debouncedQ = useDebouncedValue(q.trim(), SEARCH_DEBOUNCE_MS);
  const abortRef = useRef<AbortController | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const appliedRef = useRef("");

  const runSuggestionSearch = useCallback((next: { query: string }) => {
    if (appliedRef.current === next.query) return;
    appliedRef.current = next.query;

    abortRef.current?.abort();
    if (!next.query) {
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsLoading(true);

    fetch(`/api/search?q=${encodeURIComponent(next.query)}`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Search request failed");
        return response.json() as Promise<{ products: unknown[] }>;
      })
      .then((data) => {
        if (abortRef.current !== controller) return; // a newer request has already taken over
        setSuggestions(parseProducts(data.products).slice(0, SUGGESTION_LIMIT));
        setIsLoading(false);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (abortRef.current !== controller) return;
        setSuggestions([]);
        setIsLoading(false);
      });
  }, []);

  useEffect(() => {
    // This kicks off (and cancels) network requests, not just state sync,
    // so an effect is the right tool here - eslint's static analysis can't
    // see that the setState calls inside `runSuggestionSearch` are guarded
    // (deduped via `appliedRef`, and only reached again once the debounced
    // query actually changes), so it flags this as if it were an
    // unconditional synchronous set. Verified by hand: no cascading
    // render loop, since `appliedRef` prevents re-firing for the same query.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    runSuggestionSearch({ query: debouncedQ });
  }, [debouncedQ, runSuggestionSearch]);

  useEffect(() => {
    function onClickOutside(event: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onClickOutside);
    return () => document.removeEventListener("pointerdown", onClickOutside);
  }, []);

  // One source of truth for "is the popup shown": aria-expanded, aria-controls,
  // keyboard handling and the rendered listbox all derive from it, so they can
  // never disagree. The last option ("view all results") sits after the products.
  const expanded = open && q.trim() !== "" && suggestions.length > 0;
  const optionCount = suggestions.length + 1;
  const viewAllIndex = suggestions.length;

  const goToSearch = (query: string) => {
    setOpen(false);
    router.push(query ? `/search?q=${encodeURIComponent(query)}` : "/search");
  };

  return (
    <div
      ref={containerRef}
      className="relative mx-auto hidden w-full min-w-0 max-w-md lg:block"
      onBlur={(event) => {
        // Tabbing away closes the popup (clicks keep focus via onMouseDown preventDefault).
        if (!containerRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <form
        action="/search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (expanded && activeIndex === viewAllIndex) {
            goToSearch(q.trim());
            return;
          }
          if (expanded && activeIndex >= 0 && suggestions[activeIndex]) {
            router.push(`/product/${suggestions[activeIndex].slug}`);
            setOpen(false);
            return;
          }
          goToSearch(q.trim());
        }}
      >
        <label className="relative block">
          <span className="sr-only">{t.searchProducts}</span>
          <SearchIcon aria-hidden="true" className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" />
          <Input
            type="search"
            name="q"
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              setActiveIndex(-1);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(event) => {
              const result = getComboboxKeyResult(event.key, activeIndex, optionCount, expanded);
              if (result.preventDefault) event.preventDefault();
              if (result.activeIndex !== activeIndex) setActiveIndex(result.activeIndex);
              if (result.close) setOpen(false);
            }}
            placeholder={t.searchPlaceholder}
            className="h-9 rounded-full bg-muted/50 ps-9"
            role="combobox"
            aria-expanded={expanded}
            aria-controls={expanded ? listboxId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={expanded && activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined}
            autoComplete="off"
          />
          {isLoading ? (
            <Loader2Icon aria-hidden="true" className="absolute end-3 top-2.5 size-4 animate-spin text-muted-foreground" />
          ) : null}
        </label>
      </form>

      {/* Polite status: announces how many suggestions appeared (focus stays in the input). */}
      <p role="status" className="sr-only">
        {expanded ? formatProductsFound(locale, suggestions.length) : ""}
      </p>

      {expanded ? (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={t.searchSuggestions}
          className="absolute z-50 mt-2 w-full overflow-hidden rounded-xl border bg-popover shadow-popover"
        >
          {suggestions.map((product, index) => (
            <li key={product.id} role="presentation">
              <button
                id={`${listboxId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setOpen(false);
                  router.push(`/product/${product.slug}`);
                }}
                className={`flex min-h-11 w-full items-center gap-3 px-3 py-2 text-start text-sm transition-colors hover:bg-muted ${index === activeIndex ? "bg-muted" : ""}`}
              >
                <span dir="auto" className="truncate font-medium">{product.name}</span>
                <span dir="auto" className="ms-auto shrink-0 text-xs text-muted-foreground">{product.category}</span>
              </button>
            </li>
          ))}
          <li role="presentation" className="border-t">
            <button
              id={`${listboxId}-${viewAllIndex}`}
              role="option"
              aria-selected={activeIndex === viewAllIndex}
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => goToSearch(q.trim())}
              className={`min-h-11 w-full px-3 py-2 text-start text-sm font-medium text-primary-text hover:bg-muted ${activeIndex === viewAllIndex ? "bg-muted" : ""}`}
            >
              {t.viewAllResultsFor} <bdi dir="auto">“{q.trim()}”</bdi>
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}
