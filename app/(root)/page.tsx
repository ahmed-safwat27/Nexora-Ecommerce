import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowRightIcon, PackageCheckIcon, ShieldCheckIcon } from "lucide-react";
import ProductList from "@/components/shared/product/product-list";
import { buttonVariants } from "@/components/ui/button";
import { getActiveCategories, getFeaturedProducts, getLatestProducts } from "@/lib/actions/product.actions";

export const metadata: Metadata = {
  title: "Expressive everyday objects",
  description: "Explore Nexora clothing, bags, cups, accessories, and limited creative editions designed for everyday expression.",
  alternates: { canonical: "/" }
};

export default async function HomePage() {
  const [categories, featured, latest] = await Promise.all([getActiveCategories(), getFeaturedProducts(), getLatestProducts()]);
  const heroProduct = featured[0] ?? latest[0];

  return (
    <div className="space-y-16 sm:space-y-20">
      {/* Hero Section */}
      <section className="grid overflow-hidden rounded-3xl border bg-card lg:min-h-[34rem] lg:grid-cols-[1.05fr_0.95fr]">
        <div className="flex flex-col justify-center px-6 py-12 sm:px-10 lg:px-12">
          <p className="flex items-center gap-3 text-xs font-semibold uppercase tracking-[0.22em] text-muted-foreground">
            <span className="h-px w-8 bg-accent" />
            Nexora · Edition 01
          </p>
          <h1 className="mt-7 max-w-2xl text-5xl font-black leading-[0.93] tracking-[-0.05em] sm:text-6xl xl:text-7xl">
            Ordinary objects.<span className="block text-primary">Unmistakably yours.</span>
          </h1>
          <p className="mt-6 max-w-lg text-base leading-7 text-muted-foreground sm:text-lg">
            Clothing, carry pieces, and daily objects reframed through confident form and useful detail.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/search" className={buttonVariants({ size: "lg" })}>
              Explore all objects <ArrowRightIcon />
            </Link>
            <Link href="/categories" className={buttonVariants({ variant: "outline", size: "lg" })}>
              Browse categories
            </Link>
          </div>
        </div>
        <div className="relative min-h-80 overflow-hidden border-t bg-surface-2 lg:border-l lg:border-t-0">
          {heroProduct ? (
            <>
              <Image
                src={heroProduct.images[0]}
                alt={heroProduct.name}
                fill
                priority
                sizes="(min-width: 1024px) 45vw, 100vw"
                className="object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-background/90 p-4 backdrop-blur-sm sm:m-5 sm:rounded-xl sm:border">
                <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Featured object</p>
                <Link href={`/product/${heroProduct.slug}`} className="mt-1 flex items-center justify-between gap-4 font-semibold hover:text-primary">
                  <span>{heroProduct.name}</span>
                  <ArrowRightIcon className="size-4" />
                </Link>
              </div>
            </>
          ) : (
            <div aria-hidden="true" className="grid h-full place-items-center">
              <span className="grid size-40 rotate-6 place-items-center rounded-3xl bg-accent text-5xl font-black text-accent-foreground">NX</span>
            </div>
          )}
        </div>
      </section>

      {/* Categories Section */}
      {categories.length ? (
        <section aria-labelledby="category-heading">
          <div className="mb-6 flex items-end justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Find your direction</p>
              <h2 id="category-heading" className="mt-2 text-3xl font-bold tracking-tight">Explore by category</h2>
            </div>
            <Link href="/categories" className={buttonVariants({ variant: "ghost" })}>
              View all <ArrowRightIcon />
            </Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {categories.slice(0, 4).map((category, index) => (
              <Link
                key={category.id}
                href={`/categories/${category.slug}`}
                className="group relative min-h-48 overflow-hidden rounded-2xl border bg-card p-5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              >
                <span
                  aria-hidden="true"
                  className={`absolute -bottom-8 -right-6 size-32 rounded-full ${index % 3 === 0 ? "bg-primary" : index % 3 === 1 ? "bg-secondary" : "bg-accent"} opacity-80 transition-transform group-hover:scale-110`}
                />
                <p className="relative text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">0{index + 1}</p>
                <div className="relative mt-16">
                  <h3 className="text-xl font-bold">{category.name}</h3>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{category.description ?? "Discover objects in this Nexora category."}</p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {/* Featured Products */}
      {featured.length ? <ProductList title="Objects in focus" products={featured} /> : null}

      {/* Brand Story Section */}
      <section className="grid gap-8 rounded-3xl border bg-card p-7 sm:p-10 lg:grid-cols-[0.8fr_1.2fr] lg:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-secondary">The Nexora approach</p>
          <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">Useful first. Expressive always.</h2>
        </div>
        <div>
          <p className="max-w-2xl leading-7 text-muted-foreground">
            We present familiar products as deliberate objects—clear in purpose, confident in form, and easy to make part of your everyday.
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <div className="flex gap-3 rounded-xl bg-background p-4">
              <ShieldCheckIcon className="size-5 text-primary" />
              <div>
                <p className="font-medium">Server-verified availability</p>
                <p className="text-sm text-muted-foreground">Price and stock are checked before ordering.</p>
              </div>
            </div>
            <div className="flex gap-3 rounded-xl bg-background p-4">
              <PackageCheckIcon className="size-5 text-secondary" />
              <div>
                <p className="font-medium">Exact option, clear choice</p>
                <p className="text-sm text-muted-foreground">Your selected size or color follows the cart.</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* New Arrivals */}
      <section>
        <div className="mb-6 flex items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Recently released</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight">Newest objects</h2>
          </div>
          <Link href="/search?sort=newest" className={buttonVariants({ variant: "ghost" })}>
            Shop newest <ArrowRightIcon />
          </Link>
        </div>
        <ProductList products={latest} />
      </section>

      {/* CTA Section */}
      <section className="flex flex-col items-start justify-between gap-6 rounded-3xl bg-foreground px-7 py-10 text-background sm:flex-row sm:items-center sm:px-10">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] opacity-60">Continue exploring</p>
          <h2 className="mt-2 text-3xl font-black tracking-tight">Find the object that feels like yours.</h2>
        </div>
        <Link href="/search" className={buttonVariants({ variant: "secondary", size: "lg" })}>
          Open the catalog <ArrowRightIcon />
        </Link>
      </section>
    </div>
  );
}
