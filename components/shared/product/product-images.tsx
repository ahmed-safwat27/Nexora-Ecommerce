"use client";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import Image from "next/image";
import { ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useT } from "@/components/shared/locale-provider";
import { formatMessage, isRtl } from "@/lib/i18n";
import { formatNumber } from "@/lib/format";
import { getGalleryTarget } from "@/lib/gallery-keys";

function ImageFallback({ label, compact = false }: { label?: string; compact?: boolean }) {
  return (
    <div data-testid="image-fallback" className="absolute inset-0 flex items-center justify-center bg-muted text-muted-foreground">
      <div className="flex flex-col items-center gap-2 p-2">
        <ImageIcon aria-hidden="true" className={cn("opacity-50", compact ? "size-6" : "size-12")} />
        {label ? <span className="text-sm">{label}</span> : null}
      </div>
    </div>
  );
}

/**
 * Product gallery: one large image plus a tablist of thumbnails.
 *
 * - Roving tabindex: only the selected thumbnail is a tab stop; arrow keys,
 *   Home and End select *and move focus to* the new thumbnail, so focus and
 *   selection never diverge. Arrow direction mirrors in RTL.
 * - Load failures are tracked per image index, so one broken image never
 *   changes how any other image renders.
 * - Photos use `object-contain` so the product is never cropped.
 */
export default function ProductImages({ images, alt }: { images: string[]; alt: string }) {
  const { t, locale } = useT();
  const rtl = isRtl(locale);
  const uid = useId();
  const panelId = `${uid}-panel`;
  const captionId = `${uid}-caption`;
  const tabId = (index: number) => `${uid}-tab-${index}`;
  const [current, setCurrent] = useState(0);
  const [failed, setFailed] = useState<ReadonlySet<number>>(() => new Set());
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const multiple = images.length > 1;

  const markFailed = (index: number) => setFailed((previous) => (previous.has(index) ? previous : new Set(previous).add(index)));

  function select(index: number, moveFocus = false) {
    setCurrent(index);
    if (moveFocus) thumbRefs.current[index]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const target = getGalleryTarget(event.key, current, images.length, rtl);
    if (target === null) return;
    event.preventDefault();
    select(target, true);
  }

  const caption = formatMessage(t.imageOfTotal, { alt, n: formatNumber(locale, current + 1), total: formatNumber(locale, images.length) });
  const mainSrc = images[current];

  return (
    <div className="space-y-3">
      <span id={captionId} className="sr-only">{caption}</span>
      <div
        id={panelId}
        role={multiple ? "tabpanel" : "group"}
        aria-labelledby={captionId}
        className="relative aspect-[4/5] overflow-hidden rounded-2xl border bg-muted sm:aspect-square"
      >
        {!mainSrc || failed.has(current) ? (
          <ImageFallback label={t.imageUnavailable} />
        ) : (
          <Image
            src={mainSrc}
            alt={formatMessage(t.imageViewN, { alt, n: formatNumber(locale, current + 1) })}
            fill
            priority={current === 0}
            sizes="(min-width: 1024px) 52vw, 100vw"
            className="object-contain p-3 sm:p-6"
            onError={() => markFailed(current)}
          />
        )}
      </div>

      {multiple ? (
        <div className="flex gap-2 overflow-x-auto p-1" role="tablist" aria-label={formatMessage(t.imageGalleryLabel, { alt })}>
          {images.map((image, index) => {
            const selected = index === current;
            return (
              <button
                key={`${image}-${index}`}
                ref={(node) => { thumbRefs.current[index] = node; }}
                id={tabId(index)}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelId}
                tabIndex={selected ? 0 : -1}
                aria-label={formatMessage(t.showViewOf, { n: formatNumber(locale, index + 1), total: formatNumber(locale, images.length) })}
                onClick={() => select(index)}
                onKeyDown={onKeyDown}
                className={cn(
                  "relative size-20 shrink-0 overflow-hidden rounded-lg border-2 bg-muted outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  selected ? "border-primary ring-2 ring-primary/30" : "border-transparent opacity-75 hover:border-border hover:opacity-100",
                )}
              >
                {failed.has(index) ? (
                  <ImageFallback compact />
                ) : (
                  <Image src={image} alt="" fill sizes="80px" className="object-contain p-1" onError={() => markFailed(index)} />
                )}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
