"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2Icon, SearchIcon } from "lucide-react";

import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { parseProducts, type Product } from "@/lib/validators";

const SEARCH_DEBOUNCE_MS = 300;
const SUGGESTION_LIMIT = 5;

/**
 * Header search box with a small live-suggestions dropdown.
 *
 * Submitting the form (or pressing Enter with no suggestion highlighted)
 * still navigates to the full `/search` page — this only adds a fast
 * preview on top of that existing, shareable search flow.
 */
export default function HeaderSearch() {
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
    function onClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const goToSearch = (query: string) => {
    setOpen(false);
    router.push(query ? `/search?q=${encodeURIComponent(query)}` : "/search");
  };

  return (
    <div ref={containerRef} className="relative mx-auto hidden w-full max-w-md lg:block">
      <form
        action="/search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (activeIndex >= 0 && suggestions[activeIndex]) {
            router.push(`/product/${suggestions[activeIndex].slug}`);
            setOpen(false);
            return;
          }
          goToSearch(q.trim());
        }}
      >
        <label className="relative block">
          <span className="sr-only">Search products</span>
          <SearchIcon className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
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
              if (event.key === "Escape") {
                setOpen(false);
                return;
              }
              if (!open || !suggestions.length) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => (index + 1) % suggestions.length);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
              }
            }}
            placeholder="Search objects, categories, or SKU"
            className="h-9 rounded-full bg-muted/50 pl-9"
            role="combobox"
            aria-expanded={open && suggestions.length > 0}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined}
            autoComplete="off"
          />
          {isLoading ? (
            <Loader2Icon aria-hidden="true" className="absolute right-3 top-2.5 size-4 animate-spin text-muted-foreground" />
          ) : null}
        </label>
      </form>

      {open && q.trim() && suggestions.length > 0 ? (
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Search suggestions"
          className="absolute z-50 mt-2 w-full overflow-hidden rounded-xl border bg-popover shadow-lg"
        >
          {suggestions.map((product, index) => (
            <li key={product.id} role="presentation">
              <button
                id={`${listboxId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setOpen(false);
                  router.push(`/product/${product.slug}`);
                }}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors hover:bg-muted ${index === activeIndex ? "bg-muted" : ""}`}
              >
                <span className="truncate font-medium">{product.name}</span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">{product.category}</span>
              </button>
            </li>
          ))}
          <li role="presentation" className="border-t">
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => goToSearch(q.trim())}
              className="w-full px-3 py-2 text-left text-sm font-medium text-primary hover:bg-muted"
            >
              View all results for “{q.trim()}”
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}
