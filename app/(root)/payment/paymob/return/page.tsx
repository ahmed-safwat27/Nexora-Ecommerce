import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
export const metadata: Metadata={title:"Paymob payment status"};
export default async function PaymobReturnPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) { const session=await auth();if(!session?.user?.id)redirect("/auth/signin?callbackUrl=/account/orders");const params=await searchParams;const supplied=typeof params.order==="string"?params.order:"";const orderNumber=/^NX-[A-F0-9]{12}$/.test(supplied)?supplied:undefined;const order=await prisma.order.findFirst({where:{userId:session.user.id,paymentMethod:"ONLINE",...(orderNumber?{orderNumber}:{})},orderBy:{createdAt:"desc"},select:{id:true}});if(!order)redirect("/account/orders");redirect(`/order/${order.id}`); }
