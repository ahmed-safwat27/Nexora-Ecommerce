import type { Metadata } from "next";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { CatalogSearch } from "@/components/shared/catalog/catalog-search";
import { parseCatalogQuery } from "@/lib/catalog-utils";
import { getCatalogProducts } from "@/lib/actions/product.actions";
import { convertToPlainObject } from "@/lib/utils";

export const metadata: Metadata = { title: "Shop products" };

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = parseCatalogQuery(await searchParams);
  const result = await getCatalogProducts(query);

  return (
    <div className="space-y-8">
      <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Shop" }]} />
      <CatalogSearch initialQuery={query} initialResult={convertToPlainObject(result)} />
    </div>
  );
}
