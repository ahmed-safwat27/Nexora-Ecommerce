"use client";
import { useState } from "react";
import Image from "next/image";
import { cn } from "@/lib/utils";

export default function ProductImages({ images, alt }: { images: string[]; alt: string }) {
  const [current, setCurrent] = useState(0);
  const [imageError, setImageError] = useState<number | null>(null);

  function select(index: number) {
    const normalized = (index + images.length) % images.length;
    setCurrent(normalized);
  }

  const handleImageError = (index: number) => {
    setImageError(index);
  };

  return (
    <div className="space-y-3">
      {/* Main image */}
      <div
        id="product-gallery-panel"
        role="tabpanel"
        aria-label={`${alt}, image ${current + 1} of ${images.length}`}
        className="relative aspect-[4/5] overflow-hidden rounded-2xl border bg-muted sm:aspect-square"
      >
        {imageError === current ? (
          <div className="absolute inset-0 flex items-center justify-center bg-muted text-muted-foreground">
            <div className="flex flex-col items-center gap-2 p-4">
              <svg className="size-12 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span className="text-sm">Image unavailable</span>
            </div>
          </div>
        ) : (
          <Image
            src={images[current]}
            alt={`${alt} — view ${current + 1}`}
            fill
            priority
            sizes="(min-width: 1024px) 52vw, 100vw"
            className="object-cover"
            onError={() => handleImageError(current)}
          />
        )}
      </div>

      {/* Thumbnail navigation */}
      {images.length > 1 ? (
        <div
          className="flex gap-2 overflow-x-auto pb-1"
          role="tablist"
          aria-label={`${alt} image gallery`}
        >
          {images.map((image, index) => (
            <button
              key={`${image}-${index}`}
              type="button"
              role="tab"
              aria-selected={index === current}
              aria-controls="product-gallery-panel"
              tabIndex={index === current ? 0 : -1}
              aria-label={`Show view ${index + 1} of ${images.length}`}
              onClick={() => setCurrent(index)}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  select(current + 1);
                }
                if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  select(current - 1);
                }
                if (event.key === "Home") {
                  event.preventDefault();
                  select(0);
                }
                if (event.key === "End") {
                  event.preventDefault();
                  select(images.length - 1);
                }
              }}
              className={cn(
                "relative size-20 shrink-0 overflow-hidden rounded-lg border-2 bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                index === current ? "border-primary" : "border-transparent hover:border-border"
              )}
            >
              {imageError === index ? (
                <div className="flex size-full items-center justify-center bg-muted text-muted-foreground">
                  <svg className="size-6 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                </div>
              ) : (
                <Image
                  src={image}
                  alt=""
                  fill
                  sizes="80px"
                  className="object-cover"
                  onError={() => handleImageError(index)}
                />
              )}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
