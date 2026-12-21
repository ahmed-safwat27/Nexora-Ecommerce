import "server-only";

import type { PrismaClient } from "@/lib/generated/prisma/client";
import { decodeConversationCursor, encodeConversationCursor } from "./cursor";
import {
  SUPPORT_CONVERSATION_MAX_PAGE_SIZE, SUPPORT_CONVERSATION_PAGE_SIZE, SUPPORT_MESSAGE_MAX_PAGE_SIZE, SUPPORT_MESSAGE_PAGE_SIZE,
  SUPPORT_ORDER_OPTION_LIMIT, SUPPORT_UNREAD_COUNT_CAP, SUPPORT_VIEW_STATUS,
  type SupportCategory, type SupportInboxView, type SupportSenderRole, type SupportStatus,
} from "./model";
import { adminCanReply, customerCanReply } from "./state-machine";
import { escapeLike } from "./validation";

/**
 * Support reads (Phase 8). Every query is bounded (keyset pages, a hard cap on page size), selects explicit fields (never a
 * whole User row: no password hash, no session data, no address), and, for customers, carries the owner in its WHERE clause, so
 * "not yours" and "does not exist" are the same empty answer. DTOs hold ISO strings and plain values only, so they can cross
 * into client components and be serialized without leaking anything that was not selected on purpose.
 *
 * There is no per-row unread query and no per-message scan: unread state is two integer comparisons on the conversation row
 * (see the cursor comment on the SupportConversation model).
 */

type Db = Pick<PrismaClient, "supportConversation" | "supportMessage" | "order" | "$queryRaw">;

const clampLimit = (limit: number | undefined, fallback: number, max: number) => Math.min(Math.max(Math.trunc(limit ?? fallback) || fallback, 1), max);

// ---- DTOs -------------------------------------------------------------------------------------------------------------------
export type SupportOrderRef = { id: string; orderNumber: string };

export type CustomerConversationSummary = {
  id: string; subject: string | null; category: SupportCategory; status: SupportStatus;
  createdAt: string; lastMessageAt: string; lastMessagePreview: string | null;
  /** Support wrote something this customer has not opened yet. */
  unread: boolean;
  /** The latest message in the conversation is from the support team. */
  latestFromSupport: boolean;
  relatedOrder: SupportOrderRef | null;
};

export type CustomerConversationDetail = CustomerConversationSummary & {
  messageSeq: number; ownReadSeq: number; supportReadSeq: number; canReply: boolean;
};

/** A timeline message as a CUSTOMER sees it. No sender id, no email, nothing about the administrator who wrote it. */
export type CustomerMessage = { id: string; seq: number; senderRole: SupportSenderRole; content: string; createdAt: string };

export type AdminMessage = CustomerMessage & { authorName: string | null };

export type Page<T> = { items: T[]; nextCursor: string | null };
export type MessagePage<T> = { messages: T[]; hasEarlier: boolean };

// ---- Customer ---------------------------------------------------------------------------------------------------------------
const customerSelect = {
  id: true, subject: true, category: true, status: true, createdAt: true, lastMessageAt: true, lastMessagePreview: true,
  messageSeq: true, lastAdminSeq: true, customerReadSeq: true, adminReadSeq: true, customerId: true,
  relatedOrder: { select: { id: true, orderNumber: true, userId: true } },
} as const;

type CustomerRow = {
  id: string; subject: string | null; category: SupportCategory; status: SupportStatus; createdAt: Date; lastMessageAt: Date; lastMessagePreview: string | null;
  messageSeq: number; lastAdminSeq: number; customerReadSeq: number; adminReadSeq: number; customerId: string;
  relatedOrder: { id: string; orderNumber: string; userId: string } | null;
};

function toCustomerSummary(row: CustomerRow): CustomerConversationSummary {
  return {
    id: row.id, subject: row.subject, category: row.category, status: row.status,
    createdAt: row.createdAt.toISOString(), lastMessageAt: row.lastMessageAt.toISOString(), lastMessagePreview: row.lastMessagePreview,
    unread: row.lastAdminSeq > row.customerReadSeq,
    latestFromSupport: row.messageSeq > 0 && row.lastAdminSeq === row.messageSeq,
    // Defense in depth: an order is only ever shown to the customer who owns it.
    relatedOrder: row.relatedOrder && row.relatedOrder.userId === row.customerId ? { id: row.relatedOrder.id, orderNumber: row.relatedOrder.orderNumber } : null,
  };
}

