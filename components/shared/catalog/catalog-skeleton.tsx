import { Skeleton } from "@/components/ui/skeleton";

/** Product-grid placeholder: same grid classes as `ProductList`. */
export function ProductGridSkeleton({ label, count = 4 }: { label: string; count?: number }) {
  return (
    <div aria-busy="true">
      <span role="status" className="sr-only">{label}</span>
      <div aria-hidden="true" className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: count }).map((_, i) => <Skeleton key={i} className="aspect-[4/5] rounded-xl" />)}
      </div>
    </div>
  );
}

/** Whole `/search` body placeholder (filter card + grid). */
export function SearchPageSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" className="space-y-8">
      <span role="status" className="sr-only">{label}</span>
      <div aria-hidden="true" className="space-y-8">
        <div className="rounded-3xl border p-8">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="mt-3 h-10 w-72 max-w-full" />
          <div className="mt-6 grid gap-3 md:grid-cols-4">
            <Skeleton className="h-10 md:col-span-2" />
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="aspect-[4/5] rounded-xl" />)}
        </div>
      </div>
    </div>
  );
}
