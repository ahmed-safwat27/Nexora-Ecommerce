import { cn } from "@/lib/utils";
import { getIntlLocale, getTranslations, type Locale } from "@/lib/i18n";

type Props = {
  value: string;
  compareAt?: string | null;
  prefix?: string;
  currency?: string;
  className?: string;
  locale?: Locale;
};

// Only the *presentation* is localized. The amount and currency code are
// passed through untouched; no conversion or rounding rules change.
const money = (value: string, currency: string, locale: Locale) => {
  const number = Number(value);
  return new Intl.NumberFormat(getIntlLocale(locale), { style: "currency", currency }).format(Number.isFinite(number) ? number : 0);
};

export default function ProductPrice({ value, compareAt, prefix, currency = "EGP", className, locale = "en" }: Props) {
  const t = getTranslations(locale);
  const compare = compareAt && Number(compareAt) > Number(value) ? compareAt : null;
  return (
    <span className={cn("inline-flex flex-wrap items-baseline gap-2 tabular-nums", className)}>
      {prefix ? <span className="text-xs font-medium text-muted-foreground">{prefix}</span> : null}
      <span className="font-semibold">{money(value, currency, locale)}</span>
      {compare ? (
        <del className="text-sm text-muted-foreground">
          <span className="sr-only">{t.previously} </span>
          {money(compare, currency, locale)}
        </del>
      ) : null}
    </span>
  );
}
