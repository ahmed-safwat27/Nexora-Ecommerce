import "server-only";

import { auth } from "@/auth";
import { isPaymobEnabled } from "@/lib/payments";
import { prisma } from "@/lib/prisma";
import { getLocale } from "@/lib/i18n-server";
import { createAdminToolRegistry } from "./admin/tools";
import { getCanonicalAppUrl, getIntelligenceConfig } from "./config.server";
import { createCatalogService } from "./customer/catalog-service";
import { getStorePolicy } from "./customer/policy";
import { createCustomerToolRegistry } from "./customer/tools";
import type { HttpDeps } from "./http";
import { createProvider } from "./provider";
import type { ModelProvider } from "./provider/types";
import { createInMemoryRateLimiter } from "./rate-limiter";
import { createPrismaCatalogSource } from "./services/catalog-db";
import { getOwnOrders } from "./services/orders";
import { resolvePageContext } from "./services/page-context";

/**
 * Server-only composition root: binds the Intelligence Core to the application's singletons (Prisma, Auth.js,
 * locale cookie). The route handlers call `getIntelligenceHttpDeps()`; nothing else imports this module.
 *
 * The provider is created lazily on the first request that gets past the feature flags, so with the feature off no
 * provider is constructed and no credential is read.
 */
let memo: HttpDeps | undefined;
let provider: ModelProvider | undefined;

export function getIntelligenceHttpDeps(): HttpDeps {
  if (memo) return memo;
  const config = getIntelligenceConfig();
  memo = {
    db: prisma,
    config,
    appUrl: getCanonicalAppUrl(),
    getProvider: () => (provider ??= createProvider(config)),
    registries: {
      // AI-2: the customer registry is always built WITH services (the services-less registry exists only for AI-1 tests). Read-only reuse of
      // the public catalog rule, the Commerce money rules, the support-hours constant and the owner-scoped order query.
      customer: createCustomerToolRegistry({
        catalog: createCatalogService(createPrismaCatalogSource(prisma)),
        policy: (topic) => getStorePolicy({ paymobEnabled: isPaymobEnabled() }, topic),
        orders: (userId, args) => getOwnOrders(prisma, userId, args),
      }),
      admin: createAdminToolRegistry(),
    },
    rateLimiter: createInMemoryRateLimiter(),
    findUserRole: async (userId) => (await prisma.user.findUnique({ where: { id: userId }, select: { role: true } }))?.role ?? null,
    now: () => new Date(),
    getSessionUserId: async () => (await auth())?.user?.id ?? null,
    getLocale: async () => (await getLocale()) === "ar" ? "ar" : "en",
    resolvePageContext: (raw) => resolvePageContext(prisma, raw),
  };
  return memo;
}
