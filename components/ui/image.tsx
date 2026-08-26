"use client";

import Image, { type ImageProps } from "next/image";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { ImageIcon } from "lucide-react";

/**
 * ResponsiveImage component with consistent sizing and error handling.
 * Provides fallback image on error and maintains aspect ratio.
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
  objectFit = "cover",
  ...props
}: ImageProps & {
  objectFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
}) {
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
          className
        )}
        style={
          !fill && width && height
            ? { width, height }
            : undefined
        }
      >
        <div className="flex flex-col items-center gap-2 p-4">
          <ImageIcon className="size-8 opacity-50" />
          <span className="text-xs text-muted-foreground">Image unavailable</span>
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
      className={cn("object-cover", className)}
      style={{ objectFit }}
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
  fallbackSrc = "/placeholder.png",
  width,
  height,
  className,
  sizes,
  priority = false,
  fill = false,
  objectFit = "cover",
  ...props
}: ImageProps & {
  fallbackSrc?: string;
  objectFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
}) {
  const [currentSrc, setCurrentSrc] = useState(src);

  const handleError = () => {
    if (currentSrc !== fallbackSrc) {
      setCurrentSrc(fallbackSrc);
    }
  };

  // Reset source when src prop changes
  useState(() => {
    setCurrentSrc(src);
  });

  return (
    <Image
      src={currentSrc}
      alt={alt}
      width={width}
      height={height}
      className={cn("object-cover", className)}
      style={{ objectFit }}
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
  objectFit = "cover",
}: {
  src: string;
  alt: string;
  aspectRatio?: "1/1" | "4/3" | "16/9" | "3/4" | "9/16" | "4/5" | "5/4";
  className?: string;
  sizes?: string;
  priority?: boolean;
  objectFit?: "cover" | "contain" | "fill" | "none" | "scale-down";
}) {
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
          className
        )}
      >
        <div className="flex flex-col items-center gap-2 p-4">
          <ImageIcon className="size-8 opacity-50" />
          <span className="text-xs text-muted-foreground">Image unavailable</span>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("relative overflow-hidden", aspectRatioClasses[aspectRatio], className)}>
      <Image
        src={src}
        alt={alt}
        fill
        sizes={sizes}
        priority={priority}
        className="object-cover"
        style={{ objectFit }}
        onError={() => setHasError(true)}
      />
    </div>
  );
}
