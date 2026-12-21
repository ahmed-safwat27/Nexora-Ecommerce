// TASK-003 integration coverage:
//   A. cart display metadata (name, slug, image, sku, variant name, price) is refreshed from the database
//      during authoritative reconciliation, without weakening stock/price/coupon/availability rules,
//      optimistic concurrency, checkout independence or TASK-001 inventory integrity;
//   B. logout isolation: a guest cart cookie kept for a retry after a failed sign-in merge can never become
//      the next person's cart on the same browser.
//
// WHAT IS REAL: the cart/auth Server Actions, the merge module, the checkout summary builder, Prisma and
// PostgreSQL (real transactions, unique constraints, row locks; failures are injected with real database
// triggers, not mocks).
// WHAT IS SIMULATED (be careful when quoting these results): the browser and the framework boundary.
//   - `next/headers` is replaced by a per-request cookie jar that persists across requests per "browser".
//   - `@/auth` is stubbed: `signIn` verifies the password with bcrypt against the DB and issues a session
//     the browser only receives AFTER the request; `auth()` returns the session the request STARTED with
//     (the observed behaviour of the running app); `signOut` can be told to fail.
// Real Auth.js + Next.js behaviour is covered separately by scripts/cart-e2e-check.mjs against `next start`.
// Skipped (not failed) when TEST_DATABASE_URL is unset, like the other integration tests.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
type CartActions = typeof import("../../lib/actions/cart.actions");
type AuthActions = typeof import("../../lib/actions/auth.actions");
type MergeModule = typeof import("../../lib/cart-merge");
type CheckoutModule = typeof import("../../lib/commerce/checkout");

type RequestContext = { jar: Map<string, string>; session: { id: string } | null; ip: string; issued?: { id: string } | null };
const requestContext = new AsyncLocalStorage<RequestContext>();
const behaviour = {
  failSignOut: false,
  /** `auth()` rejects (session store unavailable). */
  authThrows: false,
  /** `auth()` resolves with a session object that carries no user id. */
  sessionWithoutId: false,
  /** Reading the guest cart cookie throws (request/cookie context unreadable). */
  failGuestCookieRead: false,
  /** Number of times Auth.js `signOut` was actually reached. */
  signOutCalls: 0,
};

let browserCounter = 0;
class Browser {
  jar = new Map<string, string>();
  session: { id: string } | null = null;
  ip = `10.30.${Math.floor(browserCounter / 250)}.${(browserCounter++ % 250) + 1}`;
  get guestCookie() { return this.jar.get("sessionCartId"); }
  get notice() { return this.jar.get("cartNotice"); }
}

const GUEST_ID = /^guest_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The shipped placeholder is public/images/placeholder.svg (CART_PLACEHOLDER_IMAGE).
const PLACEHOLDER = "/images/placeholder.svg";

