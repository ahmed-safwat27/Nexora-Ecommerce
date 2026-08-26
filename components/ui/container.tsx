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
        hoverable && "transition-shadow hover:shadow-lg",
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

/**
 * Badge component for consistent badge styling (NEW, sale, etc.)
 */
export function Badge({
  children,
  variant = "default",
  className,
}: {
  children: ReactNode;
  variant?: "default" | "primary" | "secondary" | "accent" | "success" | "warning";
  className?: string;
}) {
  const variants = {
    default: "bg-muted text-muted-foreground",
    primary: "bg-primary text-primary-foreground",
    secondary: "bg-secondary text-secondary-foreground",
    accent: "bg-accent text-accent-foreground",
    success: "bg-success text-white",
    warning: "bg-warning text-warning-foreground",
  };

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium",
        variants[variant],
        className
      )}
    >
      {children}
    </span>
  );
}
