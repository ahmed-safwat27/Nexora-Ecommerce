"use client";

import Image, { type ImageProps } from "next/image";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { ImageIcon } from "lucide-react";
import { useT } from "@/components/shared/locale-provider";

type ObjectFit = "cover" | "contain" | "fill" | "none" | "scale-down";

// Static class names (Tailwind needs literals). Used instead of an inline object-fit style: an inline style attribute is
// blocked by the CSP (`style-src-attr`). The class is merged LAST so the `objectFit` prop still wins over a caller's
// `className`, exactly as the inline style did.
const OBJECT_FIT_CLASS: Record<ObjectFit, string> = {
  cover: "object-cover",
  contain: "object-contain",
  fill: "object-fill",
  none: "object-none",
  "scale-down": "object-scale-down",
};

/**
 * ResponsiveImage component with consistent sizing and error handling.
 * Provides a fallback on error while preserving the requested object-fit.
 */
export function ResponsiveImage({
  src,
  alt,
  width,
  height,
  className,
  sizes,
  priority = false,
  fill = false,
  objectFit = "contain",
  ...props
}: ImageProps & {
  objectFit?: ObjectFit;
}) {
  const { t } = useT();
  const [hasError, setHasError] = useState(false);

  const handleError = () => {
    setHasError(true);
  };

  if (hasError) {
    return (
      <div
        className={cn(
          "flex items-center justify-center bg-muted text-muted-foreground",
          fill ? "absolute inset-0" : "",
          className,
        )}
        style={
          !fill && width && height
            ? { width, height }
            : undefined
        }
      >
        <div className="flex flex-col items-center gap-2 p-4">
          <ImageIcon className="size-8 opacity-50" />
          <span className="text-xs text-muted-foreground">
            {t.imageUnavailable}
          </span>
        </div>
      </div>
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      width={width}
      height={height}
      className={cn("object-contain", className, OBJECT_FIT_CLASS[objectFit])}
      sizes={sizes}
      priority={priority}
      fill={fill}
      onError={handleError}
      {...props}
    />
  );
}

/**
 * ImageWithFallback component for more complex fallback scenarios.
 */
export function ImageWithFallback({
  src,
  alt,
  fallbackSrc = "/images/placeholder.svg",
  width,
  height,
  className,
  sizes,
  priority = false,
  fill = false,
  objectFit = "contain",
  ...props
}: ImageProps & {
  fallbackSrc?: string;
  objectFit?: ObjectFit;
}) {
  // Track which source failed instead of mirroring `src` into state, so a new
  // `src` prop automatically gets a fresh attempt without an effect.
  const [failedSrc, setFailedSrc] = useState<typeof src | null>(null);
  const currentSrc = failedSrc === src ? fallbackSrc : src;

  const handleError = () => {
    if (currentSrc !== fallbackSrc) {
      setFailedSrc(src);
    }
  };

  return (
    <Image
      src={currentSrc}
      alt={alt}
      width={width}
      height={height}
      className={cn("object-contain", className, OBJECT_FIT_CLASS[objectFit])}
      sizes={sizes}
      priority={priority}
      fill={fill}
      onError={handleError}
      {...props}
    />
  );
}

/**
 * AspectRatioImage component for maintaining consistent aspect ratios.
 */
export function AspectRatioImage({
  src,
  alt,
  aspectRatio = "4/3",
  className,
  sizes,
  priority = false,
  objectFit = "contain",
  imageClassName,
}: {
  src: string;
  alt: string;
  /** Extra classes for the `<img>` itself (e.g. padding inside a letterboxed frame). */
  imageClassName?: string;
  aspectRatio?: "1/1" | "4/3" | "16/9" | "3/4" | "9/16" | "4/5" | "5/4";
  className?: string;
  sizes?: string;
  priority?: boolean;
  objectFit?: ObjectFit;
}) {
  const { t } = useT();
  const [hasError, setHasError] = useState(false);

  const aspectRatioClasses = {
    "1/1": "aspect-square",
    "4/3": "aspect-[4/3]",
    "16/9": "aspect-[16/9]",
    "3/4": "aspect-[3/4]",
    "9/16": "aspect-[9/16]",
    "4/5": "aspect-[4/5]",
    "5/4": "aspect-[5/4]",
  };

  if (hasError) {
    return (
      <div
        className={cn(
          "relative flex items-center justify-center bg-muted text-muted-foreground",
          aspectRatioClasses[aspectRatio],
          className,
        )}
      >
        <div className="flex flex-col items-center gap-2 p-4">
          <ImageIcon className="size-8 opacity-50" />
          <span className="text-xs text-muted-foreground">
            {t.imageUnavailable}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative overflow-hidden",
        aspectRatioClasses[aspectRatio],
        className,
      )}
    >
      <Image
        src={src}
        alt={alt}
        fill
        sizes={sizes}
        priority={priority}
        className={cn("object-contain", imageClassName, OBJECT_FIT_CLASS[objectFit])}
        onError={() => setHasError(true)}
      />
    </div>
  );
}
