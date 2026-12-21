import { moneyToCents } from "@/lib/commerce/money";
import { prisma } from "@/lib/prisma";

/** Sum of recorded (administrator-verified) refunds per payment, in integer cents. One bounded query for a page of payments. */
export async function sumRecordedRefundsByPayment(paymentIds: string[]): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (paymentIds.length === 0) return totals;
  const rows = await prisma.paymentRefundRecord.groupBy({ by: ["paymentId"], where: { paymentId: { in: paymentIds } }, _sum: { amount: true } });
  for (const row of rows) totals.set(row.paymentId, row._sum.amount ? moneyToCents(row._sum.amount.toFixed(2)) : 0);
  return totals;
}
