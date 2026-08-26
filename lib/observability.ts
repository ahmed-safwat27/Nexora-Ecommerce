type LogValue = string | number | boolean | null | undefined;

/**
 * Log an operational failure without serializing arbitrary Error objects.
 * Prisma/provider errors can contain SQL, request data, or connection details,
 * so production logs retain only a stable event, safe identifiers, the error
 * class, and a short machine-readable code when one exists.
 */
export function reportServerError(
  event: string,
  context: Record<string, LogValue>,
  error: unknown,
) {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  const candidate = typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
  const errorCode = candidate && /^[A-Z0-9_-]{1,32}$/i.test(candidate)
    ? candidate
    : undefined;

  console.error(event, { ...context, errorName, errorCode });
}
