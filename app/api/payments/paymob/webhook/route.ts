import { getPaymentProvider, isPaymobEnabled } from "@/lib/payments";
import { readBodyWithLimit } from "@/lib/payments/body";
import { processVerifiedPaymentEvent } from "@/lib/payments/events";
import { PaymobCallbackIgnored } from "@/lib/payments/providers/paymob-utils";
import type { AuthenticatedProviderEvent } from "@/lib/payments/types";
import { reportServerError } from "@/lib/observability";
import { recordReconciliationCase } from "@/lib/payments/reconciliation";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isPaymobEnabled()) return Response.json({ error: "Paymob is not configured." }, { status: 503 });
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") return Response.json({ error: "JSON is required." }, { status: 415 });
  const signature = new URL(request.url).searchParams.get("hmac") ?? request.headers.get("x-paymob-hmac");
  const body = await readBodyWithLimit(request);
  if (!body) return Response.json({ error: "Callback is too large." }, { status: 413 });

  // Phase 1: authenticate. Nothing is read from or written to the database until the provider adapter has verified
  // the signature, so a forged, modified or malformed callback can never reach an order or a payment.
  let event: AuthenticatedProviderEvent;
  try {
    event = await getPaymentProvider("PAYMOB").handleWebhook(body, signature);
  } catch (error) {
    if (error instanceof PaymobCallbackIgnored) {
      // Acknowledged so Paymob stops retrying, and applied to nothing. A non-transaction type is only informational. An
      // AUTHENTICATED callback that Nexora will not apply (another integration, or a refund/void/capture child) may mean
      // money moved, so it is an error-level reconciliation item. Identifiers only: never the payload or any customer data.
      if (error.reason === "unsupported_type") {
        console.info("commerce.payment.webhook_ignored", { provider: "PAYMOB", reason: error.reason });
        return Response.json({ accepted: true, result: "ignored" });
      }
      console.error("commerce.payment.reconciliation_required", { provider: "PAYMOB", reason: error.reason, ...error.details });
      // Phase 6: both of these were thrown AFTER the HMAC check, so they are authenticated and become a durable case (once:
      // the key is the signed transaction id). Only signed identifiers are stored. A child transaction is linked to its
      // payment by the exact authenticated Paymob order id so the reviewer sees the context; an integration mismatch is
      // never linked, because it is by definition not Nexora's payment. If the write fails the answer is 500, the provider
      // redelivers, and the case is not lost.
      try {
        await recordReconciliationCase(prisma, {
          provider: "PAYMOB", reason: error.reason, eventType: "TRANSACTION",
          providerPaymentId: error.details.providerPaymentId, providerEventId: `transaction:${error.details.transactionId}`,
          linkByAuthenticatedProviderPaymentId: error.reason === "child_transaction",
        });
      } catch (persistError) {
        reportServerError("commerce.payment.reconciliation_persist_failed", { provider: "PAYMOB", reason: error.reason }, persistError);
        return Response.json({ error: "Payment callback could not be processed." }, { status: 500 });
      }
      return Response.json({ accepted: true, result: "ignored" });
    }
    reportServerError("commerce.payment.webhook_rejected", { provider: "PAYMOB" }, error);
    return Response.json({ error: "Invalid payment callback." }, { status: 400 });
  }

  // Phase 2: apply. A failure here is Nexora's, not the callback's: answer 500 so the provider can redeliver a genuine
  // payment confirmation instead of treating a transient database error as a rejected callback.
  try {
    const result = await processVerifiedPaymentEvent({ provider: "PAYMOB", eventType: "TRANSACTION", ...event });
    return Response.json({ accepted: true, result });
  } catch (error) {
    reportServerError("commerce.payment.webhook_processing_failed", { provider: "PAYMOB" }, error);
    return Response.json({ error: "Payment callback could not be processed." }, { status: 500 });
  }
}
