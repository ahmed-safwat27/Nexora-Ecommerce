import { normalizeProviderError, ProviderError } from "../errors";
import { providerResponseSchema, type ModelProvider, type ProviderRequest, type ProviderResponse } from "./types";

/**
 * Call a provider with a hard timeout and normalized errors.
 *
 * The timeout is enforced here regardless of what the adapter does: the request's AbortSignal is fired AND the call
 * is raced against the deadline, so an adapter that ignores the signal still cannot hold a request open. Every
 * failure leaves this function as a `ProviderError` with a fixed message.
 */
export async function callProvider(
  provider: ModelProvider,
  request: ProviderRequest,
  options: { timeoutMs: number; clock?: () => number },
): Promise<{ response: ProviderResponse; latencyMs: number }> {
  const clock = options.clock ?? Date.now;
  const started = clock();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ProviderError("timeout"));
    }, options.timeoutMs);
  });

  const call = (async () => provider.generate(request, { signal: controller.signal }))();
  // If the deadline wins, the late settlement of `call` must not become an unhandled rejection.
  call.catch(() => undefined);

  try {
    const raw = await Promise.race([call, deadline]);
    const parsed = providerResponseSchema.safeParse(raw);
    if (!parsed.success) throw new ProviderError("bad_response");
    return { response: parsed.data, latencyMs: Math.max(0, clock() - started) };
  } catch (error) {
    throw normalizeProviderError(error);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
