import Link from "next/link";
import { ChevronRightIcon } from "lucide-react";

export type BreadcrumbItem = { label: string; href?: string };
export function Breadcrumbs({ items }: { items: BreadcrumbItem[] }) {
  return <nav aria-label="Breadcrumb" className="overflow-x-auto"><ol className="flex min-w-max items-center gap-1 text-sm text-muted-foreground">{items.map((item, index) => <li key={`${item.label}-${index}`} className="flex items-center gap-1">{index ? <ChevronRightIcon aria-hidden="true" className="size-3.5" /> : null}{item.href ? <Link href={item.href} className="rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{item.label}</Link> : <span aria-current="page" className="text-foreground">{item.label}</span>}</li>)}</ol></nav>;
}
