import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRightIcon } from "lucide-react";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import ProductList from "@/components/shared/product/product-list";
import { buttonVariants } from "@/components/ui/button";
import { getCatalogProducts } from "@/lib/actions/product.actions";
import { prisma } from "@/lib/prisma";
import { slugSchema } from "@/lib/validators";
type Props = { params: Promise<{ slug: string }> };
async function categoryFor(slug: string) { const parsed = slugSchema.safeParse(slug); return parsed.success ? prisma.category.findFirst({ where: { slug: parsed.data, status: "ACTIVE" }, select: { name: true, description: true, slug: true } }) : null; }
export async function generateMetadata({ params }: Props): Promise<Metadata> { const category = await categoryFor((await params).slug); return category ? { title: category.name, description: category.description ?? `Shop ${category.name} at Nexora.`, alternates: { canonical: `/categories/${category.slug}` }, openGraph: { title: `${category.name} | Nexora`, description: category.description ?? `Explore ${category.name} at Nexora.` } } : { title: "Category not found" }; }
export default async function CategoryPage({ params }: Props) { const category = await categoryFor((await params).slug); if (!category) notFound(); const result = await getCatalogProducts({ q: "", category: category.slug, sort: "newest", page: 1 }); return <section className="space-y-8"><Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Categories", href: "/categories" }, { label: category.name }]} /><header className="grid gap-6 overflow-hidden rounded-3xl border bg-card p-7 sm:p-10 lg:grid-cols-[1fr_auto] lg:items-end"><div><p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Nexora category</p><h1 className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">{category.name}</h1><p className="mt-4 max-w-2xl leading-7 text-muted-foreground">{category.description ?? `Explore active ${category.name.toLowerCase()} from the Nexora catalog.`}</p></div><div className="flex items-center gap-3"><span className="text-sm text-muted-foreground">{result.totalProducts} product{result.totalProducts === 1 ? "" : "s"}</span><Link href={`/search?category=${category.slug}`} className={buttonVariants({ variant: "outline" })}>Filter & sort <ArrowRightIcon /></Link></div></header><ProductList products={result.products} /></section>; }