/** The signed-in customer's conversations, most recent activity first, one bounded keyset page. */
export async function listCustomerConversations(db: Pick<Db, "supportConversation">, customerId: string, options: { cursor?: unknown; limit?: number } = {}): Promise<Page<CustomerConversationSummary>> {
  const limit = clampLimit(options.limit, SUPPORT_CONVERSATION_PAGE_SIZE, SUPPORT_CONVERSATION_MAX_PAGE_SIZE);
  const cursor = decodeConversationCursor(options.cursor);
  const rows = (await db.supportConversation.findMany({
    where: {
      customerId,
      ...(cursor ? { OR: [{ lastMessageAt: { lt: cursor.lastMessageAt } }, { lastMessageAt: cursor.lastMessageAt, id: { lt: cursor.id } }] } : {}),
    },
    orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: customerSelect,
  })) as CustomerRow[];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map(toCustomerSummary), nextCursor: rows.length > limit && last ? encodeConversationCursor({ lastMessageAt: last.lastMessageAt, id: last.id }) : null };
}

/** One conversation of this customer, or null (also when it belongs to someone else). */
export async function getCustomerConversation(db: Pick<Db, "supportConversation">, customerId: string, conversationId: string): Promise<CustomerConversationDetail | null> {
  const row = (await db.supportConversation.findFirst({ where: { id: conversationId, customerId }, select: customerSelect })) as CustomerRow | null;
  if (!row) return null;
  return { ...toCustomerSummary(row), messageSeq: row.messageSeq, ownReadSeq: row.customerReadSeq, supportReadSeq: row.adminReadSeq, canReply: customerCanReply(row.status) };
}

const messageSelect = { id: true, seq: true, senderRole: true, content: true, createdAt: true } as const;

type MessageRow = { id: string; seq: number; senderRole: SupportSenderRole; content: string; createdAt: Date };
const toMessage = (row: MessageRow): CustomerMessage => ({ id: row.id, seq: row.seq, senderRole: row.senderRole, content: row.content, createdAt: row.createdAt.toISOString() });

export type MessageWindow = { beforeSeq?: number; afterSeq?: number; limit?: number };

/**
 * A window of a customer's own conversation, oldest first.
 *  - default / `beforeSeq`: the newest page (or the page just before `beforeSeq`); `hasEarlier` says whether older messages exist.
 *  - `afterSeq`: messages newer than `afterSeq` (live updates), oldest first, bounded.
 * Ownership is part of the query itself (`conversation.customerId`), so a foreign id returns an empty window.
 */
export async function listCustomerMessages(db: Pick<Db, "supportMessage">, customerId: string, conversationId: string, window: MessageWindow = {}): Promise<MessagePage<CustomerMessage>> {
  const limit = clampLimit(window.limit, SUPPORT_MESSAGE_PAGE_SIZE, SUPPORT_MESSAGE_MAX_PAGE_SIZE);
  const base = { conversationId, conversation: { customerId } };
  if (window.afterSeq !== undefined) {
    const rows = await db.supportMessage.findMany({ where: { ...base, seq: { gt: Math.max(0, Math.trunc(window.afterSeq)) } }, orderBy: { seq: "asc" }, take: limit, select: messageSelect });
    return { messages: rows.map(toMessage), hasEarlier: false };
  }
  const rows = await db.supportMessage.findMany({
    where: { ...base, ...(window.beforeSeq !== undefined ? { seq: { lt: Math.trunc(window.beforeSeq) } } : {}) },
    orderBy: { seq: "desc" }, take: limit + 1, select: messageSelect,
  });
  return { messages: rows.slice(0, limit).reverse().map(toMessage), hasEarlier: rows.length > limit };
}

