import Link from "next/link";
import type { ReactNode } from "react";
import { ClockIcon, SparklesIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";

/**
 * Competition-preview "Coming Soon" surface for Nexora Intelligence features that are NOT implemented.
 *
 * Deliberately inert: a server component with no client state, no form, no fetch and no API route behind it. The only link
 * is to a REAL, already-implemented page, and it is rendered only when that feature is enabled in this installation.
 * All text arrives as props (the pages read it from the EN/AR dictionaries) so the same component serves both languages and RTL.
 */
export type ComingSoonItem = Readonly<{ id: string; title: string; body: string }>;

export type AvailableFeature = Readonly<{
  title: string;
  body: string;
  /** "available" when the feature is enabled in this installation, otherwise it is shown as not enabled. */
  enabled: boolean;
  href: string;
  labels: Readonly<{ available: string; notEnabled: string; open: string; disabledNote: string }>;
}>;

export function ComingSoonPage({
  eyebrow,
  title,
  intro,
  todayHeading,
  available,
  plannedHeading,
  plannedNote,
  comingSoonLabel,
  planned,
}: {
  eyebrow: string;
  title: string;
  intro: string;
  todayHeading: string;
  available: AvailableFeature;
  plannedHeading: string;
  plannedNote: string;
  comingSoonLabel: string;
  planned: ReadonlyArray<ComingSoonItem>;
}): ReactNode {
  return (
    <section className="space-y-8">
      <header>
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-primary-text">
          <SparklesIcon aria-hidden className="size-4 text-primary" />
          {eyebrow}
        </p>
        <h2 className="mt-1 text-2xl font-bold">{title}</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{intro}</p>
      </header>

      <div aria-labelledby="ai-today-heading">
        <h3 id="ai-today-heading" className="mb-3 text-lg font-semibold">{todayHeading}</h3>
        <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border bg-card p-5">
          <div className="min-w-0 max-w-xl">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-semibold">{available.title}</h4>
              <Badge variant={available.enabled ? "success" : "outline"}>{available.enabled ? available.labels.available : available.labels.notEnabled}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{available.body}</p>
            {available.enabled ? null : <p className="mt-2 text-sm text-foreground-secondary">{available.labels.disabledNote}</p>}
          </div>
          {available.enabled ? <Link href={available.href} className={buttonVariants({ variant: "outline" })}>{available.labels.open}</Link> : null}
        </div>
      </div>

      <div aria-labelledby="ai-planned-heading">
        <h3 id="ai-planned-heading" className="text-lg font-semibold">{plannedHeading}</h3>
        <p className="mb-3 mt-1 text-sm text-muted-foreground">{plannedNote}</p>
        <ul className="grid gap-4 sm:grid-cols-2">
          {planned.map((item) => (
            <li key={item.id} className="rounded-2xl border border-dashed bg-card p-5">
              <div className="flex flex-wrap items-center gap-2">
                <ClockIcon aria-hidden className="size-4 text-muted-foreground" />
                <h4 className="font-semibold">{item.title}</h4>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{item.body}</p>
              <Badge variant="info" className="mt-3">{comingSoonLabel}</Badge>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
