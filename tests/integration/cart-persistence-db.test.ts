// TASK-002 integration coverage: cart persistence, guest -> account merge, ownership isolation,
// optimistic concurrency and server-authoritative pricing.
//
// WHAT IS REAL: the cart/auth Server Actions, the merge module, the checkout summary builder, Prisma
// and PostgreSQL (real transactions, unique constraints, row locks; failures are injected with real
// database triggers, not mocks).
// WHAT IS SIMULATED (be careful when quoting these results): the browser and the framework boundary.
//   - `next/headers` is replaced by a per-request cookie jar that persists across requests per "browser".
//   - `@/auth` is stubbed. `signIn` verifies the password with bcrypt against the DB and "issues" a
//     session that the browser only receives AFTER the request, and `auth()` keeps returning the
//     session the request STARTED with. That mirrors what the running app was observed to do
//     (`auth()` is null in the request that signs in), so these tests cannot pass by relying on it.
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
type CoreModule = typeof import("../../lib/cart-core");
type CheckoutModule = typeof import("../../lib/commerce/checkout");

type RequestContext = { jar: Map<string, string>; session: { id: string } | null; ip: string; issued?: { id: string } | null };
const requestContext = new AsyncLocalStorage<RequestContext>();

let browserCounter = 0;
class Browser {
  jar = new Map<string, string>();
  session: { id: string } | null = null;
  ip = `10.20.${Math.floor(browserCounter / 250)}.${(browserCounter++ % 250) + 1}`;
  get guestCookie() { return this.jar.get("sessionCartId"); }
  get notice() { return this.jar.get("cartNotice"); }
}

const CONFLICT_MESSAGE = "Your cart changed in another request. Please review it and try again.";

