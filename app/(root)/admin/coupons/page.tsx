import type { Metadata } from "next";
import { connection } from "next/server";
import { CouponForm } from "@/components/admin/coupon-form";
import { prisma } from "@/lib/prisma";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { requireAdminPage } from "@/lib/admin-guard";
export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).adminNavCoupons }; }
export default async function CouponsPage() {
  await requireAdminPage(); await connection(); const t = getTranslations(await getLocale()); const coupons = await prisma.coupon.findMany({ orderBy: { createdAt: "desc" }, take: 100 }); return <section><h2 className="text-2xl font-bold">{t.adminNavCoupons}</h2><p className="mt-1 text-sm text-muted-foreground">{t.couponsIntro}</p><div className="mt-6"><CouponForm/></div><div className="mt-6 space-y-4">{coupons.map((coupon) => <CouponForm key={coupon.id} coupon={{ ...coupon, value: coupon.value.toString(), minimumSubtotal: coupon.minimumSubtotal.toString() }}/>) }{coupons.length === 0 ? <p className="rounded-xl border p-8 text-center text-muted-foreground">{t.noCouponsYet}</p> : null}</div></section>; }
