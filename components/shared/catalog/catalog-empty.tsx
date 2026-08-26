import Link from "next/link";
import { SearchXIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
export function CatalogEmpty({ query }: { query?: string }) {
  return <div className="rounded-2xl border bg-card px-6 py-14 text-center"><SearchXIcon className="mx-auto size-10 text-muted-foreground" /><h2 className="mt-4 text-xl font-semibold">{query ? `Nothing matched “${query}”` : "No products match these filters"}</h2><p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">Try a broader search, clear the current filters, or explore the full Nexora catalog.</p><div className="mt-6 flex flex-wrap justify-center gap-3"><Link href="/search" className={buttonVariants()}>Clear and explore</Link><Link href="/categories" className={buttonVariants({ variant: "outline" })}>Browse categories</Link></div></div>;
}
