import { PackageCheckIcon, ShieldCheckIcon } from "lucide-react";
import { HomeSection, type HomeT } from "@/components/home/home-section";

/** The existing Nexora message and its two existing supporting points, re-composed editorially. */
export function BrandStory({ t }: { t: HomeT }) {
  const points = [
    { icon: ShieldCheckIcon, title: t.serverVerifiedAvailability, text: t.priceAndStockChecked, tint: "bg-primary/15 text-primary-text" },
    { icon: PackageCheckIcon, title: t.exactOptionClearChoice, text: t.selectedSizeColorFollowsCart, tint: "bg-secondary/15 text-secondary-text" },
  ];
  return (
    <HomeSection labelledBy="brand-heading">
      <div className="grid gap-10 lg:grid-cols-12 lg:gap-16">
        <div className="lg:col-span-5">
          <p className="flex items-center gap-3 text-xs font-semibold uppercase tracking-(--tracking-eyebrow) text-secondary-text">
            <span aria-hidden="true" className="h-px w-8 bg-secondary" />
            {t.theNexoraApproach}
          </p>
          <h2 id="brand-heading" className="type-page mt-4 text-balance">
            {t.usefulFirstExpressiveAlways}
          </h2>
        </div>
        <div className="lg:col-span-7">
          <p className="max-w-2xl text-lg leading-8 text-foreground-secondary">{t.brandStoryText}</p>
          <ul className="mt-10 grid gap-4 sm:grid-cols-2">
            {points.map(({ icon: Icon, title, text, tint }) => (
              <li key={title} className="rounded-2xl border bg-surface p-5">
                <span aria-hidden="true" className={`grid size-10 place-items-center rounded-full ${tint}`}>
                  <Icon className="size-5" />
                </span>
                <h3 className="mt-4 font-semibold">{title}</h3>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">{text}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </HomeSection>
  );
}
