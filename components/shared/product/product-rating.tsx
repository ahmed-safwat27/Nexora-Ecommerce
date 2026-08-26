import { StarIcon } from "lucide-react";

import { cn } from "@/lib/utils";

type ProductRatingProps = {
  /** A numeric string, e.g. the result of converting Prisma's `Decimal`. */
  value: string;
  numReviews?: number;
  className?: string;
};

export default function ProductRating({
  value,
  numReviews,
  className,
}: ProductRatingProps) {
  const numericValue = Number(value);

  return (
    <div className={cn("flex items-center gap-1.5 text-sm", className)}>
      <StarIcon className="size-4 fill-amber-400 text-amber-400" aria-hidden />
      <span className="font-medium">{numericValue.toFixed(1)}</span>
      {typeof numReviews === "number" && (
        <span className="text-muted-foreground">
          ({numReviews} {numReviews === 1 ? "review" : "reviews"})
        </span>
      )}
    </div>
  );
}
