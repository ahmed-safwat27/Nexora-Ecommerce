import { Skeleton } from "@/components/ui/skeleton";
import { Container } from "@/components/ui/container";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

// Mirrors the homepage's full-width structure so the skeleton doesn't jump when content arrives.
export default async function HomeLoading() {
  const t = getTranslations(await getLocale());
  return (
    <div aria-busy="true">
      <span role="status" className="sr-only">{t.loadingPage}</span>
      <Container className="grid items-center gap-10 py-12 sm:py-16 lg:grid-cols-12 lg:gap-12 lg:py-24">
        <div className="space-y-5 lg:col-span-7">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-16 w-4/5 max-w-2xl" />
          <Skeleton className="h-16 w-3/5 max-w-xl" />
          <Skeleton className="h-5 w-full max-w-lg" />
          <Skeleton className="h-9 w-44" />
        </div>
        <Skeleton className="mx-auto aspect-[4/5] w-full max-w-md rounded-3xl lg:col-span-5 lg:max-w-none" />
      </Container>
      <Container className="grid grid-cols-2 gap-3 py-12 sm:gap-5 md:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="space-y-3">
            <Skeleton className="aspect-[4/5] rounded-xl" />
            <Skeleton className="h-5 w-4/5" />
            <Skeleton className="h-5 w-1/3" />
          </div>
        ))}
      </Container>
    </div>
  );
}