/** Conversations of this customer with something unread, counted over at most SUPPORT_UNREAD_COUNT_CAP rows. */
export async function countCustomerUnreadConversations(db: Pick<Db, "$queryRaw">, customerId: string): Promise<number> {
  const rows = await db.$queryRaw<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM (
      SELECT 1 FROM "SupportConversation" WHERE "customerId" = ${customerId}::uuid AND "lastAdminSeq" > "customerReadSeq" LIMIT ${SUPPORT_UNREAD_COUNT_CAP}
    ) AS unread`;
  return rows[0]?.count ?? 0;
}

export type OrderOption = { id: string; orderNumber: string; createdAt: string };

/** The customer's own most recent orders, for the "related order" selector. Selected fields only: no address, no items, no totals. */
export async function listCustomerOrderOptions(db: Pick<Db, "order">, customerId: string): Promise<OrderOption[]> {
  const rows = await db.order.findMany({ where: { userId: customerId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: SUPPORT_ORDER_OPTION_LIMIT, select: { id: true, orderNumber: true, createdAt: true } });
  return rows.map((row) => ({ id: row.id, orderNumber: row.orderNumber, createdAt: row.createdAt.toISOString() }));
}

// ---- Administrator ----------------------------------------------------------------------------------------------------------
// Callers MUST have verified the administrator role (page or action) before calling any function below.

export type AdminConversationSummary = {
  id: string; subject: string | null; category: SupportCategory; status: SupportStatus;
  createdAt: string; lastMessageAt: string; lastMessagePreview: string | null;
  /** The customer wrote something no administrator has opened yet. */
  unread: boolean;
  customer: { id: string; name: string | null; email: string };
  relatedOrder: { id: string; orderNumber: string } | null;
};

const adminSelect = {
  id: true, subject: true, category: true, status: true, createdAt: true, lastMessageAt: true, lastMessagePreview: true,
  messageSeq: true, lastCustomerSeq: true, adminReadSeq: true, customerReadSeq: true,
  customer: { select: { id: true, name: true, email: true } },
  relatedOrder: { select: { id: true, orderNumber: true } },
} as const;

type AdminRow = {
  id: string; subject: string | null; category: SupportCategory; status: SupportStatus; createdAt: Date; lastMessageAt: Date; lastMessagePreview: string | null;
  messageSeq: number; lastCustomerSeq: number; adminReadSeq: number; customerReadSeq: number;
  customer: { id: string; name: string | null; email: string }; relatedOrder: { id: string; orderNumber: string } | null;
};

const toAdminSummary = (row: AdminRow): AdminConversationSummary => ({
  id: row.id, subject: row.subject, category: row.category, status: row.status,
  createdAt: row.createdAt.toISOString(), lastMessageAt: row.lastMessageAt.toISOString(), lastMessagePreview: row.lastMessagePreview,
  unread: row.lastCustomerSeq > row.adminReadSeq,
  customer: row.customer, relatedOrder: row.relatedOrder,
});

export type AdminInboxFilters = { view: SupportInboxView; q: string; unread: boolean; cursor?: unknown; limit?: number };

/**
 * The administrator inbox: one bounded keyset page ordered by latest activity. `q` matches the subject, the customer's name or
 * email, or the related order number (case-insensitive substring). Prisma passes `contains` terms to ILIKE UNESCAPED (verified
 * against PostgreSQL: "%" and "_" matched every row), so the term is escaped here and "%" / "_" / "\\" match literally.
 */
export async function listAdminConversations(db: Pick<Db, "supportConversation">, filters: AdminInboxFilters): Promise<Page<AdminConversationSummary>> {
  const limit = clampLimit(filters.limit, SUPPORT_CONVERSATION_PAGE_SIZE, SUPPORT_CONVERSATION_MAX_PAGE_SIZE);
  const cursor = decodeConversationCursor(filters.cursor);
  const q = escapeLike(filters.q.trim());
  const rows = (await db.supportConversation.findMany({
    where: {
      AND: [
        filters.view === "all" ? {} : { status: SUPPORT_VIEW_STATUS[filters.view] },
        filters.unread ? { lastCustomerSeq: { gt: db.supportConversation.fields.adminReadSeq } } : {},
        q ? { OR: [
          { subject: { contains: q, mode: "insensitive" } },
          { customer: { is: { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } } },
          { relatedOrder: { is: { orderNumber: { contains: q, mode: "insensitive" } } } },
        ] } : {},
        cursor ? { OR: [{ lastMessageAt: { lt: cursor.lastMessageAt } }, { lastMessageAt: cursor.lastMessageAt, id: { lt: cursor.id } }] } : {},
      ],
    },
    orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: adminSelect,
  })) as AdminRow[];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page.map(toAdminSummary), nextCursor: rows.length > limit && last ? encodeConversationCursor({ lastMessageAt: last.lastMessageAt, id: last.id }) : null };
}

export type AdminQueueSummary = { awaitingSupport: number; awaitingCustomer: number; resolved: number; closed: number; withUnread: number };

/**
 * Plain counts of what is in each state right now. They are facts about the queue, not a performance measure: no rate, no
 * duration, no response time is computed anywhere.
 */
export async function getAdminQueueSummary(db: Pick<Db, "supportConversation" | "$queryRaw">): Promise<AdminQueueSummary> {
  const [groups, unread] = await Promise.all([
    db.supportConversation.groupBy({ by: ["status"], _count: { _all: true } }),
    db.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM "SupportConversation" WHERE "lastCustomerSeq" > "adminReadSeq"`,
  ]);
  const count = (status: SupportStatus) => groups.find((group) => group.status === status)?._count._all ?? 0;
  return { awaitingSupport: count("OPEN"), awaitingCustomer: count("WAITING_FOR_CUSTOMER"), resolved: count("RESOLVED"), closed: count("CLOSED"), withUnread: unread[0]?.count ?? 0 };
}

