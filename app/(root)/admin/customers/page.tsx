import type { Metadata } from "next";
import { connection } from "next/server";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import ProductPrice from "@/components/shared/product/product-price";
import { prisma } from "@/lib/prisma";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { formatDate, formatNumber } from "@/lib/format";
import { formatMessage } from "@/lib/i18n";
import { requireAdminPage } from "@/lib/admin-guard";
export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).adminNavCustomers }; }
export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage(); await connection(); const locale = await getLocale(); const t = getTranslations(locale);
  const p=await searchParams; const q=typeof p.q==="string"?p.q.trim().slice(0,100):""; const requestedPage=Math.max(1,Number(typeof p.page==="string"?p.page:1)||1); const where=q ? { OR:[{email:{contains:q,mode:"insensitive" as const}},{name:{contains:q,mode:"insensitive" as const}},{orders:{some:{orderNumber:{contains:q,mode:"insensitive" as const}}}}] } : {};
  // Clamp to the last real page first, so an out-of-range ?page=N never turns
  // into a large, wasted OFFSET in the findMany below.
  const total=await prisma.user.count({where}); const pages=Math.max(1,Math.ceil(total/25)); const page=Math.min(requestedPage,pages);
  const customers=await prisma.user.findMany({ where, select:{id:true,name:true,email:true,createdAt:true,_count:{select:{orders:true}}}, orderBy:{createdAt:"desc"},skip:(page-1)*25,take:25 }); const totals=customers.length ? await prisma.order.groupBy({ by:["userId"], where:{userId:{in:customers.map((customer)=>customer.id)},status:{not:"CANCELLED"},currency:"EGP"},_sum:{totalPrice:true} }) : [];
  const totalByUser=new Map(totals.map((total)=>[total.userId,total._sum.totalPrice?.toString()??"0.00"]));
  return <section><h2 className="text-2xl font-bold">{t.adminNavCustomers}</h2><p className="mt-1 text-sm text-muted-foreground">{t.customersIntro}</p><form className="mt-5"><input name="q" defaultValue={q} placeholder={t.customerSearchPlaceholder} aria-label={t.customerSearchPlaceholder} className="h-10 w-full max-w-md rounded-md border bg-background px-3"/></form><div className="mt-6 overflow-x-auto rounded-xl border" tabIndex={0}><table className="w-full text-start text-sm"><thead><tr><th className="p-3">{t.customerCol}</th><th className="p-3">{t.joinedCol}</th><th className="p-3">{t.footerOrders}</th><th className="p-3">{t.egpGrossOrderValue}</th></tr></thead><tbody>{customers.map((customer)=><tr key={customer.id} className="border-t"><td className="p-3"><span className="font-medium">{customer.name??t.unnamed}</span><span className="block text-muted-foreground">{customer.email}</span></td><td className="p-3">{formatDate(locale, customer.createdAt)}</td><td className="p-3">{formatNumber(locale, customer._count.orders)}</td><td className="p-3"><ProductPrice locale={locale} value={totalByUser.get(customer.id)??"0.00"}/></td></tr>)}</tbody></table></div><nav className="mt-5 flex items-center justify-between" aria-label={t.customerPages}><Link className={buttonVariants({variant:"outline",className:page===1?"pointer-events-none opacity-50":""})} href={`/admin/customers?q=${encodeURIComponent(q)}&page=${page-1}`}>{t.previous}</Link><span>{formatMessage(t.pageOf, { page: formatNumber(locale, page), total: formatNumber(locale, pages) })}</span><Link className={buttonVariants({variant:"outline",className:page===pages?"pointer-events-none opacity-50":""})} href={`/admin/customers?q=${encodeURIComponent(q)}&page=${page+1}`}>{t.next}</Link></nav></section>;
}
