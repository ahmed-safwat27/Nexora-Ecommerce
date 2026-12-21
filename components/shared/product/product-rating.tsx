import { StarIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatCount, type Locale } from "@/lib/i18n";
import { formatNumber } from "@/lib/format";

type ProductRatingProps = {
  /** A numeric string, e.g. the result of converting Prisma's `Decimal`. */
  value: string;
  numReviews?: number;
  className?: string;
  locale?: Locale;
};

export default function ProductRating({
  value,
  numReviews,
  className,
  locale = "en",
}: ProductRatingProps) {
  const numericValue = Number(value);

  return (
    <div className={cn("flex items-center gap-1.5 text-sm", className)}>
      <StarIcon className="size-4 fill-warning text-warning" aria-hidden />
      <span className="font-medium">
        {formatNumber(locale, numericValue, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
      </span>
      {typeof numReviews === "number" && (
        <span className="text-muted-foreground">({formatCount(locale, "reviews", numReviews)})</span>
      )}
    </div>
  );
}
