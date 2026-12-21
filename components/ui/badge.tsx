import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Badge for status and labels (NEW, sale, availability...). Every variant is a
 * brand/status fill paired with its *-foreground role; each pair is asserted
 * to be >= 4.5:1 in both themes by tests/contrast.test.ts.
 */
const badgeVariants = {
  default: "bg-muted text-muted-foreground",
  primary: "bg-primary text-primary-foreground",
  secondary: "bg-secondary text-secondary-foreground",
  accent: "bg-accent text-accent-foreground",
  success: "bg-success text-success-foreground",
  warning: "bg-warning text-warning-foreground",
  info: "bg-info text-info-foreground",
  destructive: "bg-destructive text-destructive-foreground",
  outline: "border border-border bg-transparent text-foreground",
} as const;

export type BadgeVariant = keyof typeof badgeVariants;

export function Badge({
  children,
  variant = "default",
  className,
}: {
  children: ReactNode;
  variant?: BadgeVariant;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium",
        badgeVariants[variant],
        className,
      )}
    >
      {children}
    </span>
  );
}
