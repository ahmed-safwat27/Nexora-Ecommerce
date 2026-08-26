import { Skeleton } from "@/components/ui/skeleton";

export default function ProductPageLoading() {
  return (
    <section className="grid gap-8 md:grid-cols-2 lg:grid-cols-[1.1fr_1fr_0.8fr]">
      <div className="flex flex-col gap-4">
        <Skeleton className="aspect-square w-full rounded-lg" />
        <div className="flex gap-2">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="size-16 rounded-md" />
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-5 w-1/4" />
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-24 w-full" />
      </div>

      <Skeleton className="h-48 w-full rounded-lg" />
    </section>
  );
}
