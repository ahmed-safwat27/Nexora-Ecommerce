import { cn } from "@/lib/utils";
import type { ReactNode, ElementType } from "react";

/**
 * Global container component for consistent content width and padding.
 * Used throughout the application to maintain visual consistency.
 */
export function Container({
  children,
  className,
  as: Component = "div",
}: {
  children: ReactNode;
  className?: string;
  as?: ElementType;
}) {
  return (
    <Component
      className={cn(
        "mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8",
        className
      )}
    >
      {children}
    </Component>
  );
}

/**
 * Section component for consistent section spacing and styling.
 */
export function Section({
  children,
  className,
  as: Component = "section",
}: {
  children: ReactNode;
  className?: string;
  as?: ElementType;
}) {
  return (
    <Component
      className={cn("py-8 sm:py-10 lg:py-12", className)}
    >
      {children}
    </Component>
  );
}

/**
 * Card component for consistent card styling with borders, radius, and padding.
 */
export function Card({
  children,
  className,
  as: Component = "div",
  hoverable = false,
}: {
  children: ReactNode;
  className?: string;
  as?: ElementType;
  hoverable?: boolean;
}) {
  return (
    <Component
      className={cn(
        "rounded-xl border bg-card p-4 sm:p-5",
        hoverable && "transition-shadow hover:shadow-popover",
        className
      )}
    >
      {children}
    </Component>
  );
}

/**
 * Card header component for consistent card header styling.
 */
export function CardHeader({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("mb-4 space-y-1", className)}>{children}</div>;
}

/**
 * Card title component for consistent card title styling.
 */
export function CardTitle({
  children,
  className,
  as: Component = "h3",
}: {
  children: ReactNode;
  className?: string;
  as?: ElementType;
}) {
  return (
    <Component
      className={cn("text-lg font-semibold leading-none tracking-tight", className)}
    >
      {children}
    </Component>
  );
}

/**
 * Card description component for consistent card description styling.
 */
export function CardDescription({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      {children}
    </p>
  );
}

/**
 * Card content component for consistent card content styling.
 */
export function CardContent({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("", className)}>{children}</div>;
}

/**
 * Card footer component for consistent card footer styling.
 */
export function CardFooter({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mt-4 flex items-center pt-4 border-t", className)}>
      {children}
    </div>
  );
}

// Badge moved to components/ui/badge.tsx; re-exported so existing imports keep working.
export { Badge } from "@/components/ui/badge";
