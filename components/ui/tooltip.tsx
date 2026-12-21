"use client";

import { InfoIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useState, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";

/**
 * Tooltip component for field explanations and help text.
 * Shows a small info icon that reveals a tooltip on hover/focus.
 */
export function Tooltip({
  content,
  label,
  className,
}: {
  content: string;
  label?: string;
  className?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  const handleMouseEnter = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }
    setIsOpen(true);
  };

  const handleMouseLeave = () => {
    timeoutRef.current = setTimeout(() => {
      setIsOpen(false);
    }, 150);
  };

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  return (
    <div
      className={cn("relative inline-flex items-center gap-1", className)}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {label && (
        <span className="text-sm font-medium text-muted-foreground">
          {label}
        </span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-5 rounded-full p-0 hover:bg-muted"
        aria-label={label ? `Help: ${label}` : "Show information"}
        onFocus={() => setIsOpen(true)}
        onBlur={() => setIsOpen(false)}
      >
        <InfoIcon className="size-3.5 text-muted-foreground" />
      </Button>
      {isOpen && (
        <div
          role="tooltip"
          className="absolute start-full top-0 z-50 ms-2 w-64 -translate-y-1/2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-popover"
        >
          {content}
        </div>
      )}
    </div>
  );
}

/**
 * HelperText component for displaying help text below form fields.
 */
export function HelperText({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p className={cn("mt-1 text-xs text-muted-foreground", className)}>
      {children}
    </p>
  );
}