describe("cart persistence, login merge and isolation (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: import("pg").Pool;
  let cartActions: CartActions;
  let authActions: AuthActions;
  let merge: MergeModule;
  let core: CoreModule;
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
          get: (name: string) => (ctx.jar.has(name) ? { name, value: ctx.jar.get(name)! } : undefined),
          getAll: () => [...ctx.jar].map(([name, value]) => ({ name, value })),
          has: (name: string) => ctx.jar.has(name),
          set: (name: string, value: string) => { ctx.jar.set(name, value); },
          delete: (name: string) => { ctx.jar.delete(name); },
        };
      },
      headers: async () => new Headers({ "x-forwarded-for": live().ip, "user-agent": "cart-integration-test" }),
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
      // Returns the session the request STARTED with, exactly like the real app does for the sign-in request.
      auth: async () => { const ctx = requestContext.getStore(); return ctx?.session ? { user: { id: ctx.session.id } } : null; },
      signIn: async (_provider: string, credentials: { email: string; password: string }) => {
        const account = await prisma.user.findUnique({ where: { email: String(credentials.email).toLowerCase().trim() } });
        if (!account?.password || !(await comparePassword(String(credentials.password), account.password))) throw new AuthErrorClass("CredentialsSignin");
        live().issued = { id: account.id };
        return "/";
      },
      signOut: async () => { live().issued = null; },
    });

    cartActions = await import("../../lib/actions/cart.actions");
    authActions = await import("../../lib/actions/auth.actions");
    merge = await import("../../lib/cart-merge");
    core = await import("../../lib/cart-core");
    checkout = await import("../../lib/commerce/checkout");
    categoryId = (await prisma.category.create({ data: { name: `Cart ${suffix}`, slug: `cart-${suffix}`, status: "ACTIVE" } })).id;
    created.categories.push(categoryId);
  });

  after(async () => {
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

  /**
   * Deterministically opens a window in the middle of a merge. A separate connection holds an
   * ACCESS EXCLUSIVE lock on "ProductVariant", so the merge blocks in its re-pricing step, which runs
   * AFTER it has read both carts and BEFORE it writes. `during()` then changes a cart for real, the lock
   * is released, and the merge continues with the stale reads it already holds.
   */
  async function duringMerge<T>(startMerge: () => Promise<T>, during: () => Promise<void>): Promise<T> {
    const client = await pool.connect();
    let running: Promise<T> | undefined;
    try {
      await client.query("BEGIN");
      await client.query('LOCK TABLE "ProductVariant" IN ACCESS EXCLUSIVE MODE');
      running = startMerge();
      let blocked = false;
      for (let i = 0; i < 200 && !blocked; i += 1) {
        const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database() AND query ILIKE '%"ProductVariant"%'`);
        blocked = rows[0].n > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(blocked, "the merge reached its re-pricing step and is waiting on the lock");
      await during();
    } finally {
      await client.query("COMMIT");
      client.release();
    }
    return running!;
  }

  const lineItem = (cat: Catalog, key: "A" | "B" | "C", quantity: number) => ({ productId: cat.productId, variantId: cat[key].id, sku: cat[key].sku, variantName: key, name: cat.productName, slug: cat.productSlug, image: "/i.jpg", price: key === "A" ? "100" : key === "B" ? "120" : "80", quantity });
  async function req<T>(browser: Browser, fn: () => Promise<T>): Promise<T> {
    const ctx: RequestContext = { jar: browser.jar, session: browser.session, ip: browser.ip };
    try { return await requestContext.run(ctx, fn); } finally { if (ctx.issued !== undefined) browser.session = ctx.issued; }
  }

  async function makeCatalog(stock: { A?: number; B?: number; C?: number } = {}): Promise<Catalog> {
    const n = ++counter;
    const product = await prisma.product.create({ data: { name: `Shirt ${suffix}-${n}`, slug: `shirt-${suffix}-${n}`, description: "d", shortDescription: "d", brand: "Nexora", price: "100.00", status: "ACTIVE", categoryId } });
    created.products.push(product.id);
    const make = async (key: "A" | "B" | "C", price: string, qty: number, isDefault: boolean): Promise<V> => {
      const v = await prisma.productVariant.create({ data: { productId: product.id, sku: `CART-${suffix}-${n}-${key}`, name: key, price, stock: qty, status: "ACTIVE", isDefault } });
      created.variants.push(v.id);
      return { id: v.id, productId: product.id, sku: v.sku, name: key };
    };
    return { A: await make("A", "100.00", stock.A ?? 10, true), B: await make("B", "120.00", stock.B ?? 10, false), C: await make("C", "80.00", stock.C ?? 10, false), productId: product.id, productName: product.name, productSlug: product.slug };
  }

  async function makeUser(label = "u") {
    const n = ++counter;
    const password = `Pw-${randomUUID()}`;
    const email = `cart-${label}-${suffix}-${n}@example.com`;
    const user = await prisma.user.create({ data: { email, name: `Cart ${label}`, password: await hashPassword(password), role: "USER" } });
    created.users.push(user.id);
    return { id: user.id, email, password };
  }

  const signedIn = (userId: string) => { const b = new Browser(); b.session = { id: userId }; return b; };
  const add = (b: Browser, v: V, quantity: number) => req(b, () => cartActions.addItemToCart({ productId: v.productId, variantId: v.id, quantity }));
  const read = (b: Browser) => req(b, () => cartActions.getCart());
  const accountCart = (userId: string) => prisma.cart.findUnique({ where: { userId } });
  const guestCart = (sessionCartId: string) => prisma.cart.findFirst({ where: { sessionCartId } });
  const lines = (cart: { items: unknown } | null) => Object.fromEntries(((cart?.items ?? []) as Array<{ sku: string; quantity: number }>).map((i) => [i.sku.split("-").pop()!, i.quantity]));
  const isRedirect = (e: unknown) => String((e as { digest?: string })?.digest ?? "").startsWith("NEXT_REDIRECT");

  async function signIn(b: Browser, email: string, password: string) {
    const form = new FormData();
    form.set("email", email); form.set("password", password); form.set("callbackUrl", "/");
    try { const state = await req(b, () => authActions.signInAction(null, form)); return { redirected: false, state }; }
    catch (error) { if (isRedirect(error)) return { redirected: true, state: null }; throw error; }
  }

  async function signUp(b: Browser, email: string, password: string) {
    const form = new FormData();
    form.set("name", "New Customer"); form.set("email", email); form.set("password", password); form.set("confirmPassword", password);
    try { const state = await req(b, () => authActions.signUpAction(null, form)); return { redirected: false, state }; }
    catch (error) { if (isRedirect(error)) return { redirected: true, state: null }; throw error; }
  }

  async function withTrigger(table: string, event: "DELETE" | "UPDATE", cartId: string, run: () => Promise<void>) {
    const name = `test_fail_cart_${randomUUID().slice(0, 8)}`;
    const row = event === "DELETE" ? "OLD" : "NEW";
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN IF ${row}.id = '${cartId}'::uuid THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN ${row}; END $fn$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE ${event} ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try { await run(); } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER ${name} ON "${table}"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
    }
  }

  // -------------------------------------------------------------- A. persistence
  describe("A. guest persistence", () => {
    it("keeps the cart across refreshes with the same cookie, without writing on read or touching inventory", async () => {
      const cat = await makeCatalog({ A: 10 });
      const guest = new Browser();
      const first = await add(guest, cat.A, 2);
      assert.equal(first.success, true);
      const cookie = guest.guestCookie;
      assert.match(cookie ?? "", /^guest_[0-9a-f-]{36}$/);

      const before = await guestCart(cookie!);
      assert.equal(before?.userId, null);
      assert.deepEqual(lines(before), { A: 2 });
      assert.equal(before?.version, 1);

      for (let i = 0; i < 3; i += 1) {
        const refreshed = await read(guest);
        assert.equal(refreshed.success, true);
        assert.deepEqual(lines({ items: refreshed.cart?.items }), { A: 2 });
        assert.equal(refreshed.errors?.length ?? 0, 0);
      }
      assert.equal(guest.guestCookie, cookie, "cookie is not regenerated by refreshes");
      const after = await guestCart(cookie!);
      assert.equal(after?.version, 1, "reading an unchanged cart must not write (previously every read bumped version)");
      assert.equal(after?.id, before?.id);

      // Adding the same variant again merges into the one line.
      await add(guest, cat.A, 1);
      assert.deepEqual(lines(await guestCart(cookie!)), { A: 3 });

      // The cart never reserves or moves stock and never writes the inventory ledger.
      assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: cat.A.id } })).stock, 10);
      assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: cat.A.id } }), 0);
    });

    it("never exposes or modifies another cart through a forged or stale guest cookie", async () => {
      const cat = await makeCatalog();
      const owner = await makeUser("owner");
      const ownerBrowser = signedIn(owner.id);
      await add(ownerBrowser, cat.A, 2);
      const ownerCart = (await accountCart(owner.id))!;
      assert.match(ownerCart.sessionCartId, /^user_/, "account carts are keyed by an unissued id");

      // 1) Presenting the account cart's internal id as a guest cookie.
      const forged = new Browser();
      forged.jar.set("sessionCartId", ownerCart.sessionCartId);
      assert.deepEqual((await read(forged)).cart?.items, []);
      assert.match(forged.guestCookie ?? "", /^guest_/, "an invalid cookie is replaced by a fresh guest id");
      assert.notEqual(forged.guestCookie, ownerCart.sessionCartId);

      // 2) Garbage and unknown-but-well-formed identifiers see an empty cart and create nothing on read.
      for (const value of ["x".repeat(2000), "", "guest_123", `guest_${randomUUID()}`]) {
        const stranger = new Browser();
        stranger.jar.set("sessionCartId", value);
        assert.deepEqual((await read(stranger)).cart?.items, []);
      }

      // 3) A guest-shaped identifier that points at an ACCOUNT-owned row (legacy/corrupt data) is still
      //    not addressable as a guest cart: the lookup requires userId IS NULL.
      const victim = await makeUser("victim");
      const trapId = `guest_${randomUUID()}`;
      await prisma.cart.create({ data: { userId: victim.id, sessionCartId: trapId, items: [{ productId: cat.productId, variantId: cat.B.id, sku: cat.B.sku, variantName: "B", name: cat.productName, slug: "x-x", image: "/i.jpg", price: "120", quantity: 4 }], itemsPrice: "480.00", totalPrice: "480.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP" } });
      const attacker = new Browser();
      attacker.jar.set("sessionCartId", trapId);
      assert.deepEqual((await read(attacker)).cart?.items, [], "the account's cart is not readable via a guest cookie");
      const attempt = await add(attacker, cat.A, 1);
      assert.equal(attempt.success, false, "and cannot be written through one either");
      assert.deepEqual(lines(await accountCart(victim.id)), { B: 4 });
      assert.equal((await accountCart(victim.id))?.version, 0);
      assert.deepEqual(lines(await accountCart(owner.id)), { A: 2 });
    });
  });

  // ------------------------------------------------------- B. guest -> empty account
  describe("B. guest cart transfers to an account with no cart", () => {
    it("re-keys the same cart row to the account, retires the guest identifier and cookie", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      const browser = new Browser();
      await add(browser, cat.A, 2);
      await add(browser, cat.B, 1);
      const oldCookie = browser.guestCookie!;
      const guestRow = (await guestCart(oldCookie))!;

      const result = await signIn(browser, alice.email, alice.password);
      assert.equal(result.redirected, true, "sign-in succeeds");

      const row = (await accountCart(alice.id))!;
      assert.equal(row.id, guestRow.id, "ownership was transferred, not copied");
      assert.deepEqual(lines(row), { A: 2, B: 1 });
      assert.match(row.sessionCartId, /^user_/);
      assert.equal(await prisma.cart.count({ where: { id: guestRow.id } }), 1);
      assert.equal(await guestCart(oldCookie), null, "the old guest id no longer addresses any cart");
      assert.equal(browser.guestCookie, undefined, "guest cookie is cleared");

      // Another browser presenting the old guest cookie cannot reach the account's cart.
      const replay = new Browser();
      replay.jar.set("sessionCartId", oldCookie);
      assert.deepEqual((await read(replay)).cart?.items, []);

      // The signed-in browser sees it after a refresh.
      assert.deepEqual(lines({ items: (await read(browser)).cart?.items }), { A: 2, B: 1 });
    });
  });

  // ------------------------------------------------- C/D. both carts + duplicate variants
  describe("C/D. both carts exist: combine, de-duplicate, revalidate", () => {
    it("merges the brief's example (A2,B1 + A3,C2 => A5,B1,C2) atomically with DB prices", async () => {
      const cat = await makeCatalog({ A: 10, B: 10, C: 10 });
      const alice = await makeUser("alice");
      const accountBrowser = signedIn(alice.id);
      await add(accountBrowser, cat.A, 2);
      await add(accountBrowser, cat.B, 1);
      const accountBefore = (await accountCart(alice.id))!;

      const guest = new Browser();
      await add(guest, cat.A, 3);
      await add(guest, cat.C, 2);
      const guestRow = (await guestCart(guest.guestCookie!))!;

      await signIn(guest, alice.email, alice.password);

      const merged = (await accountCart(alice.id))!;
      assert.deepEqual(lines(merged), { A: 5, B: 1, C: 2 });
      assert.equal((merged.items as unknown[]).length, 3, "no duplicate entries");
      assert.equal(merged.id, accountBefore.id, "the account cart row is kept");
      assert.equal(merged.version, accountBefore.version + 1, "exactly one revision for the merge");
      assert.equal(await prisma.cart.count({ where: { id: guestRow.id } }), 0, "guest cart consumed");
      assert.equal(guest.guestCookie, undefined);
      // 5*100 + 1*120 + 2*80 from the database, not from stored snapshots.
      assert.equal(merged.itemsPrice.toFixed(2), "780.00");
    });
  });

  // --------------------------------------------------------------- E. stock rules
  describe("E. stock and availability are re-applied from the database", () => {
    it("clamps to stock, drops unavailable variants, and explains each change exactly once", async () => {
      const cat = await makeCatalog({ A: 4, B: 5, C: 3 });
      const alice = await makeUser("alice");
      const accountBrowser = signedIn(alice.id);
      await add(accountBrowser, cat.A, 2);
      await add(accountBrowser, cat.B, 1);
      const guest = new Browser();
      await add(guest, cat.A, 3);
      await add(guest, cat.C, 2);

      // Between adding and signing in: B sells out, C is archived.
      await prisma.productVariant.update({ where: { id: cat.B.id }, data: { stock: 0 } });
      await prisma.productVariant.update({ where: { id: cat.C.id }, data: { status: "ARCHIVED" } });

      await signIn(guest, alice.email, alice.password);
      const merged = (await accountCart(alice.id))!;
      assert.deepEqual(lines(merged), { A: 4 }, "A: 2+3 clamped to stock 4; B out of stock and C archived are removed");

      assert.ok(guest.notice, "a notice cookie was left for the next cart view");
      const firstView = await read(guest);
      const messages = (firstView.errors ?? []).join(" | ");
      assert.match(messages, /quantity reduced to 4/);
      assert.match(messages, /\(B\) is unavailable/);
      assert.match(messages, /\(C\) is unavailable/);
      assert.equal(guest.notice, undefined, "the notice is consumed");
      assert.equal(((await read(guest)).errors ?? []).length, 0, "and shown only once");
    });

    it("revalidates a transferred guest cart too (no stale quantity survives the transfer)", async () => {
      const cat = await makeCatalog({ A: 6 });
      const alice = await makeUser("alice");
      const guest = new Browser();
      await add(guest, cat.A, 4);
      await prisma.productVariant.update({ where: { id: cat.A.id }, data: { stock: 2 } });
      await signIn(guest, alice.email, alice.password);
      assert.deepEqual(lines(await accountCart(alice.id)), { A: 2 });
      assert.match(((await read(guest)).errors ?? []).join(" "), /quantity reduced to 2/);
    });

    it("an archived product's variants are treated as unavailable", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      const guest = new Browser();
      await add(guest, cat.A, 1);
      await add(guest, cat.B, 1);
      await prisma.product.update({ where: { id: cat.productId }, data: { status: "ARCHIVED" } });
      await signIn(guest, alice.email, alice.password);
      assert.deepEqual(lines(await accountCart(alice.id)), {});
      assert.match(((await read(guest)).errors ?? []).join(" "), /unavailable/);
    });
  });

  // ------------------------------------------------------------ F. empty / no guest cart
  describe("F. empty or missing guest cart never disturbs the account cart", () => {
    it("leaves a non-empty account cart untouched when the guest cart is empty, missing, or stale", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 2);
      const baseline = (await accountCart(alice.id))!;
      const unchanged = async () => {
        const now = (await accountCart(alice.id))!;
        assert.equal(now.id, baseline.id);
        assert.equal(now.version, baseline.version);
        assert.deepEqual(lines(now), { A: 2 });
        assert.equal(now.itemsPrice.toFixed(2), baseline.itemsPrice.toFixed(2));
      };

      // Empty guest cart (item added then removed).
      const emptied = new Browser();
      await add(emptied, cat.B, 1);
      const emptiedId = (await guestCart(emptied.guestCookie!))!.id;
      await req(emptied, () => cartActions.removeCartItem(cat.B.id));
      await signIn(emptied, alice.email, alice.password);
      await unchanged();
      assert.equal(emptied.guestCookie, undefined, "stale guest cookie retired");
      assert.equal(await prisma.cart.count({ where: { id: emptiedId } }), 0, "the empty guest cart is retired");

      // Cookie that points at nothing.
      const stale = new Browser();
      stale.jar.set("sessionCartId", `guest_${randomUUID()}`);
      await signIn(stale, alice.email, alice.password);
      await unchanged();
      assert.equal(stale.guestCookie, undefined);

      // No guest cookie at all.
      const none = new Browser();
      const outcome = await signIn(none, alice.email, alice.password);
      assert.equal(outcome.redirected, true);
      await unchanged();
    });
  });

  // ------------------------------------------------------------ G/J. repeated + concurrent
  describe("G/J. repeated and concurrent merges", () => {
    it("repeating a merge never doubles quantities or transfers twice", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 2);
      const guest = new Browser();
      await add(guest, cat.A, 3);
      const guestId = guest.guestCookie!;
      await signIn(guest, alice.email, alice.password);
      const once = (await accountCart(alice.id))!;
      assert.deepEqual(lines(once), { A: 5 });

      for (let i = 0; i < 3; i += 1) {
        const again = await merge.mergeGuestCartIntoAccount(alice.id, guestId);
        assert.equal(again.status, "none");
      }
      await signIn(guest, alice.email, alice.password); // sign in again with no guest cart left
      const final = (await accountCart(alice.id))!;
      assert.deepEqual(lines(final), { A: 5 });
      assert.equal(final.version, once.version);
      assert.equal(await prisma.cart.count({ where: { userId: alice.id } }), 1);
    });

    it("simultaneous merges of the same guest cart apply it exactly once", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 2);
      const guest = new Browser();
      await add(guest, cat.A, 3);
      await add(guest, cat.B, 1);
      const guestId = guest.guestCookie!;
      const before = (await accountCart(alice.id))!;

      const results = await Promise.all(Array.from({ length: 6 }, () => merge.mergeGuestCartIntoAccount(alice.id, guestId)));
      assert.equal(results.filter((r) => r.status === "merged").length, 1, "exactly one merge wins");
      assert.ok(results.every((r) => r.status === "merged" || r.status === "none"), "losers see an already-merged cart, not an error");
      const final = (await accountCart(alice.id))!;
      assert.deepEqual(lines(final), { A: 5, B: 1 });
      assert.equal(final.version, before.version + 1);
      assert.equal(await guestCart(guestId), null);
    });

    it("two guest carts racing to become the same account's first cart both survive (unique(userId) arbitrates)", async () => {
      for (let round = 0; round < 3; round += 1) {
        const cat = await makeCatalog();
        const alice = await makeUser("alice");
        const g1 = new Browser(), g2 = new Browser();
        await add(g1, cat.A, 1); await add(g1, cat.B, 1);
        await add(g2, cat.A, 2); await add(g2, cat.C, 1);
        const results = await Promise.all([
          merge.mergeGuestCartIntoAccount(alice.id, g1.guestCookie!),
          merge.mergeGuestCartIntoAccount(alice.id, g2.guestCookie!),
        ]);
        assert.ok(results.every((r) => r.status === "transferred" || r.status === "merged"), JSON.stringify(results.map((r) => r.status)));
        assert.equal(await prisma.cart.count({ where: { userId: alice.id } }), 1);
        assert.deepEqual(lines(await accountCart(alice.id)), { A: 3, B: 1, C: 1 }, `round ${round}: nothing lost, nothing doubled`);
        assert.equal(await guestCart(g1.guestCookie!), null);
        assert.equal(await guestCart(g2.guestCookie!), null);
      }
    });
  });


  // ----------------------------------------------- J2. a cart changes in the middle of a merge
  describe("J2. another request changes a cart while a merge is in flight", () => {
    it("a concurrent change to the ACCOUNT cart is never overwritten by the merge (version guard + retry on fresh data)", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 2);
      const guest = new Browser();
      await add(guest, cat.A, 3);
      const guestId = guest.guestCookie!;
      const before = (await accountCart(alice.id))!;

      const result = await duringMerge(() => merge.mergeGuestCartIntoAccount(alice.id, guestId), async () => {
        // The customer adds B on another device while the merge is computing.
        await prisma.cart.update({ where: { userId: alice.id }, data: { items: [...(before.items as object[]), lineItem(cat, "B", 1)], version: { increment: 1 } } });
      });

      assert.equal(result.status, "merged");
      const final = (await accountCart(alice.id))!;
      assert.deepEqual(lines(final), { A: 5, B: 1 }, "the other device's B is kept, and the guest's A is added exactly once");
      assert.equal(final.version, before.version + 2, "their revision + one merge revision");
      assert.equal(await guestCart(guestId), null);
    });

    it("a concurrent change to the GUEST cart is neither lost nor double counted (guest is consumed only at the version that was merged)", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 2);
      const guest = new Browser();
      await add(guest, cat.A, 3);
      const guestId = guest.guestCookie!;
      const guestBefore = (await guestCart(guestId))!;
      const accountBefore = (await accountCart(alice.id))!;

      const result = await duringMerge(() => merge.mergeGuestCartIntoAccount(alice.id, guestId), async () => {
        // Another tab adds C to the guest cart mid-merge.
        await prisma.cart.update({ where: { id: guestBefore.id }, data: { items: [...(guestBefore.items as object[]), lineItem(cat, "C", 1)], version: { increment: 1 } } });
      });

      assert.equal(result.status, "merged");
      const final = (await accountCart(alice.id))!;
      assert.deepEqual(lines(final), { A: 5, C: 1 }, "the late guest item is included and nothing is counted twice");
      assert.equal(final.version, accountBefore.version + 1, "the first (stale) attempt was rolled back, only the retry committed");
      assert.equal(await guestCart(guestId), null, "the guest cart was consumed");
    });

    it("conflicts that never settle end in a safe failure: nothing changes, no retry storm", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 2);
      const guest = new Browser();
      await add(guest, cat.A, 3);
      const guestId = guest.guestCookie!;
      const guestRow = (await guestCart(guestId))!;
      const accountBefore = (await accountCart(alice.id))!;

      // Every time the account cart is written, a competing writer also bumps the guest cart's version
      // inside the same transaction, so the guest-consumption guard can never succeed.
      const name = `test_bump_${randomUUID().slice(0, 8)}`;
      await prisma.$executeRawUnsafe(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN IF NEW.id = '${accountBefore.id}'::uuid THEN UPDATE "Cart" SET version = version + 1 WHERE id = '${guestRow.id}'::uuid; END IF; RETURN NEW; END $fn$`);
      await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE UPDATE ON "Cart" FOR EACH ROW EXECUTE FUNCTION ${name}()`);
      let result;
      try { result = await merge.mergeGuestCartIntoAccount(alice.id, guestId); } finally {
        await prisma.$executeRawUnsafe(`DROP TRIGGER ${name} ON "Cart"`);
        await prisma.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
      }
      assert.equal(result.status, "failed");
      assert.equal(result.clearCookie, false, "the guest cookie is kept so a later request can retry");
      const account = (await accountCart(alice.id))!;
      assert.equal(account.version, accountBefore.version);
      assert.deepEqual(lines(account), { A: 2 });
      const guestAfter = (await guestCart(guestId))!;
      assert.equal(guestAfter.version, guestRow.version, "the competing writer's bump was rolled back with the rest");
      assert.deepEqual(lines(guestAfter), { A: 3 });
    });
  });

  // --------------------------------------------------------------- H. failure + recovery
  describe("H. a failed merge changes nothing and is retried safely", () => {
    it("rolls back the account update when consuming the guest cart fails, then recovers on the next cart request", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 2);
      const before = (await accountCart(alice.id))!;
      const guest = new Browser();
      await add(guest, cat.A, 3);
      await add(guest, cat.C, 1);
      const guestId = guest.guestCookie!;
      const guestRow = (await guestCart(guestId))!;

      await withTrigger("Cart", "DELETE", guestRow.id, async () => {
        const result = await merge.mergeGuestCartIntoAccount(alice.id, guestId);
        assert.equal(result.status, "failed");
        assert.equal(result.clearCookie, false);

        const account = (await accountCart(alice.id))!;
        assert.equal(account.version, before.version, "the account cart's update was rolled back");
        assert.deepEqual(lines(account), { A: 2 });
        assert.equal(account.itemsPrice.toFixed(2), before.itemsPrice.toFixed(2));
        const guestAfter = (await guestCart(guestId))!;
        assert.equal(guestAfter.userId, null, "the guest cart is intact and still a guest cart");
        assert.deepEqual(lines(guestAfter), { A: 3, C: 1 });

        // The customer still signs in successfully; the guest cookie is kept for the retry.
        const login = await signIn(guest, alice.email, alice.password);
        assert.equal(login.redirected, true, "a cart failure is never reported as a failed login");
        assert.equal(guest.session?.id, alice.id);
        assert.equal(guest.guestCookie, guestId);
        assert.deepEqual(lines(await accountCart(alice.id)), { A: 2 });
      });

      // Fault is gone. The next cart request of the signed-in browser completes the merge.
      const view = await read(guest);
      assert.deepEqual(lines({ items: view.cart?.items }), { A: 5, C: 1 });
      assert.deepEqual(lines(await accountCart(alice.id)), { A: 5, C: 1 });
      assert.equal(await guestCart(guestId), null);
      assert.equal(guest.guestCookie, undefined);
    });

    it("a failed ownership transfer leaves the guest cart untouched", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      const guest = new Browser();
      await add(guest, cat.A, 2);
      const guestId = guest.guestCookie!;
      const row = (await guestCart(guestId))!;
      await withTrigger("Cart", "UPDATE", row.id, async () => {
        const result = await merge.mergeGuestCartIntoAccount(alice.id, guestId);
        assert.equal(result.status, "failed");
      });
      const after = (await guestCart(guestId))!;
      assert.equal(after.userId, null);
      assert.equal(after.version, row.version);
      assert.equal(await accountCart(alice.id), null);
    });

    it("an unknown account id fails safely at the database (foreign key) without losing the guest cart", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.A, 2);
      const result = await merge.mergeGuestCartIntoAccount(randomUUID(), guest.guestCookie!);
      assert.equal(result.status, "failed");
      assert.deepEqual(lines(await guestCart(guest.guestCookie!)), { A: 2 });
    });
  });

  // --------------------------------------------------------------- I. concurrency
  describe("I. optimistic concurrency", () => {
    it("persistCartRevision refuses a stale version and leaves the newer data intact", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.A, 1);
      const row = (await guestCart(guest.guestCookie!))!;
      const snapshot = { items: [], itemsPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", totalPrice: "0.00", discountPrice: "0.00", currency: "EGP", couponCode: null };
      assert.equal(await core.persistCartRevision(row.id, row.version, snapshot), true);
      assert.equal(await core.persistCartRevision(row.id, row.version, { ...snapshot, itemsPrice: "9.00" }), false, "stale writer is rejected");
      const after = (await guestCart(guest.guestCookie!))!;
      assert.equal(after.version, row.version + 1);
      assert.equal(after.itemsPrice.toFixed(2), "0.00");
    });

    it("parallel adds from several tabs never lose an update: stored quantity equals the number of successes", async () => {
      const cat = await makeCatalog({ A: 100 });
      const tabs = new Browser();
      await add(tabs, cat.A, 1); // the cart exists (and the cookie is shared by all tabs)
      const startVersion = (await guestCart(tabs.guestCookie!))!.version;
      const results = await Promise.all(Array.from({ length: 8 }, () => add(tabs, cat.A, 1)));
      const ok = results.filter((r) => r.success).length;
      for (const r of results.filter((x) => !x.success)) assert.equal(r.message, CONFLICT_MESSAGE, "conflicts are reported, not hidden");
      assert.ok(ok >= 1, "at least one writer always wins");
      const final = (await guestCart(tabs.guestCookie!))!;
      assert.deepEqual(lines(final), { A: 1 + ok });
      assert.equal(final.version, startVersion + ok, "one revision per successful write");
    });

    it("a read-time reconciliation can never overwrite a concurrent change with its stale snapshot", async () => {
      for (let round = 0; round < 6; round += 1) {
        const cat = await makeCatalog({ A: 10, B: 10 });
        const tabs = new Browser();
        await add(tabs, cat.A, 5);
        await prisma.productVariant.update({ where: { id: cat.A.id }, data: { stock: 3 } }); // the next read wants to persist A -> 3
        const [added, viewed] = await Promise.all([add(tabs, cat.B, 1), read(tabs)]);
        assert.equal(viewed.success, true);
        const final = lines(await guestCart(tabs.guestCookie!));
        if (added.success) assert.equal(final.B, 1, `round ${round}: a successful add must survive a concurrent read`);
        assert.ok(final.A === 3 || final.A === 5, "A is either reconciled or still pending reconciliation, never lost");
      }
    });
  });

  // --------------------------------------------------------------- K/M. isolation + logout
  describe("K/M. account isolation and logout", () => {
    it("A signs out, a guest uses the browser, B signs in: nobody inherits A's cart; A's cart is intact on another device", async () => {
      const cat = await makeCatalog();
      const a = await makeUser("a");
      const b = await makeUser("b");
      const browser = new Browser();
      await signIn(browser, a.email, a.password);
      await add(browser, cat.A, 2);
      await add(browser, cat.B, 1);
      const aBefore = (await accountCart(a.id))!;
      assert.deepEqual(lines(aBefore), { A: 2, B: 1 });

      await req(browser, () => authActions.signOutAction()).catch((e) => { if (!isRedirect(e)) throw e; });
      assert.equal(browser.session, null, "signed out");
      const asGuest = await read(browser);
      assert.deepEqual(asGuest.cart?.items, [], "A's cart is not visible to the next guest");
      assert.equal(browser.guestCookie === undefined || /^guest_/.test(browser.guestCookie), true);

      await add(browser, cat.C, 1); // new guest cart
      await signIn(browser, b.email, b.password);
      assert.deepEqual(lines(await accountCart(b.id)), { C: 1 }, "B gets only the guest items, nothing from A");
      assert.deepEqual(lines({ items: (await read(browser)).cart?.items }), { C: 1 });

      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual(lines(aAfter), { A: 2, B: 1 });
      assert.equal(aAfter.version, aBefore.version, "A's cart was not modified");

      const otherDevice = new Browser();
      await signIn(otherDevice, a.email, a.password);
      assert.deepEqual(lines({ items: (await read(otherDevice)).cart?.items }), { A: 2, B: 1 }, "A's saved cart follows A to another device");
    });

    it("cannot be written through someone else's identifiers, and the merge is not part of the public action surface", async () => {
      const cat = await makeCatalog();
      const a = await makeUser("a");
      await add(signedIn(a.id), cat.A, 2);
      const aRow = (await accountCart(a.id))!;

      const attacker = new Browser();
      attacker.jar.set("sessionCartId", aRow.sessionCartId);
      const edit = await req(attacker, () => cartActions.updateCartItem(cat.A.id, 9));
      assert.equal(edit.success, false);
      await req(attacker, () => cartActions.clearCart());
      await req(attacker, () => cartActions.removeCartItem(cat.A.id));
      const aAfter = (await accountCart(a.id))!;
      assert.deepEqual(lines(aAfter), { A: 2 });
      assert.equal(aAfter.version, aRow.version);

      // Everything exported from a "use server" module is a remotely callable action.
      const exported = Object.keys(cartActions).concat(Object.keys(authActions));
      assert.ok(exported.every((name) => !/merge/i.test(name)), `no merge function may be a public action: ${exported.join(",")}`);
      assert.equal(typeof merge.mergeGuestCartIntoAccount, "function", "the merge lives in an internal, non-action module");
    });
  });

  // --------------------------------------------------------------- L. login / signup wiring
  describe("L. sign-in and sign-up trigger the merge for the right account only", () => {
    it("a failed login (wrong password) merges nothing and keeps the guest cart", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      const guest = new Browser();
      await add(guest, cat.A, 2);
      const guestId = guest.guestCookie!;
      const outcome = await signIn(guest, alice.email, "definitely-wrong");
      assert.equal(outcome.redirected, false);
      assert.equal(outcome.state?.success, false);
      assert.equal(guest.session, null);
      assert.equal(guest.guestCookie, guestId);
      assert.deepEqual(lines(await guestCart(guestId)), { A: 2 });
      assert.equal(await accountCart(alice.id), null);
    });

    it("identifies the account like authorize() does (case and whitespace), never from request-supplied ids", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      const bob = await makeUser("bob");
      const guest = new Browser();
      await add(guest, cat.A, 1);
      await signIn(guest, `  ${alice.email.toUpperCase()}  `, alice.password);
      assert.equal(guest.session?.id, alice.id);
      assert.deepEqual(lines(await accountCart(alice.id)), { A: 1 });
      assert.equal(await accountCart(bob.id), null, "no other account was touched");
    });

    it("sign-up gives the guest cart to the newly created account", async () => {
      const cat = await makeCatalog();
      const guest = new Browser();
      await add(guest, cat.B, 2);
      const email = `cart-new-${suffix}-${++counter}@example.com`;
      const outcome = await signUp(guest, email, "Sup3r-secret-pw!");
      assert.equal(outcome.redirected, true, JSON.stringify(outcome.state));
      const account = await prisma.user.findUniqueOrThrow({ where: { email } });
      created.users.push(account.id);
      assert.deepEqual(lines(await accountCart(account.id)), { B: 2 });
      assert.equal(guest.guestCookie, undefined);
    });
  });

  // --------------------------------------------------------------- N. pricing + coupons
  describe("N. prices and coupons are recalculated from the database", () => {
    it("uses current DB prices after a merge and ignores any client-supplied price", async () => {
      const cat = await makeCatalog();
      const alice = await makeUser("alice");
      await add(signedIn(alice.id), cat.A, 1); // stored at 100
      const cheat = new Browser();
      await req(cheat, () => cartActions.addItemToCart({ productId: cat.productId, variantId: cat.B.id, quantity: 1, price: "0.01" } as never));
      const stored = (await guestCart(cheat.guestCookie!))!;
      assert.equal(Number((stored.items as Array<{ price: string }>)[0].price), 120, "client price is ignored");

      await prisma.productVariant.update({ where: { id: cat.A.id }, data: { price: "90.00" } });
      await signIn(cheat, alice.email, alice.password);
      const merged = (await accountCart(alice.id))!;
      assert.equal(merged.itemsPrice.toFixed(2), "210.00", "90 + 120 from current DB prices");
      assert.match(((await read(cheat)).errors ?? []).join(" "), /changed from 100 to 90/);
    });

    it("keeps the account's valid coupon, adopts a guest-only coupon, and drops an expired one with an explanation", async () => {
      const code = (label: string) => `CP${label}${suffix}${++counter}`.toUpperCase();
      const makeCoupon = async (c: string, extra: Record<string, unknown> = {}) => {
        const row = await prisma.coupon.create({ data: { code: c, type: "PERCENTAGE", value: "10.00", minimumSubtotal: "0.00", isActive: true, ...extra } });
        created.coupons.push(row.id);
      };

      // 1) account coupon survives a merge and is applied to the merged subtotal
      const cat1 = await makeCatalog();
      const acct = await makeUser("acct");
      const c1 = code("A");
      await makeCoupon(c1);
      const acctBrowser = signedIn(acct.id);
      await add(acctBrowser, cat1.A, 1);
      assert.equal((await req(acctBrowser, () => cartActions.applyCouponToCart(c1))).success, true);
      const g1 = new Browser();
      await add(g1, cat1.B, 3); // 360 + 100 = 460
      await signIn(g1, acct.email, acct.password);
      const kept = (await accountCart(acct.id))!;
      assert.equal(kept.couponCode, c1);
      assert.equal(kept.discountPrice.toFixed(2), "46.00");

      // 2) a coupon only the guest had is adopted when the account has none
      const cat2 = await makeCatalog();
      const acct2 = await makeUser("acct2");
      const c2 = code("B");
      await makeCoupon(c2);
      await add(signedIn(acct2.id), cat2.A, 1);
      const g2 = new Browser();
      await add(g2, cat2.B, 1);
      assert.equal((await req(g2, () => cartActions.applyCouponToCart(c2))).success, true);
      await signIn(g2, acct2.email, acct2.password);
      assert.equal((await accountCart(acct2.id))?.couponCode, c2);

      // 3) a coupon that is no longer valid is dropped (never silently kept) and the customer is told
      const cat3 = await makeCatalog();
      const acct3 = await makeUser("acct3");
      const c3 = code("C");
      await makeCoupon(c3);
      const b3 = signedIn(acct3.id);
      await add(b3, cat3.A, 1);
      await req(b3, () => cartActions.applyCouponToCart(c3));
      await prisma.coupon.update({ where: { code: c3 }, data: { expiresAt: new Date(Date.now() - 60_000) } });
      const g3 = new Browser();
      await add(g3, cat3.B, 1);
      await signIn(g3, acct3.email, acct3.password);
      const dropped = (await accountCart(acct3.id))!;
      assert.equal(dropped.couponCode, null);
      assert.equal(dropped.discountPrice.toFixed(2), "0.00");
      assert.match(((await read(g3)).errors ?? []).join(" "), /expired/i);
    });
  });

  // --------------------------------------------------------------- O. checkout handoff
  describe("O. checkout still sees the merged cart with server prices", () => {
    it("checkout's trusted summary reads the merged account cart and recomputes from the database", async () => {
      const cat = await makeCatalog({ A: 10, B: 10 });
      const alice = await makeUser("alice");
      const guest = new Browser();
      await add(guest, cat.A, 2);
      await add(guest, cat.B, 1);
      await signIn(guest, alice.email, alice.password);
      const summary = await checkout.buildTrustedCheckoutSummary(alice.id);
      assert.deepEqual(Object.fromEntries(summary.items.map((i) => [i.sku.split("-").pop(), i.quantity])), { A: 2, B: 1 });
      assert.equal(summary.items.reduce((s, i) => s + Number(i.price) * i.quantity, 0), 320);
      // Cart operations never touched inventory.
      for (const v of [cat.A, cat.B]) assert.equal(await prisma.inventoryTransaction.count({ where: { variantId: v.id } }), 0);
    });
  });
});
