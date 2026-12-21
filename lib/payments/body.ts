/** Largest provider callback Nexora will read. A Paymob transaction callback is a few kilobytes. */
export const PAYMENT_CALLBACK_MAX_BYTES = 262_144;

/**
 * Reads a request body but never holds more than `limit` bytes: the declared Content-Length is checked first, and the
 * stream is cut off as soon as the running total passes the limit, so a missing or dishonest Content-Length (chunked
 * uploads) cannot make the server buffer an arbitrarily large body. Returns `null` when the body is too large.
 */
export async function readBodyWithLimit(request: Request, limit: number = PAYMENT_CALLBACK_MAX_BYTES): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}
