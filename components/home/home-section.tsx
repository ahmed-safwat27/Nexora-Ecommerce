import type { ReactNode } from "react";
import { Container } from "@/components/ui/container";
import { cn } from "@/lib/utils";
import type { getTranslations } from "@/lib/i18n";

/** The resolved dictionary for the visitor's locale (what `getTranslations` returns). */
export type HomeT = ReturnType<typeof getTranslations>;

/**
 * A full-width homepage band with a centered content container inside.
 * `band` gives the band its own surface so adjacent sections read as distinct.
 */
export function HomeSection({
  labelledBy,
  band = false,
  className,
  children,
}: {
  labelledBy: string;
  band?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={labelledBy} className={cn(band && "border-y bg-surface")}>
      <Container className={cn("py-12 sm:py-16 lg:py-20", className)}>{children}</Container>
    </section>
  );
}

/** Eyebrow + heading on the start side, optional action on the end side. */
export function SectionHeader({
  id,
  title,
  eyebrow,
  eyebrowClassName = "text-primary-text",
  action,
}: {
  id: string;
  title: string;
  eyebrow?: string;
  eyebrowClassName?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 sm:mb-10">
      <div className="min-w-0">
        {eyebrow ? (
          <p className={cn("text-xs font-semibold uppercase tracking-(--tracking-eyebrow)", eyebrowClassName)}>{eyebrow}</p>
        ) : null}
        <h2 id={id} className={cn("type-section text-balance", eyebrow && "mt-2")}>
          {title}
        </h2>
      </div>
      {action}
    </div>
  );
}
