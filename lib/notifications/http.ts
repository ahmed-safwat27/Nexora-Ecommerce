import "server-only";

import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { getLocale } from "@/lib/i18n-server";
import type { NotificationAudienceName } from "./constants";
import { decodeCursor, parsePageLimit } from "./cursor";
import { notificationHref, renderNotificationContent, type NotificationView } from "./render";
import { countUnread, listNotifications, type StoredNotification } from "./service";
import type { Locale } from "@/lib/i18n";

/**
 * Shared behaviour of the four notification read endpoints (customer and administrator, list and unread count).
 * The caller has ALREADY authenticated and authorized the request and passes the recipient it derived on the server;
 * nothing below reads a recipient, audience or role from the request.
 */

const HEADERS = { "Cache-Control": "private, no-store" } as const;
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...HEADERS, ...extra } });

export const unauthenticated = () => json({ error: "UNAUTHENTICATED" }, 401);
export const forbidden = () => json({ error: "FORBIDDEN" }, 403);

export function toView(locale: Locale, row: StoredNotification): NotificationView {
  const content = renderNotificationContent(locale, row);
  return { id: row.id, type: row.type, title: content.title, message: content.message, severity: content.severity, href: notificationHref(row), isRead: row.isRead, createdAt: row.createdAt.toISOString() };
}

function limited(scope: { userId: string; audience: NotificationAudienceName }) {
  const result = consumeRateLimit(`notifications:read:${scope.audience}:${scope.userId}`, RATE_LIMITS.NOTIFICATIONS_READ_PER_USER);
  return result.allowed ? null : json({ error: "RATE_LIMITED" }, 429, { "Retry-After": String(result.retryAfterSeconds) });
}

/**
 * GET list. Accepts ONLY `cursor` and `limit`. Any other parameter (for example `userId`, `recipientId`, `audience`) is
 * rejected rather than ignored, so a client that tries to name a recipient learns immediately that it cannot.
 */
export async function listResponse(request: Request, scope: { userId: string; audience: NotificationAudienceName }): Promise<Response> {
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) if (key !== "cursor" && key !== "limit") return json({ error: "INVALID_QUERY" }, 400);
  if (params.getAll("cursor").length > 1 || params.getAll("limit").length > 1) return json({ error: "INVALID_QUERY" }, 400);
  const limit = parsePageLimit(params.get("limit"));
  const rawCursor = params.get("cursor");
  const cursor = rawCursor === null ? null : decodeCursor(rawCursor);
  if (limit === null || (rawCursor !== null && cursor === null)) return json({ error: "INVALID_QUERY" }, 400);

  const blocked = limited(scope);
  if (blocked) return blocked;

  const locale = await getLocale();
  const [page, unreadCount] = await Promise.all([listNotifications(prisma, { ...scope, limit, cursor }), countUnread(prisma, scope)]);
  return json({ items: page.items.map((row) => toView(locale, row)), nextCursor: page.nextCursor, unreadCount });
}

/** GET unread count only: the cheap request the badge polls. No parameters are accepted. */
export async function countResponse(request: Request, scope: { userId: string; audience: NotificationAudienceName }): Promise<Response> {
  if ([...new URL(request.url).searchParams.keys()].length > 0) return json({ error: "INVALID_QUERY" }, 400);
  const blocked = limited(scope);
  if (blocked) return blocked;
  return json({ unreadCount: await countUnread(prisma, scope) });
}