/** Badge: conversations with unread customer messages, capped. */
export async function countAdminUnreadConversations(db: Pick<Db, "$queryRaw">): Promise<number> {
  const rows = await db.$queryRaw<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM (SELECT 1 FROM "SupportConversation" WHERE "lastCustomerSeq" > "adminReadSeq" LIMIT ${SUPPORT_UNREAD_COUNT_CAP}) AS unread`;
  return rows[0]?.count ?? 0;
}

export type AdminOrderContext = {
  id: string; orderNumber: string; status: string; currency: string; totalPrice: string; createdAt: string;
  paymentMethod: string; paymentStatus: string | null;
};

export type AdminConversationDetail = AdminConversationSummary & {
  messageSeq: number; ownReadSeq: number; customerReadSeq: number; canReply: boolean;
  order: AdminOrderContext | null;
};

/**
 * Header of one conversation for administrators, with the SAFE order context: number, status, total, payment method and the
 * latest payment status. Never the shipping address, items, provider references, callbacks or HMAC data.
 */
export async function getAdminConversation(db: Pick<Db, "supportConversation">, conversationId: string): Promise<AdminConversationDetail | null> {
  const row = await db.supportConversation.findUnique({
    where: { id: conversationId },
    select: {
      ...adminSelect,
      relatedOrder: {
        select: {
          id: true, orderNumber: true, status: true, currency: true, totalPrice: true, createdAt: true, paymentMethod: true,
          payments: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true } },
        },
      },
    },
  });
  if (!row) return null;
  const order = row.relatedOrder;
  return {
    ...toAdminSummary({ ...row, relatedOrder: order ? { id: order.id, orderNumber: order.orderNumber } : null } as AdminRow),
    messageSeq: row.messageSeq, ownReadSeq: row.adminReadSeq, customerReadSeq: row.customerReadSeq, canReply: adminCanReply(row.status as SupportStatus),
    order: order ? {
      id: order.id, orderNumber: order.orderNumber, status: order.status, currency: order.currency, totalPrice: order.totalPrice.toFixed(2),
      createdAt: order.createdAt.toISOString(), paymentMethod: order.paymentMethod, paymentStatus: order.payments[0]?.status ?? null,
    } : null,
  };
}

/** Same windows as the customer view, plus the author's display name for administrator messages. */
export async function listAdminMessages(db: Pick<Db, "supportMessage">, conversationId: string, window: MessageWindow = {}): Promise<MessagePage<AdminMessage>> {
  const limit = clampLimit(window.limit, SUPPORT_MESSAGE_PAGE_SIZE, SUPPORT_MESSAGE_MAX_PAGE_SIZE);
  const select = { ...messageSelect, sender: { select: { name: true } } } as const;
  const toAdmin = (row: MessageRow & { sender: { name: string | null } }): AdminMessage => ({ ...toMessage(row), authorName: row.senderRole === "ADMIN" ? row.sender.name : null });
  if (window.afterSeq !== undefined) {
    const rows = await db.supportMessage.findMany({ where: { conversationId, seq: { gt: Math.max(0, Math.trunc(window.afterSeq)) } }, orderBy: { seq: "asc" }, take: limit, select });
    return { messages: rows.map(toAdmin), hasEarlier: false };
  }
  const rows = await db.supportMessage.findMany({
    where: { conversationId, ...(window.beforeSeq !== undefined ? { seq: { lt: Math.trunc(window.beforeSeq) } } : {}) },
    orderBy: { seq: "desc" }, take: limit + 1, select,
  });
  return { messages: rows.slice(0, limit).reverse().map(toAdmin), hasEarlier: rows.length > limit };
}
