import { getPaymentProvider, isPaymobEnabled } from "@/lib/payments";
import { processVerifiedPaymentEvent } from "@/lib/payments/events";
import { reportServerError } from "@/lib/observability";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isPaymobEnabled()) return Response.json({ error: "Paymob is not configured." }, { status: 503 });
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") return Response.json({ error: "JSON is required." }, { status: 415 });
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > 262_144) return Response.json({ error: "Callback is too large." }, { status: 413 });
  const signature = new URL(request.url).searchParams.get("hmac") ?? request.headers.get("x-paymob-hmac");
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > 262_144) return Response.json({ error: "Callback is too large." }, { status: 413 });
  try {
    const event = await getPaymentProvider("PAYMOB").handleWebhook(body, signature);
    const result = await processVerifiedPaymentEvent({ provider: "PAYMOB", eventType: "TRANSACTION", ...event });
    return Response.json({ accepted: true, result });
  } catch (error) {
    reportServerError("commerce.payment.webhook_rejected", { provider: "PAYMOB" }, error);
    return Response.json({ error: "Invalid payment callback." }, { status: 400 });
  }
}
