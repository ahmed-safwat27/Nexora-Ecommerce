import { Skeleton } from "@/components/ui/skeleton";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

/** A filter-bar + list/table shaped skeleton, used by most Admin list pages. */
export async function AdminListLoading({ rows = 6 }: { rows?: number }) {
  const t = getTranslations(await getLocale());
  return (
    <div aria-busy="true" aria-label={t.loadingShort}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <Skeleton className="h-8 w-40" />
          <Skeleton className="mt-2 h-4 w-64" />
        </div>
        <Skeleton className="h-9 w-32" />
      </div>
      <div className="mt-5 grid gap-2 sm:grid-cols-2 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10" />)}
      </div>
      <div className="mt-6 space-y-3">
        {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
      </div>
    </div>
  );
}

/** A card-grid shaped skeleton, used by the Admin dashboard. */
export async function AdminDashboardLoading() {
  const t = getTranslations(await getLocale());
  return (
    <div aria-busy="true" aria-label={t.loadingDashboard}>
      <div className="flex items-end justify-between gap-4">
        <div>
          <Skeleton className="h-8 w-56" />
          <Skeleton className="mt-2 h-4 w-80" />
        </div>
        <Skeleton className="h-10 w-32" />
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 9 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
      </div>
      <div className="mt-8 grid gap-6 xl:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-48 rounded-xl" />)}
      </div>
    </div>
  );
}

/** A single-record detail-page shaped skeleton, used by Admin order details. */
export async function AdminDetailLoading() {
  const t = getTranslations(await getLocale());
  return (
    <div aria-busy="true" aria-label={t.loadingOrder} className="space-y-6">
      <Skeleton className="h-4 w-64" />
      <Skeleton className="h-40 rounded-xl" />
      <div className="grid gap-6 md:grid-cols-2">
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-40 rounded-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
