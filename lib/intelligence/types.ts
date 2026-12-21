/**
 * Track B / AI-1: shared types of the Intelligence Core.
 *
 * No `server-only` marker on purpose (same convention as `lib/rate-limit.ts` and `lib/catalog-utils.ts`): the
 * pure logic in this directory is covered by the plain Node test runner. Everything that touches Prisma takes the
 * client as an argument (`AiDb`), and the only modules that import the application's singletons or read secrets
 * (`runtime.ts`, `config.server.ts`) carry the `server-only` marker.
 */

export const ASSISTANT_KINDS = ["customer", "admin"] as const;
export type AssistantKind = (typeof ASSISTANT_KINDS)[number];

/** Database enum value for an assistant (Prisma `AiAssistant`). */
export const ASSISTANT_DB = { customer: "CUSTOMER", admin: "ADMIN" } as const satisfies Record<AssistantKind, string>;

export function isAssistantKind(value: unknown): value is AssistantKind {
  return typeof value === "string" && (ASSISTANT_KINDS as readonly string[]).includes(value);
}

/** Data classification of a tool's output (docs/nexora-intelligence.md section 7.2). */
export type DataClass = "PUBLIC" | "CUSTOMER_OWNED" | "INTERNAL" | "RESTRICTED_FINANCIAL";

export type ChatLocale = "en" | "ar";

declare const principalBrand: unique symbol;

/**
 * The server-derived identity every Intelligence service requires. It can only be produced by
 * `resolvePrincipal` (session + database) or, in tests, by `mintPrincipal`. Services accept a `Principal`, never a
 * bare user id string, so a client-supplied id cannot be passed in by accident: the type does not allow it.
 * `assistant` is fixed by the route, never by the request body.
 */
export type Principal = Readonly<{
  assistant: AssistantKind;
  userId: string;
  readonly [principalBrand]: true;
}>;

/**
 * Create a Principal. Production code must call this only from `resolvePrincipal` after the session and the
 * database role have been verified; it is exported for that module and for tests.
 */
export function mintPrincipal(assistant: AssistantKind, userId: string): Principal {
  return Object.freeze({ assistant, userId }) as Principal;
}

declare const anonymousPrincipalBrand: unique symbol;

/**
 * Track B / AI-2: the identity of an ANONYMOUS Customer AI visitor. It can only be produced from a server-validated
 * anonymous session row (`anonymous.ts`) or, in tests, `mintAnonymousPrincipal`. `sessionId` is the server-generated row id
 * (never the cookie token and never a client value). It deliberately has no `userId`: no code that needs a user (own-order
 * data, conversations of an account, the per-user quota) can accept it, because the type does not allow it. Only the
 * customer assistant has anonymous visitors.
 */
export type AnonymousPrincipal = Readonly<{
  assistant: "customer";
  sessionId: string;
  readonly [anonymousPrincipalBrand]: true;
}>;

export function mintAnonymousPrincipal(sessionId: string): AnonymousPrincipal {
  return Object.freeze({ assistant: "customer", sessionId }) as AnonymousPrincipal;
}

/** Who is calling: a signed-in principal or an anonymous visitor. Discriminate with `isAnonymousActor`. */
export type Actor = Principal | AnonymousPrincipal;

export function isAnonymousActor(actor: Actor): actor is AnonymousPrincipal {
  return "sessionId" in actor;
}

/** Fixed limits that are code, not configuration (bounded so that no deployment setting can remove them). */
export const AI_LIMITS = {
  /** Characters in one user message. */
  maxUserMessageChars: 2_000,
  /** Characters in one stored assistant message (after sanitization). */
  maxAssistantMessageChars: 8_000,
  /** Raw request body bytes accepted by the chat endpoint. */
  maxRequestBodyBytes: 16_384,
  /** Messages per conversation (2 per turn). */
  maxMessagesPerConversation: 200,
  /** History messages sent to the model per request. */
  historyWindowMessages: 20,
  /** Characters of history sent to the model per request. */
  historyWindowChars: 12_000,
  /** Tool calls executed per model round; extras receive a rejection result. */
  maxToolCallsPerRound: 4,
  /** Characters accepted for one tool call's raw JSON arguments. */
  maxToolArgumentChars: 4_000,
  /** Default maximum characters of one serialized tool result. */
  defaultMaxToolResultChars: 8_000,
  /** Conversations returned by the list endpoint. */
  listConversationsLimit: 20,
  /** Title length stored on a conversation. */
  titleChars: 60,
  /** Messages kept in an anonymous session's single conversation (2 per turn); smaller than an account conversation. */
  maxAnonymousMessages: 40,
} as const;