describe("cart lifecycle: catalog freshness and logout isolation (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: import("pg").Pool;
  let cartActions: CartActions;
  let authActions: AuthActions;
  let merge: MergeModule;
  let checkout: CheckoutModule;
  let hashPassword: (pw: string) => Promise<string>;
  let comparePassword: (pw: string, hash: string) => Promise<boolean>;
  let AuthErrorClass: new (message?: string) => Error;

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  const created = { users: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[], coupons: [] as string[] };
  let categoryId = "";

  type V = { id: string; productId: string; sku: string; name: string };
  type Catalog = { A: V; B: V; C: V; productId: string; productName: string; productSlug: string };
  type StoredLine = { productId: string; variantId: string; sku: string; variantName: string; name: string; slug: string; image: string; price: string; quantity: number };

  before(async () => {
    process.env.DATABASE_URL = databaseUrl;
    const req = createRequire(__filename);
    const stub = (id: string, exports: unknown) => {
      const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id);
      req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
    };
    const live = () => {
      const ctx = requestContext.getStore();
      if (!ctx) throw new Error("next/headers used outside a simulated request");
      return ctx;
    };
    stub("server-only", {});
    stub("next/cache", { revalidatePath() {}, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
    stub("next/headers", {
      cookies: async () => {
        const ctx = live();
        return {
          get: (name: string) => {
            if (behaviour.failGuestCookieRead && name === "sessionCartId") throw new Error("simulated cookie read failure");
            return ctx.jar.has(name) ? { name, value: ctx.jar.get(name)! } : undefined;
          },
          getAll: () => [...ctx.jar].map(([name, value]) => ({ name, value })),
          has: (name: string) => ctx.jar.has(name),
          set: (name: string, value: string) => { ctx.jar.set(name, value); },
          delete: (name: string) => { ctx.jar.delete(name); },
        };
      },
      headers: async () => new Headers({ "x-forwarded-for": live().ip, "user-agent": "cart-lifecycle-test" }),
    });

    const [{ Pool }, { PrismaPg }, { PrismaClient }, bcrypt, nextAuth] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"), import("bcryptjs"), import("next-auth"),
    ]);
    hashPassword = (pw) => bcrypt.default.hash(pw, 4);
    comparePassword = (pw, hash) => bcrypt.default.compare(pw, hash);
    AuthErrorClass = nextAuth.AuthError as never;
    const p = new Pool({ connectionString: databaseUrl, max: 8 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });

    stub(path.resolve(__dirname, "../../auth.ts"), {
      auth: async () => {
        if (behaviour.authThrows) throw new Error("simulated auth() failure");
        const ctx = requestContext.getStore();
        if (!ctx?.session) return null;
        return behaviour.sessionWithoutId ? { user: {} } : { user: { id: ctx.session.id } };
      },
      signIn: async (_provider: string, credentials: { email: string; password: string }) => {
        const account = await prisma.user.findUnique({ where: { email: String(credentials.email).toLowerCase().trim() } });
        if (!account?.password || !(await comparePassword(String(credentials.password), account.password))) throw new AuthErrorClass("CredentialsSignin");
        live().issued = { id: account.id };
        return "/";
      },
      signOut: async () => {
        behaviour.signOutCalls += 1;
        if (behaviour.failSignOut) throw new Error("simulated sign-out failure");
        live().issued = null;
      },
    });

    cartActions = await import("../../lib/actions/cart.actions");
    authActions = await import("../../lib/actions/auth.actions");
    merge = await import("../../lib/cart-merge");
    checkout = await import("../../lib/commerce/checkout");
    categoryId = (await prisma.category.create({ data: { name: `Life ${suffix}`, slug: `life-${suffix}`, status: "ACTIVE" } })).id;
    created.categories.push(categoryId);
  });

  after(async () => {
    behaviour.failSignOut = false;
    behaviour.authThrows = false;
    behaviour.sessionWithoutId = false;
    behaviour.failGuestCookieRead = false;
    const likes = created.variants.map((id) => `%${id}%`);
    if (likes.length > 0) await prisma.$executeRawUnsafe(`DELETE FROM "Cart" WHERE items::text LIKE ANY ($1::text[])`, likes);
    await prisma.cart.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.coupon.deleteMany({ where: { id: { in: created.coupons } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: created.variants } } });
    await prisma.product.deleteMany({ where: { id: { in: created.products } } });
    await prisma.category.deleteMany({ where: { id: { in: created.categories } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    await prisma.$disconnect();
    await pool.end();
  });

  // ------------------------------------------------------------------ helpers

  async function req<T>(browser: Browser, fn: () => Promise<T>): Promise<T> {
    const ctx: RequestContext = { jar: browser.jar, session: browser.session, ip: browser.ip };
    try { return await requestContext.run(ctx, fn); } finally { if (ctx.issued !== undefined) browser.session = ctx.issued; }
  }

  async function makeCatalog(stock: { A?: number; B?: number; C?: number } = {}): Promise<Catalog> {
    const n = ++counter;
    const product = await prisma.product.create({ data: { name: `Life Shirt ${suffix}-${n}`, slug: `life-shirt-${suffix}-${n}`, description: "d", shortDescription: "d", brand: "Nexora", price: "100.00", status: "ACTIVE", categoryId } });
    created.products.push(product.id);
    const make = async (key: "A" | "B" | "C", price: string, qty: number, isDefault: boolean): Promise<V> => {
      const v = await prisma.productVariant.create({ data: { productId: product.id, sku: `LIFE-${suffix}-${n}-${key}`, name: key, price, stock: qty, status: "ACTIVE", isDefault } });
      created.variants.push(v.id);
      return { id: v.id, productId: product.id, sku: v.sku, name: key };
    };
    return { A: await make("A", "100.00", stock.A ?? 10, true), B: await make("B", "120.00", stock.B ?? 10, false), C: await make("C", "80.00", stock.C ?? 10, false), productId: product.id, productName: product.name, productSlug: product.slug };
  }

  const setImages = async (productId: string, images: Array<[number, string]>) => {
    await prisma.productImage.deleteMany({ where: { productId } });
    for (const [position, url] of images) await prisma.productImage.create({ data: { productId, url, position, altText: "alt" } });
  };

  async function makeUser(label = "u") {
    const n = ++counter;
    const password = `Pw-${randomUUID()}`;
    const email = `life-${label}-${suffix}-${n}@example.com`;
    const user = await prisma.user.create({ data: { email, name: `Life ${label}`, password: await hashPassword(password), role: "USER" } });
    created.users.push(user.id);
    return { id: user.id, email, password };
  }

  const signedIn = (userId: string) => { const b = new Browser(); b.session = { id: userId }; return b; };
  const add = (b: Browser, v: V, quantity: number) => req(b, () => cartActions.addItemToCart({ productId: v.productId, variantId: v.id, quantity }));
  const read = (b: Browser) => req(b, () => cartActions.getCart());
  const accountCart = (userId: string) => prisma.cart.findUnique({ where: { userId } });
  const guestCart = (sessionCartId: string) => prisma.cart.findFirst({ where: { sessionCartId } });
  const stored = (cart: { items: unknown } | null) => ((cart?.items ?? []) as StoredLine[]);
  const lines = (cart: { items: unknown } | null) => Object.fromEntries(stored(cart).map((i) => [i.sku.split("-").pop()!, i.quantity]));
  const isRedirect = (e: unknown) => String((e as { digest?: string })?.digest ?? "").startsWith("NEXT_REDIRECT");
  const stockOf = async (id: string) => (await prisma.productVariant.findUniqueOrThrow({ where: { id } })).stock;

  async function signIn(b: Browser, email: string, password: string) {
    const form = new FormData();
    form.set("email", email); form.set("password", password); form.set("callbackUrl", "/");
    try { await req(b, () => authActions.signInAction(null, form)); return { redirected: false }; }
    catch (error) { if (isRedirect(error)) return { redirected: true }; throw error; }
  }

  async function logout(b: Browser) {
    try { await req(b, () => authActions.signOutAction()); return { redirected: false }; }
    catch (error) { if (isRedirect(error)) return { redirected: true }; throw error; }
  }

  async function withBehaviour<T>(flags: Partial<typeof behaviour>, run: () => Promise<T>): Promise<T> {
    const saved = { ...behaviour };
    Object.assign(behaviour, flags);
    try { return await run(); } finally { Object.assign(behaviour, { ...saved, signOutCalls: behaviour.signOutCalls }); }
  }

  /** Logout that is expected to FAIL CLOSED: returns the thrown error and the events reported. */
  async function logoutExpectingFailure(b: Browser) {
    const { result, events, logText } = await captureEvents(async () => {
      try { await req(b, () => authActions.signOutAction()); return { error: null as Error | null, redirected: false }; }
      catch (error) { return isRedirect(error) ? { error: null, redirected: true } : { error: error as Error, redirected: false }; }
    });
    return { ...result, events, logText };
  }

  async function captureEvents<T>(fn: () => Promise<T>): Promise<{ result: T; events: string[]; logText: string }> {
    const original = console.error;
    const events: string[] = [];
    const text: string[] = [];
    const render = (value: unknown): string => {
      if (value instanceof Error) return `${value.name}: ${value.message}`;
      try { return typeof value === "string" ? value : JSON.stringify(value, (_k, v) => (v instanceof Error ? `${v.name}: ${v.message}` : v)); } catch { return String(value); }
    };
    console.error = (...args: unknown[]) => { events.push(String(args[0])); text.push(args.map(render).join(" ")); };
    try { return { result: await fn(), events, logText: text.join("\n") }; } finally { console.error = original; }
  }

  async function withTrigger(table: string, event: "DELETE" | "UPDATE", cartId: string, run: () => Promise<void>) {
    const name = `test_fail_life_${randomUUID().slice(0, 8)}`;
    const row = event === "DELETE" ? "OLD" : "NEW";
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN IF ${row}.id = '${cartId}'::uuid THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN ${row}; END $fn$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE ${event} ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try { await run(); } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER ${name} ON "${table}"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
    }
  }

  /** Opens a deterministic window after a request has read the cart but before it writes (see TASK-002 tests). */
  async function duringReconcile<T>(start: () => Promise<T>, during: () => Promise<void>): Promise<T> {
    const client = await pool.connect();
    let running: Promise<T> | undefined;
    try {
      await client.query("BEGIN");
      await client.query('LOCK TABLE "ProductVariant" IN ACCESS EXCLUSIVE MODE');
      running = start();
      let blocked = false;
      for (let i = 0; i < 200 && !blocked; i += 1) {
        const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database() AND query ILIKE '%"ProductVariant"%'`);
        blocked = rows[0].n > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(blocked, "the read reached its re-pricing step and is waiting on the lock");
      await during();
    } finally {
      await client.query("COMMIT");
      client.release();
    }
    return running!;
  }

  /** Builds: account `a` with a cart {A:2,B:1}; a browser carrying a pending guest cart {A:3,C:2} whose sign-in merge FAILED. */
  async function pendingGuestScenario() {
    const cat = await makeCatalog();
    const a = await makeUser("a");
    await add(signedIn(a.id), cat.A, 2);
    await add(signedIn(a.id), cat.B, 1);
    const aBefore = (await accountCart(a.id))!;
    const browser = new Browser();
    await add(browser, cat.A, 3);
    await add(browser, cat.C, 2);
    const oldCookie = browser.guestCookie!;
    const guestRow = (await guestCart(oldCookie))!;
    await withTrigger("Cart", "DELETE", guestRow.id, async () => {
      const result = await signIn(browser, a.email, a.password);
      assert.equal(result.redirected, true, "sign-in itself succeeds");
    });
    assert.ok(browser.session, "A is signed in");
    assert.equal(browser.guestCookie, oldCookie, "the guest cookie is kept so the merge can be retried (TASK-002 behaviour)");
    assert.deepEqual(lines(await accountCart(a.id)), { A: 2, B: 1 }, "failed merge left the account cart untouched");
    return { cat, a, aBefore, browser, oldCookie, guestRow };
  }

  // ===================================================================== A. metadata freshness
  describe("A. stale cart display metadata is refreshed from the database", () => {
    it("refreshes name, slug, image, SKU, variant name and price, persists them once, and then stops writing", async () => {
      const cat = await makeCatalog({ A: 10 });
      await setImages(cat.productId, [[0, "/img/old.jpg"]]);
      const guest = new Browser();
      assert.equal((await add(guest, cat.A, 2)).success, true);
      const cookie = guest.guestCookie!;
      const first = stored(await guestCart(cookie))[0];
      assert.deepEqual([first.name, first.slug, first.image, first.sku, first.variantName, first.price], [cat.productName, cat.productSlug, "/img/old.jpg", cat.A.sku, "A", "100"]);
      assert.equal((await guestCart(cookie))?.version, 1);

      const newSlug = `renamed-${suffix}-${counter}`;
      const newName = `Renamed Shirt ${suffix}`;
      const newSku = `${cat.A.sku}-V2`;
      await prisma.product.update({ where: { id: cat.productId }, data: { name: newName, slug: newSlug } });
      await setImages(cat.productId, [[0, "/img/new.jpg"]]);
      await prisma.productVariant.update({ where: { id: cat.A.id }, data: { name: "Alpha", sku: newSku, price: "110.00" } });

      const view = await read(guest);
      const line = view.cart!.items[0];
      assert.deepEqual([line.name, line.slug, line.image, line.sku, line.variantName, line.price, line.quantity], [newName, newSlug, "/img/new.jpg", newSku, "Alpha", "110", 2], "the reconciled cart is fresh");
      assert.equal(view.cart!.itemsPrice, "220.00", "totals follow the new price");
      assert.match((view.errors ?? []).join(" "), new RegExp(`${newName} · Alpha changed from 100 to 110`), "the price message uses the refreshed name");

      const row = (await guestCart(cookie))!;
      const persisted = stored(row)[0];
      assert.deepEqual([persisted.name, persisted.slug, persisted.image, persisted.sku, persisted.variantName, persisted.price], [newName, newSlug, "/img/new.jpg", newSku, "Alpha", "110"], "and the stored line was rewritten from the database");
      assert.equal(row.version, 2, "exactly one new revision");

      const again = await read(guest);
      assert.equal(again.errors?.length ?? 0, 0);
      assert.equal((await guestCart(cookie))?.version, 2, "an unchanged cart is not rewritten on later reads");

      // TASK-001: reconciliation never moves stock or writes the ledger.
      assert.equal(await stockOf(cat.A.id), 10);
      assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: cat.A.id } }), 0);
    });

    it("uses the existing image semantics: lowest position first, and the existing placeholder when there is none", async () => {
      const cat = await makeCatalog();
      await setImages(cat.productId, [[0, "/img/p0.jpg"], [1, "/img/p1.jpg"]]);
      const guest = new Browser();
      await add(guest, cat.A, 1);
      const imageNow = async () => (await read(guest)).cart!.items[0].image;
      assert.equal(await imageNow(), "/img/p0.jpg");

      await setImages(cat.productId, [[0, "/img/p0-b.jpg"], [1, "/img/p1.jpg"]]);
      assert.equal(await imageNow(), "/img/p0-b.jpg", "a changed primary image is picked up");

      await setImages(cat.productId, [[3, "/img/p3.jpg"], [5, "/img/p5.jpg"]]);
      assert.equal(await imageNow(), "/img/p3.jpg", "the lowest position wins even without position 0");

      await setImages(cat.productId, []);
      assert.equal(await imageNow(), PLACEHOLDER, "no current image -> the existing placeholder");
      assert.equal(stored(await guestCart(guest.guestCookie!))[0].image, PLACEHOLDER, "and that is what is stored");

      // The placeholder is the very value a fresh add of an image-less product has always produced.
      const bare = await makeCatalog();
      const other = new Browser();
      await add(other, bare.A, 1);
      assert.equal(stored(await guestCart(other.guestCookie!))[0].image, PLACEHOLDER);

      await setImages(cat.productId, [[0, "/img/back.jpg"]]);
      assert.equal(await imageNow(), "/img/back.jpg", "an image added later replaces the placeholder");
    });

    it("padded database text does not make every read look 'changed' (no write churn)", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.A, 1);
      await prisma.product.update({ where: { id: cat.productId }, data: { name: `  Padded ${suffix}  ` } });
      assert.equal((await read(guest)).cart!.items[0].name, `Padded ${suffix}`);
      const version = (await guestCart(guest.guestCookie!))!.version;
      for (let i = 0; i < 3; i += 1) await read(guest);
      assert.equal((await guestCart(guest.guestCookie!))!.version, version, "no further writes");
    });

    it("works for account carts and refreshes both sides of a login merge and an ownership transfer", async () => {
      const cat = await makeCatalog();
      await setImages(cat.productId, [[0, "/img/before.jpg"]]);
      const acct = await makeUser("acct");
      await add(signedIn(acct.id), cat.A, 2);
      const guest = new Browser();
      await add(guest, cat.A, 1);
      await add(guest, cat.B, 1);

      const newName = `Merged Fresh ${suffix}`;
      await prisma.product.update({ where: { id: cat.productId }, data: { name: newName } });
      await setImages(cat.productId, [[0, "/img/after.jpg"]]);
      await signIn(guest, acct.email, acct.password);

      const merged = stored(await accountCart(acct.id));
      assert.equal(merged.length, 2);
      for (const line of merged) assert.deepEqual([line.name, line.image], [newName, "/img/after.jpg"], "merge output carries no stale display data");
      assert.deepEqual(lines({ items: merged }), { A: 3, B: 1 });

      // Ownership transfer branch (account has no cart yet).
      const cat2 = await makeCatalog();
      await setImages(cat2.productId, [[0, "/img/t-before.jpg"]]);
      const fresh = await makeUser("fresh");
      const g2 = new Browser();
      await add(g2, cat2.A, 1);
      await prisma.product.update({ where: { id: cat2.productId }, data: { name: `Transferred ${suffix}` } });
      await setImages(cat2.productId, [[0, "/img/t-after.jpg"]]);
      await signIn(g2, fresh.email, fresh.password);
      const moved = stored(await accountCart(fresh.id))[0];
      assert.deepEqual([moved.name, moved.image], [`Transferred ${suffix}`, "/img/t-after.jpg"]);
    });

    it("still enforces availability, stock, price and coupon rules while refreshing", async () => {
      const cat = await makeCatalog({ A: 5, B: 5, C: 5 });
      const guest = new Browser();
      await add(guest, cat.A, 3);
      await add(guest, cat.B, 1);
      await add(guest, cat.C, 1);
      const newName = `Rules ${suffix}`;
      await prisma.product.update({ where: { id: cat.productId }, data: { name: newName } });
      await prisma.productVariant.update({ where: { id: cat.A.id }, data: { stock: 1 } }); // stock reduction
      await prisma.productVariant.update({ where: { id: cat.B.id }, data: { status: "ARCHIVED" } }); // unavailable
      await prisma.productVariant.delete({ where: { id: cat.C.id } }); // deleted

      const view = await read(guest);
      assert.deepEqual(lines({ items: view.cart!.items }), { A: 1 }, "A clamped to stock; archived B and deleted C are removed");
      assert.equal(view.cart!.items[0].name, newName);
      const messages = (view.errors ?? []).join(" | ");
      assert.match(messages, new RegExp(`${newName} quantity reduced to 1`));
      assert.match(messages, /\(B\) is unavailable/);
      assert.match(messages, /\(C\) is unavailable/);
      assert.deepEqual(lines(await guestCart(guest.guestCookie!)), { A: 1 });

      // Out of stock and an archived product also remove the line.
      await prisma.productVariant.update({ where: { id: cat.A.id }, data: { stock: 0 } });
      assert.deepEqual((await read(guest)).cart!.items, []);
      assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: { in: [cat.A.id, cat.B.id] } } }), 0);
    });

    it("keeps a valid coupon through a metadata refresh and drops it (explained) once the database invalidates it", async () => {
      const cat = await makeCatalog();
      const code = `LIFE${suffix}${++counter}`.toUpperCase();
      const coupon = await prisma.coupon.create({ data: { code, type: "PERCENTAGE", value: "10.00", minimumSubtotal: "0.00", isActive: true } });
      created.coupons.push(coupon.id);
      const guest = new Browser();
      await add(guest, cat.A, 2);
      assert.equal((await req(guest, () => cartActions.applyCouponToCart(code))).success, true);
      assert.equal((await guestCart(guest.guestCookie!))?.discountPrice.toFixed(2), "20.00");

      await prisma.product.update({ where: { id: cat.productId }, data: { name: `Coupon Fresh ${suffix}` } });
      const kept = await read(guest);
      assert.equal(kept.cart!.couponCode, code);
      assert.equal(kept.cart!.discountPrice, "20.00");
      assert.equal(kept.cart!.items[0].name, `Coupon Fresh ${suffix}`);

      await prisma.coupon.update({ where: { id: coupon.id }, data: { isActive: false } });
      const dropped = await read(guest);
      assert.equal(dropped.cart!.couponCode, null);
      assert.equal(dropped.cart!.discountPrice, "0.00");
      assert.match((dropped.errors ?? []).join(" "), /inactive/);
    });

    it("never accepts client-supplied display data, and checkout still re-reads the database independently of the stored line", async () => {
      const cat = await makeCatalog();
      await setImages(cat.productId, [[0, "/img/real.jpg"]]);
      const acct = await makeUser("co");
      const browser = signedIn(acct.id);
      await req(browser, () => cartActions.addItemToCart({ productId: cat.productId, variantId: cat.A.id, quantity: 1, name: "HACK", slug: "hack", image: "/hack.jpg", sku: "HACK", variantName: "HACK", price: "0.01", itemsPrice: "0.01" } as never));
      const line = stored(await accountCart(acct.id))[0];
      assert.deepEqual([line.name, line.slug, line.image, line.sku, line.variantName, line.price], [cat.productName, cat.productSlug, "/img/real.jpg", cat.A.sku, "A", "100"]);

      // Tamper with the stored snapshot behind the application's back: checkout must not believe it.
      const tampered = { ...line, name: "STALE NAME", slug: "stale-slug", sku: "STALE-SKU", variantName: "Stale", price: "1.00", image: "/stale.jpg" };
      await prisma.cart.update({ where: { userId: acct.id }, data: { items: [tampered] } });
      const summary = await checkout.buildTrustedCheckoutSummary(acct.id);
      assert.deepEqual([summary.items[0].name, summary.items[0].slug, summary.items[0].sku, summary.items[0].variantName, summary.items[0].price, summary.items[0].image], [cat.productName, cat.productSlug, cat.A.sku, "A", "100", "/img/real.jpg"]);
      assert.equal(summary.subtotal, "100.00");
      assert.match(summary.changes.join(" "), /changed from 1.00 to 100/);
      await assert.rejects(() => checkout.buildTrustedCheckoutSummary(acct.id, { rejectChanges: true }), /price changed/i);
    });

    it("regression: a stale reconciliation can never overwrite a newer cart revision (Cart.version guard)", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.A, 1);
      const cookie = guest.guestCookie!;
      const before = (await guestCart(cookie))!;
      await prisma.product.update({ where: { id: cat.productId }, data: { name: `Race ${suffix}` } }); // the read will want to persist

      const view = await duringReconcile(() => read(guest), async () => {
        // Another request commits a newer revision after the read took its snapshot.
        const line = stored(before)[0];
        const second = { ...line, variantId: cat.B.id, sku: cat.B.sku, variantName: "B", price: "120", quantity: 1 };
        await prisma.cart.update({ where: { id: before.id }, data: { items: [line, second], itemsPrice: "220.00", totalPrice: "295.00", version: { increment: 1 } } });
      });

      const row = (await guestCart(cookie))!;
      assert.equal(row.version, before.version + 1, "the stale snapshot was NOT written (no extra revision)");
      assert.deepEqual(lines(row), { A: 1, B: 1 }, "the newer revision survived");
      assert.deepEqual(lines({ items: view.cart!.items }), { A: 1, B: 1 }, "the response shows the newer revision, freshly reconciled");
      assert.ok(view.cart!.items.every((item) => item.name === `Race ${suffix}`));
      // The next read reconciles the stored (older) line normally.
      await read(guest);
      assert.ok(stored(await guestCart(cookie)).every((item) => item.name === `Race ${suffix}`));
    });
  });

  // ===================================================================== B. logout isolation
  describe("B. logout retires the guest identity", () => {
    it("Case 1: normal logout keeps the account cart intact and gives the anonymous browser a fresh guest identity", async () => {
      const cat = await makeCatalog();
      const a = await makeUser("a");
      const browser = new Browser();
      await signIn(browser, a.email, a.password);
      await add(browser, cat.A, 2);
      await add(browser, cat.B, 1);
      const aBefore = (await accountCart(a.id))!;
      assert.equal(browser.guestCookie, undefined, "a signed-in browser is never issued a guest cookie");

      assert.equal((await logout(browser)).redirected, true);
      assert.equal(browser.session, null, "signed out");
      assert.match(browser.guestCookie ?? "", GUEST_ID, "a fresh, well-formed anonymous identity was issued");
      assert.equal(await guestCart(browser.guestCookie!), null, "and it addresses no cart yet");

      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual([aAfter.id, aAfter.version, lines(aAfter)], [aBefore.id, aBefore.version, { A: 2, B: 1 }], "A's account cart is untouched");
      assert.deepEqual((await read(browser)).cart?.items, [], "the anonymous browser sees an empty cart");
      assert.equal((await prisma.cart.count({ where: { userId: null, sessionCartId: browser.guestCookie! } })), 0, "reading did not create a row");

      // A's cart follows A to another device.
      const device = new Browser();
      await signIn(device, a.email, a.password);
      assert.deepEqual(lines({ items: (await read(device)).cart?.items }), { A: 2, B: 1 });
      assert.equal(await stockOf(cat.A.id), 10);
      assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: { in: [cat.A.id, cat.B.id] } } }), 0);
    });

    it("Case 2: a pending guest cart (merge failed, still failing at logout) never reaches the next user of the browser", async () => {
      const { cat, a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      const b = await makeUser("b");

      await withTrigger("Cart", "DELETE", guestRow.id, async () => {
        const { events } = await captureEvents(() => logout(browser));
        assert.ok(events.includes("auth.sign_out_cart_merge_failed"), `the failure is reported: ${events.join(",")}`);
      });
      assert.equal(browser.session, null, "logout succeeded");

      const newCookie = browser.guestCookie;
      assert.match(newCookie ?? "", GUEST_ID);
      assert.notEqual(newCookie, oldCookie, "the old guest identifier is retired");

      // B uses the same browser: sees nothing of A's pending cart, gets only a brand-new guest cart.
      assert.deepEqual((await read(browser)).cart?.items, [], "B starts with an empty cart");
      await add(browser, cat.C, 1);
      const bGuest = (await guestCart(browser.guestCookie!))!;
      assert.notEqual(bGuest.id, guestRow.id, "a new guest cart, not A's abandoned one");
      assert.deepEqual(lines(bGuest), { C: 1 });
      await signIn(browser, b.email, b.password);
      assert.deepEqual(lines(await accountCart(b.id)), { C: 1 }, "B receives only B's own guest items");
      assert.deepEqual(lines({ items: (await read(browser)).cart?.items }), { C: 1 });

      // A's account cart is intact and A's abandoned guest cart was not attached to anyone.
      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual([aAfter.version, lines(aAfter)], [aBefore.version, { A: 2, B: 1 }]);
      const abandoned = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      assert.equal(abandoned.userId, null);
      assert.deepEqual(lines(abandoned), { A: 3, C: 2 });
      assert.equal(await guestCart(oldCookie), null, "and the old guest id no longer addresses it");
    });

    it("Case 3: a final merge that succeeds at logout moves the guest items into the account once, then retires the guest identity", async () => {
      const { cat, a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      // The notice produced by the merge belongs to the person who is leaving.
      browser.jar.set("cartNotice", JSON.stringify(["leftover notice for A"]));

      assert.equal((await logout(browser)).redirected, true);
      assert.equal(browser.session, null);

      const merged = (await accountCart(a.id))!;
      assert.deepEqual(lines(merged), { A: 5, B: 1, C: 2 }, "guest A3,C2 + account A2,B1");
      assert.equal(stored(merged).length, 3, "no duplicate lines");
      assert.equal(merged.id, aBefore.id);
      assert.equal(merged.version, aBefore.version + 1, "exactly one revision for the merge");
      assert.equal(await prisma.cart.count({ where: { id: guestRow.id } }), 0, "guest cart consumed");
      assert.equal(await guestCart(oldCookie), null);

      assert.match(browser.guestCookie ?? "", GUEST_ID);
      assert.notEqual(browser.guestCookie, oldCookie, "a new anonymous identity replaced the old one");
      assert.equal(browser.notice, undefined, "the leaving user's notices are dropped, not shown to the next person");
      assert.deepEqual((await read(browser)).cart?.items, [], "the browser is anonymous and empty");

      // Next user on the same browser inherits nothing.
      const b = await makeUser("b");
      await signIn(browser, b.email, b.password);
      assert.equal(await accountCart(b.id), null);
      assert.equal(await stockOf(cat.A.id), 10);
      assert.equal(await stockOf(cat.C.id), 10);
      assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: { in: [cat.A.id, cat.B.id, cat.C.id] } } }), 0, "TASK-001: the cart never writes the ledger");
    });

    it("Case 3b: a final merge also works when the account has no cart yet (ownership transfer) and never duplicates on repeat", async () => {
      const cat = await makeCatalog();
      const a = await makeUser("a");
      const browser = signedIn(a.id); // signed in, no account cart
      const guestRowOwner = new Browser();
      await add(guestRowOwner, cat.A, 2);
      browser.jar.set("sessionCartId", guestRowOwner.guestCookie!); // pending guest cookie in a signed-in browser
      const oldCookie = guestRowOwner.guestCookie!;
      const guestRow = (await guestCart(oldCookie))!;

      await logout(browser);
      const row = (await accountCart(a.id))!;
      assert.equal(row.id, guestRow.id, "the guest row became A's account cart");
      assert.deepEqual(lines(row), { A: 2 });
      assert.notEqual(browser.guestCookie, oldCookie);
      assert.equal(await prisma.cart.count({ where: { userId: a.id } }), 1);
    });

    it("Case 4: when the final merge fails the logout still succeeds, the old identifier is unusable and the old guest cart stays unattached", async () => {
      const { cat, a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      const guestBefore = (await guestCart(oldCookie))!;

      let outcome: { redirected: boolean } | undefined;
      let events: string[] = [];
      await withTrigger("Cart", "DELETE", guestRow.id, async () => {
        const captured = await captureEvents(() => logout(browser));
        outcome = captured.result; events = captured.events;
      });
      assert.equal(outcome?.redirected, true, "logout completed (redirected home)");
      assert.equal(browser.session, null, "the user is signed out");
      assert.ok(events.includes("commerce.cart_merge_failed") && events.includes("auth.sign_out_cart_merge_failed"), `reported through the project's observability: ${events.join(",")}`);

      assert.notEqual(browser.guestCookie, oldCookie, "the old guest cookie is no longer in the browser");
      assert.match(browser.guestCookie ?? "", GUEST_ID);

      // The old guest cart remains as an abandoned, UNATTACHED row (contents/version unchanged), but the
      // old identifier no longer addresses it: it is keyed by a retired, unreachable id.
      assert.equal(await guestCart(oldCookie), null, "the old guest id addresses no cart");
      const abandoned = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      assert.equal(abandoned.userId, null);
      assert.equal(abandoned.version, guestBefore.version);
      assert.deepEqual(lines(abandoned), { A: 3, C: 2 });
      assert.match(abandoned.sessionCartId, /^retired_/);
      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual([aAfter.version, lines(aAfter)], [aBefore.version, { A: 2, B: 1 }], "account cart intact");

      // The next user of this browser (trigger gone, so a merge could now succeed) still cannot reach it.
      assert.deepEqual((await read(browser)).cart?.items, []);
      const b = await makeUser("b");
      await signIn(browser, b.email, b.password);
      assert.equal(await accountCart(b.id), null, "B inherits neither A's account cart nor A's pending guest cart");
      assert.equal((await prisma.cart.findUnique({ where: { id: guestRow.id } }))?.userId, null, "still not attached to anyone");
      assert.equal(await stockOf(cat.A.id), 10);
    });

    it("Case 4b (blocking-fix regression): after a failed final merge at logout the OLD guest identifier is unusable, not just removed from the browser", async () => {
      // 1. a guest cart with OLD_ID whose sign-in merge failed; 4. save OLD_ID before logout
      const { cat, a, aBefore, browser, oldCookie: OLD_ID, guestRow } = await pendingGuestScenario();
      const abandonedBefore = (await guestCart(OLD_ID))!;
      assert.equal(abandonedBefore.id, guestRow.id);
      const b = await makeUser("b");

      // 2./3. force the final merge to fail; logout still succeeds
      let outcome: { redirected: boolean } | undefined;
      await withTrigger("Cart", "DELETE", guestRow.id, async () => {
        outcome = (await captureEvents(() => logout(browser))).result;
      });
      assert.equal(outcome?.redirected, true, "logout succeeded");
      assert.equal(browser.session, null);

      // 5./6. the old identifier no longer addresses ANY cart, at the database level and through the real actions
      assert.equal(await guestCart(OLD_ID), null, "no cart row is keyed by OLD_ID any more");
      assert.equal(await prisma.cart.count({ where: { sessionCartId: OLD_ID } }), 0);
      const replay = new Browser();
      replay.jar.set("sessionCartId", OLD_ID); // someone who copied the old cookie
      assert.deepEqual((await read(replay)).cart?.items, [], "OLD_ID cannot read the abandoned cart");
      const attempted = await req(replay, () => cartActions.updateCartItem(cat.A.id, 7));
      assert.equal(attempted.success, false, "OLD_ID cannot modify it");
      assert.equal((await req(replay, () => cartActions.clearCart())).success, true, "clearing through OLD_ID only touches an empty/new cart");
      assert.equal(await prisma.cart.count({ where: { id: guestRow.id } }), 1, "the abandoned row was not deleted by the replay");
      // a sign-in carrying OLD_ID merges nothing
      const viaMerge = await merge.mergeGuestCartIntoAccount(b.id, OLD_ID);
      assert.equal(viaMerge.status, "none");
      assert.equal(await accountCart(b.id), null);

      // the abandoned row: unattached, contents/version unchanged, keyed by a retired id that is NOT a guest id
      const abandoned = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      assert.equal(abandoned.userId, null, "still unattached to any user");
      assert.deepEqual(lines(abandoned), { A: 3, C: 2 }, "contents preserved");
      assert.equal(abandoned.version, abandonedBefore.version, "no version churn");
      assert.match(abandoned.sessionCartId, /^retired_[0-9a-f-]{36}$/);
      assert.equal(GUEST_ID.test(abandoned.sessionCartId), false, "the retired key can never be presented as a guest cookie");
      assert.notEqual(abandoned.sessionCartId, OLD_ID);

      // 7. the browser got a different, fresh guest identifier that is NOT the retired one
      const fresh = browser.guestCookie;
      assert.match(fresh ?? "", GUEST_ID);
      assert.notEqual(fresh, OLD_ID);
      assert.notEqual(fresh, abandoned.sessionCartId);

      // 8. the fresh anonymous cart does not contain the abandoned items (and is not the abandoned row)
      assert.deepEqual((await read(browser)).cart?.items, []);
      assert.equal(await guestCart(fresh!), null, "the fresh identity addresses no existing cart");
      await add(browser, cat.B, 1);
      const freshRow = (await guestCart(fresh!))!;
      assert.notEqual(freshRow.id, guestRow.id);
      assert.deepEqual(lines(freshRow), { B: 1 }, "only what was added after logout");

      // 9. the signed-in user's account cart is intact
      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual([aAfter.id, aAfter.version, lines(aAfter)], [aBefore.id, aBefore.version, { A: 2, B: 1 }]);

      // 10. a different user on the same browser (and with OLD_ID) inherits nothing from the abandoned cart
      await signIn(browser, b.email, b.password);
      assert.deepEqual(lines(await accountCart(b.id)), { B: 1 }, "B gets only the item added after logout");
      const other = new Browser();
      other.jar.set("sessionCartId", OLD_ID);
      const c = await makeUser("c");
      await signIn(other, c.email, c.password);
      assert.equal(await accountCart(c.id), null, "signing in with OLD_ID attaches nothing");
      assert.deepEqual(lines(await prisma.cart.findUnique({ where: { id: guestRow.id } })), { A: 3, C: 2 }, "abandoned cart never attached or altered");
      assert.equal((await prisma.cart.findUnique({ where: { id: guestRow.id } }))?.userId, null);
      assert.equal(await stockOf(cat.A.id), 10);
      assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: { in: [cat.A.id, cat.B.id, cat.C.id] } } }), 0);
    });

    it("Case 5: forged or wrong guest cookies cannot expose or move an account-owned cart, at logout or otherwise", async () => {
      const cat = await makeCatalog();
      const victim = await makeUser("victim");
      await add(signedIn(victim.id), cat.A, 2);
      const victimRow = (await accountCart(victim.id))!;
      const snapshot = () => accountCart(victim.id).then((r) => [r!.version, lines(r)]);
      const expected = [victimRow.version, { A: 2 }];

      // A guest-SHAPED id that happens to sit on an account-owned row (legacy/corrupt data).
      const trapId = `guest_${randomUUID()}`;
      const owner = await makeUser("trap-owner");
      await prisma.cart.create({ data: { userId: owner.id, sessionCartId: trapId, items: [{ productId: cat.productId, variantId: cat.B.id, sku: cat.B.sku, variantName: "B", name: cat.productName, slug: "x-x", image: "/i.jpg", price: "120", quantity: 4 }], itemsPrice: "480.00", totalPrice: "480.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP" } });

      for (const forged of [victimRow.sessionCartId, trapId, "guest_not-a-uuid", "x".repeat(3000), `guest_${randomUUID()}`]) {
        // anonymous browser
        const anon = new Browser();
        anon.jar.set("sessionCartId", forged);
        assert.deepEqual((await read(anon)).cart?.items, [], "an anonymous browser sees nothing");
        // a DIFFERENT signed-in user logging out with that cookie
        const other = await makeUser("other");
        const browser = signedIn(other.id);
        browser.jar.set("sessionCartId", forged);
        const { events } = await captureEvents(() => logout(browser));
        assert.deepEqual(events.filter((e) => /merge_failed/.test(e)), [], "a forged identifier is simply 'nothing to merge', not a merge attempt that fails");
        assert.equal(browser.session, null);
        assert.match(browser.guestCookie ?? "", GUEST_ID);
        assert.notEqual(browser.guestCookie, forged);
        assert.equal(await accountCart(other.id), null, "nothing was attached to the logging-out user");
      }
      assert.deepEqual(await snapshot(), expected, "the victim's cart is untouched");
      assert.deepEqual(lines(await accountCart(owner.id)), { B: 4 });
      assert.equal((await accountCart(owner.id))?.version, 0);
      // The logout re-key only ever touches guest rows (userId IS NULL): account-owned rows keep their keys,
      // even the one whose key merely LOOKS like a guest id and was presented by a forged cookie.
      assert.equal((await accountCart(owner.id))?.sessionCartId, trapId, "account-owned row keyed like a guest id was not re-keyed");
      assert.equal((await accountCart(victim.id))?.sessionCartId, victimRow.sessionCartId, "victim's account row key unchanged");
    });

    it("a failed sign-out leaves the user signed in; the browser identity is not rotated, and the guest cart was already safely retired", async () => {
      // Variant 1: the merge also fails. The abandoned row is retired BEFORE sign-out is attempted, so even
      // though sign-out then fails, the old id already addresses nothing (see section C6 for the retry).
      const first = await pendingGuestScenario();
      await withTrigger("Cart", "DELETE", first.guestRow.id, async () => {
        const result = await withBehaviour({ failSignOut: true }, () => logoutExpectingFailure(first.browser));
        assert.match(result.error?.message ?? "", /Unable to sign out/);
      });
      assert.ok(first.browser.session, "still signed in");
      assert.equal(first.browser.guestCookie, first.oldCookie, "the browser identity is only rotated after a SUCCESSFUL sign-out");
      assert.deepEqual(lines(await accountCart(first.a.id)), { A: 2, B: 1 });
      assert.equal(await guestCart(first.oldCookie), null, "the old id already addresses nothing");
      assert.deepEqual(lines(await prisma.cart.findUnique({ where: { id: first.guestRow.id } })), { A: 3, C: 2 }, "abandoned cart preserved, unattached");

      // Variant 2: the merge succeeds before the sign-out fails. The guest cart is already safely in the
      // account (that is just the normal retry), and no fresh anonymous identity is issued to a signed-in user.
      const second = await pendingGuestScenario();
      await withBehaviour({ failSignOut: true }, async () => {
        const result = await logoutExpectingFailure(second.browser);
        assert.match(result.error?.message ?? "", /Unable to sign out/);
      });
      assert.ok(second.browser.session, "still signed in");
      assert.equal(second.browser.guestCookie, undefined, "no new guest identity for a still-signed-in user");
      assert.deepEqual(lines(await accountCart(second.a.id)), { A: 5, B: 1, C: 2 }, "merged exactly once");
    });

    it("an anonymous sign-out request does not orphan the visitor's own guest cart", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.A, 1);
      const cookie = guest.guestCookie!;
      await logout(guest);
      assert.equal(guest.guestCookie, cookie, "no signed-in user -> nothing to retire");
      assert.deepEqual(lines(await guestCart(cookie)), { A: 1 });
    });

    it("the user id comes from the trusted session only: the final merge targets the signed-in account and nobody else", async () => {
      const cat = await makeCatalog();
      const a = await makeUser("a");
      const bystander = await makeUser("bystander");
      await add(signedIn(bystander.id), cat.B, 1);
      const bystanderBefore = (await accountCart(bystander.id))!;
      const guest = new Browser();
      await add(guest, cat.A, 1);
      guest.session = { id: a.id };
      assert.equal(authActions.signOutAction.length, 0, "the action accepts no arguments, so no client-supplied id exists");

      await logout(guest);
      assert.deepEqual(lines(await accountCart(a.id)), { A: 1 });
      const after = (await accountCart(bystander.id))!;
      assert.deepEqual([after.version, lines(after)], [bystanderBefore.version, { B: 1 }]);
    });

    it("the public action surface did not grow: no merge or cookie helper is a Server Action", () => {
      assert.deepEqual(Object.keys(authActions).sort(), ["signInAction", "signOutAction", "signUpAction"]);
      assert.deepEqual(Object.keys(cartActions).sort(), ["addItemToCart", "applyCouponToCart", "clearCart", "getCart", "getCartItemCount", "removeCartItem", "removeCouponFromCart", "updateCartItem"]);
      for (const helper of ["retireAbandonedGuestCart", "rotateGuestCartIdentity", "readGuestSessionCartId", "issueGuestCartCookie"] as const) {
        assert.equal(typeof merge[helper], "function", `${helper} lives in the internal, non-action module`);
        assert.equal(helper in authActions || helper in cartActions, false, `${helper} is not a Server Action`);
      }
    });
  });
  // ===================================================================== C. logout fails closed
  describe("C. logout fails closed when isolation cannot be guaranteed", () => {
    const sessionAndState = async (b: Browser, guestRowId: string, a: { id: string }, aBefore: { version: number }) => ({
      account: await accountCart(a.id),
      row: await prisma.cart.findUnique({ where: { id: guestRowId } }),
      ok: (await accountCart(a.id))?.version === aBefore.version,
      signedIn: b.session !== null,
    });

    it("C1: auth() throwing is NOT treated as anonymous: Auth.js sign-out is never reached and nothing is retired or rotated", async () => {
      const { a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      const callsBefore = behaviour.signOutCalls;

      const result = await withBehaviour({ authThrows: true }, () => logoutExpectingFailure(browser));
      assert.match(result.error?.message ?? "", /Unable to sign out/, "failure result, not a success");
      assert.equal(result.redirected, false, "no redirect = no reported logout");
      assert.equal(behaviour.signOutCalls, callsBefore, "Auth.js signOut was never called");
      assert.ok(result.events.includes("auth.sign_out_session_read_failed"), `reported: ${result.events.join(",")}`);
      const state = await sessionAndState(browser, guestRow.id, a, aBefore);
      assert.equal(state.signedIn, true, "authentication state preserved");
      assert.equal(browser.guestCookie, oldCookie, "browser identity untouched");
      assert.equal(state.row?.sessionCartId, oldCookie, "nothing was re-keyed (no unsafe partial progress)");
      assert.equal(state.ok, true);
      assert.deepEqual(lines(state.account), { A: 2, B: 1 });

      // Sign-out WOULD have succeeded: once auth() works again the very same logout completes normally.
      const retry = await logout(browser);
      assert.equal(retry.redirected, true);
      assert.equal(behaviour.signOutCalls, callsBefore + 1);
      assert.equal(browser.session, null);
      assert.equal(await guestCart(oldCookie), null, "and the old guest id is retired");
    });

    it("C2: auth() successfully returning null is an anonymous caller: sign-out proceeds and the visitor's own guest cart is left alone", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.A, 1);
      const cookie = guest.guestCookie!;
      const callsBefore = behaviour.signOutCalls;
      const result = await logout(guest);
      assert.equal(result.redirected, true);
      assert.equal(behaviour.signOutCalls, callsBefore + 1, "anonymous sign-out is not an error");
      assert.equal(guest.guestCookie, cookie);
      assert.deepEqual(lines(await guestCart(cookie)), { A: 1 });
    });

    it("C3: a session without a user id still gets its guest identity retired (no merge is attempted without a trusted id)", async () => {
      const { a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      const callsBefore = behaviour.signOutCalls;
      await withBehaviour({ sessionWithoutId: true }, async () => {
        assert.equal((await logout(browser)).redirected, true);
      });
      assert.equal(behaviour.signOutCalls, callsBefore + 1);
      assert.equal(browser.session, null);
      assert.equal(await guestCart(oldCookie), null, "old id retired even though no user id was available");
      const abandoned = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      assert.match(abandoned.sessionCartId, /^retired_/);
      assert.deepEqual([abandoned.userId, lines(abandoned)], [null, { A: 3, C: 2 }], "not merged without a trusted user id");
      assert.deepEqual([(await accountCart(a.id))?.version, lines(await accountCart(a.id))], [aBefore.version, { A: 2, B: 1 }]);
      assert.match(browser.guestCookie ?? "", GUEST_ID);
      assert.notEqual(browser.guestCookie, oldCookie);
    });

    it("C4: if retiring the abandoned guest cart fails, logout fails closed (no sign-out, no success) and a retry then succeeds", async () => {
      const { a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      const before = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      const callsBefore = behaviour.signOutCalls;
      let result!: Awaited<ReturnType<typeof logoutExpectingFailure>>;
      await withTrigger("Cart", "DELETE", guestRow.id, async () => {
        await withTrigger("Cart", "UPDATE", guestRow.id, async () => { result = await logoutExpectingFailure(browser); });
      });
      assert.match(result.error?.message ?? "", /Unable to sign out/);
      assert.equal(result.redirected, false);
      assert.equal(behaviour.signOutCalls, callsBefore, "Auth.js signOut was NOT reached after the retirement failure");
      assert.ok(result.events.includes("auth.sign_out_guest_retire_failed"), `reported: ${result.events.join(",")}`);
      assert.ok(result.logText.length > 0 && !result.logText.includes(oldCookie), "the guest identifier is never written to the log");
      assert.ok(browser.session, "still signed in");
      assert.equal(browser.guestCookie, oldCookie, "browser identity untouched");
      const row = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      assert.deepEqual([row.sessionCartId, row.userId, row.version, lines(row)], [before.sessionCartId, null, before.version, { A: 3, C: 2 }], "abandoned row unchanged");
      const account = (await accountCart(a.id))!;
      assert.deepEqual([account.version, lines(account)], [aBefore.version, { A: 2, B: 1 }]);

      // Database healthy again: the same logout now completes, the retry is safe.
      const retry = await logout(browser);
      assert.equal(retry.redirected, true);
      assert.equal(browser.session, null);
      assert.equal(await guestCart(oldCookie), null, "old id no longer addresses anything");
      assert.match(browser.guestCookie ?? "", GUEST_ID);
      assert.notEqual(browser.guestCookie, oldCookie);
      assert.deepEqual(lines(await accountCart(a.id)), { A: 5, B: 1, C: 2 }, "the retried merge applied exactly once");
    });

    it("C5: if the guest cookie cannot be read, logout fails closed instead of silently skipping retirement", async () => {
      const { a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      const callsBefore = behaviour.signOutCalls;
      const result = await withBehaviour({ failGuestCookieRead: true }, () => logoutExpectingFailure(browser));
      assert.match(result.error?.message ?? "", /Unable to sign out/);
      assert.equal(result.redirected, false);
      assert.equal(behaviour.signOutCalls, callsBefore);
      assert.ok(result.events.includes("auth.sign_out_guest_identity_read_failed"), `reported: ${result.events.join(",")}`);
      assert.ok(browser.session);
      assert.equal((await prisma.cart.findUnique({ where: { id: guestRow.id } }))?.sessionCartId, oldCookie, "nothing changed");
      assert.deepEqual([(await accountCart(a.id))?.version, lines(await accountCart(a.id))], [aBefore.version, { A: 2, B: 1 }]);
    });

    it("C6: retirement succeeds but Auth.js sign-out fails: still signed in, old id already dead, and a retry is safe and complete", async () => {
      const { a, aBefore, browser, oldCookie, guestRow } = await pendingGuestScenario();
      const callsBefore = behaviour.signOutCalls;
      let first!: Awaited<ReturnType<typeof logoutExpectingFailure>>;
      await withTrigger("Cart", "DELETE", guestRow.id, async () => {
        first = await withBehaviour({ failSignOut: true }, () => logoutExpectingFailure(browser));
      });
      assert.match(first.error?.message ?? "", /Unable to sign out/);
      assert.equal(first.redirected, false);
      assert.equal(behaviour.signOutCalls, callsBefore + 1, "sign-out was attempted, after retirement");
      assert.ok(first.events.includes("auth.sign_out_failed"));
      assert.ok(browser.session, "authentication state preserved");
      assert.equal(await guestCart(oldCookie), null, "the old id is already retired");
      const retired = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      assert.match(retired.sessionCartId, /^retired_/);
      assert.deepEqual([retired.userId, lines(retired)], [null, { A: 3, C: 2 }]);
      assert.equal(browser.guestCookie, oldCookie, "the cookie is only rotated after a successful sign-out; it now addresses nothing");
      assert.deepEqual(lines({ items: (await read(browser)).cart?.items }), { A: 2, B: 1 }, "the signed-in user still sees their account cart");

      // Retry with a healthy sign-out.
      const retry = await logoutExpectingFailure(browser);
      assert.equal(retry.error, null);
      assert.equal(retry.redirected, true);
      assert.equal(behaviour.signOutCalls, callsBefore + 2);
      assert.equal(browser.session, null);
      assert.match(browser.guestCookie ?? "", GUEST_ID);
      assert.notEqual(browser.guestCookie, oldCookie, "fresh identity, independent of the old one");
      assert.notEqual(browser.guestCookie, retired.sessionCartId);
      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual([aAfter.id, aAfter.version, lines(aAfter)], [aBefore.id, aBefore.version, { A: 2, B: 1 }], "account cart unchanged by the whole sequence");
      const still = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
      assert.deepEqual([still.sessionCartId, still.userId, lines(still)], [retired.sessionCartId, null, { A: 3, C: 2 }], "the retired cart was not touched or attached by the retry");
      assert.deepEqual((await read(browser)).cart?.items, []);
    });

    it("C7: retireAbandonedGuestCart contract: retires only guest rows, 'none' is success, a database failure is an error", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.A, 2);
      const OLD = guest.guestCookie!;
      const row = (await guestCart(OLD))!;

      assert.equal(await merge.retireAbandonedGuestCart(null), "none");
      assert.equal(await merge.retireAbandonedGuestCart(undefined), "none");
      assert.equal(await merge.retireAbandonedGuestCart("guest_not-a-uuid"), "none", "malformed id addresses nothing");
      assert.equal(await merge.retireAbandonedGuestCart(`guest_${randomUUID()}`), "none", "a consumed/never-persisted guest id is not an error");

      // an account-owned row whose key merely LOOKS like a guest id is never touched
      const owner = await makeUser("owner");
      const trapId = `guest_${randomUUID()}`;
      await prisma.cart.create({ data: { userId: owner.id, sessionCartId: trapId, items: [], itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP" } });
      assert.equal(await merge.retireAbandonedGuestCart(trapId), "none");
      assert.equal((await accountCart(owner.id))?.sessionCartId, trapId);

      // a database failure is NOT success
      await withTrigger("Cart", "UPDATE", row.id, async () => {
        await assert.rejects(() => merge.retireAbandonedGuestCart(OLD), /forced failure/);
      });
      assert.equal((await guestCart(OLD))?.id, row.id, "failed retirement changed nothing");

      assert.equal(await merge.retireAbandonedGuestCart(OLD), "retired");
      assert.equal(await guestCart(OLD), null);
      const after = (await prisma.cart.findUnique({ where: { id: row.id } }))!;
      assert.match(after.sessionCartId, /^retired_[0-9a-f-]{36}$/);
      assert.deepEqual([after.userId, after.version, lines(after)], [null, row.version, { A: 2 }]);
      assert.equal(await merge.retireAbandonedGuestCart(OLD), "none", "idempotent");
    });
  });

  // ===================================================================== D. replay of the old id
  describe("D. replaying the retired guest id", () => {
    it("D1: through addItemToCart/read/update/remove/merge the abandoned cart cannot be recovered, read, merged or modified; the old id is NOT revoked and can only start a brand-new cart", async () => {
      const { cat, a, aBefore, browser, oldCookie: OLD_ID, guestRow } = await pendingGuestScenario();
      const abandonedBefore = (await guestCart(OLD_ID))!;

      // 1-3. guest cart with items, logout after a failed final merge, old identity retired
      await withTrigger("Cart", "DELETE", guestRow.id, async () => { assert.equal((await logout(browser)).redirected, true); });
      assert.equal(await guestCart(OLD_ID), null, "retired: no row is keyed by the old id");
      const abandonedKey = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!.sessionCartId;
      assert.match(abandonedKey, /^retired_/);

      // 4. replay the old guest id
      const replay = new Browser();
      replay.jar.set("sessionCartId", OLD_ID);
      assert.deepEqual((await read(replay)).cart?.items, [], "READ: the abandoned contents are not visible");
      assert.equal((await req(replay, () => cartActions.updateCartItem(cat.A.id, 9))).success, false, "UPDATE: cannot modify the abandoned line");
      await req(replay, () => cartActions.removeCartItem(cat.C.id));
      await req(replay, () => cartActions.clearCart());
      const untouched = async () => {
        const row = (await prisma.cart.findUnique({ where: { id: guestRow.id } }))!;
        assert.deepEqual([row.sessionCartId, row.userId, row.version, lines(row)], [abandonedKey, null, abandonedBefore.version, { A: 3, C: 2 }], "abandoned cart untouched");
      };
      await untouched();

      // 5. addItemToCart through the old id
      const added = await add(replay, cat.B, 1);
      assert.equal(added.success, true, "the old id is still ACCEPTED as an identity: it starts a brand-new cart (it is not revoked)");
      const reborn = (await guestCart(OLD_ID))!;
      assert.notEqual(reborn.id, guestRow.id, "a different cart row, not the retired one");
      assert.equal(reborn.userId, null);
      assert.deepEqual(lines(reborn), { B: 1 }, "contains only what was just added: A3/C2 are not recovered");
      assert.deepEqual(lines({ items: (await read(replay)).cart?.items }), { B: 1 });
      await untouched();

      // 6. a sign-in carrying the old id merges only the replayer's own new item, never the abandoned contents
      const c = await makeUser("c");
      await signIn(replay, c.email, c.password);
      assert.deepEqual(lines(await accountCart(c.id)), { B: 1 });
      await untouched();
      assert.equal((await merge.mergeGuestCartIntoAccount(c.id, OLD_ID)).status, "none", "nothing left to merge through the old id");
      await untouched();

      // the departed user's account cart is intact and nothing touched inventory
      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual([aAfter.id, aAfter.version, lines(aAfter)], [aBefore.id, aBefore.version, { A: 2, B: 1 }]);
      assert.equal(await stockOf(cat.A.id), 10);
      assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: { in: [cat.A.id, cat.B.id, cat.C.id] } } }), 0);
    });
  });
});
