import type { Metadata } from "next";
import { connection } from "next/server";
import { CouponForm } from "@/components/admin/coupon-form";
import { prisma } from "@/lib/prisma";
export const metadata: Metadata = { title: "Coupons" };
export default async function CouponsPage() { await connection(); const coupons = await prisma.coupon.findMany({ orderBy: { createdAt: "desc" }, take: 100 }); return <section><h2 className="text-2xl font-bold">Coupons</h2><p className="mt-1 text-sm text-muted-foreground">Validated EGP discounts with dates, minimums, and usage limits.</p><div className="mt-6"><CouponForm/></div><div className="mt-6 space-y-4">{coupons.map((coupon) => <CouponForm key={coupon.id} coupon={{ ...coupon, value: coupon.value.toString(), minimumSubtotal: coupon.minimumSubtotal.toString() }}/>) }{coupons.length === 0 ? <p className="rounded-xl border p-8 text-center text-muted-foreground">No coupons yet.</p> : null}</div></section>; }
