// Competition-preview browser QA (verification tooling, not application code). See scripts/preview-qa/README.md.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS verification script; Playwright and axe-core are resolved from the runner's environment */
const { chromium } = require('playwright'); const fs = require('fs');
const os = require('os');
const path = require('path');
const BASE = process.env.BASE || 'http://localhost:3200', PASS = process.env.SEED_PASSWORD, OUT = process.env.QA_OUT || path.join(os.tmpdir(), 'nexora-preview-qa'); fs.mkdirSync(OUT, { recursive: true });
const out = [];
const log = (k, v) => { out.push([k, v]); console.log(k.padEnd(58), v); };
async function login(ctx, email) {
  const p = await ctx.newPage(); await p.goto(BASE + '/auth/signin', { waitUntil: 'networkidle' });
  await p.fill('input[type="email"]', email); await p.fill('input[type="password"]', PASS);
  await Promise.all([p.waitForURL(u => !u.pathname.startsWith('/auth/signin'), { timeout: 30000 }), p.click('button[type="submit"]')]); await p.close();
}
async function chat(page, text) {
  const ta = page.locator('textarea').first(); await ta.fill(text);
  const resp = page.waitForResponse(r => r.url().includes('/chat') && r.request().method() === 'POST', { timeout: 30000 });
  await page.keyboard.press('Control+Enter').catch(() => {});
  let r = await Promise.race([resp, new Promise(res => setTimeout(() => res(null), 1500))]);
  if (!r) { await page.getByRole('button', { name: /^(send|إرسال)/i }).first().click(); r = await resp; }
  await page.waitForTimeout(800); return r.status();
}
(async () => {
  const b = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  for (const locale of ['en', 'ar']) {
    // anonymous
    let ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }); await ctx.addCookies([{ name: 'locale', value: locale, url: BASE }]);
    let p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(String(e).slice(0, 100)));
    let r = await p.goto(BASE + '/assistant', { waitUntil: 'networkidle' }); log(`[${locale}] anon /assistant status`, r.status());
    log(`[${locale}] anon dir`, await p.evaluate(() => document.documentElement.dir));
    await p.screenshot({ path: `${OUT}/ai_anon_${locale}_empty_1280.png` });
    const st = await chat(p, locale === 'ar' ? 'ما هي سياسة الشحن؟' : 'What is your shipping policy?'); log(`[${locale}] anon chat POST`, st);
    const txt = (await p.locator('main').last().innerText()).replace(/\n+/g, ' | '); log(`[${locale}] anon transcript`, txt.slice(0, 220));
    await p.screenshot({ path: `${OUT}/ai_anon_${locale}_chat_1280.png` });
    await p.setViewportSize({ width: 375, height: 800 }); await p.screenshot({ path: `${OUT}/ai_anon_${locale}_chat_375.png` });
    log(`[${locale}] anon overflow@375`, await p.evaluate(() => document.documentElement.scrollWidth - innerWidth));
    const ck = (await ctx.cookies()).find(c => c.name === 'nexora_ai_anon'); log(`[${locale}] anon cookie`, ck ? `httpOnly=${ck.httpOnly} sameSite=${ck.sameSite} path=${ck.path}` : 'none');
    log(`[${locale}] anon page errors`, errs.length);
    await ctx.close();
  }
  // customer + admin (en)
  for (const [role, email, page_] of [['customer', 'john@example.com', '/account/assistant'], ['admin', 'admin@example.com', '/admin/assistant']]) {
    for (const locale of ['en', 'ar']) {
      const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } }); await ctx.addCookies([{ name: 'locale', value: locale, url: BASE }]); await login(ctx, email);
      const p = await ctx.newPage(); const r = await p.goto(BASE + page_, { waitUntil: 'networkidle' }); log(`[${locale}] ${role} ${page_}`, r.status());
      const st = await chat(p, locale === 'ar' ? 'مرحبا' : 'Hello, what can you do?'); log(`[${locale}] ${role} chat POST`, st);
      await p.screenshot({ path: `${OUT}/ai_${role}_${locale}_chat_1280.png` });
      if (locale === 'en') {
        const rq = ctx.request;
        const cross = role === 'customer' ? '/api/ai/admin/chat' : '/api/ai/customer/chat';
        const x = await rq.post(BASE + cross, { data: { message: 'hi' }, headers: { origin: BASE } }); log(`${role} POST ${cross}`, x.status());
        const lst = await rq.get(BASE + `/api/ai/${role}/conversations`); const j = await lst.json(); log(`${role} own conversations`, `${lst.status()} n=${(j.conversations || j.items || []).length}`);
        if (role === 'customer') { const a = await p.goto(BASE + '/admin/assistant'); log('customer GET /admin/assistant', a.status()); const c2 = await p.goto(BASE + '/admin/intelligence'); log('customer GET /admin/intelligence', c2.status()); }
      }
      await ctx.close();
    }
  }
  // signed-out API matrix
  const ctx = await b.newContext(); const rq = ctx.request;
  for (const [m, u] of [['POST', '/api/ai/customer/chat'], ['POST', '/api/ai/admin/chat'], ['GET', '/api/ai/customer/conversations'], ['GET', '/api/ai/admin/conversations'], ['POST', '/api/ai/public/chat'], ['GET', '/api/ai/public/session'], ['POST', '/api/ai/public/chat?x=1']]) {
    const x = await rq.fetch(BASE + u, { method: m, data: m === 'POST' ? { message: 'hi' } : undefined, maxRedirects: 0, headers: m === 'POST' ? { origin: BASE } : {} }); log(`signed-out ${m} ${u}`, `${x.status()} ${(await x.text()).slice(0, 60)}`);
  }
  // cross-origin anonymous POST
  const xo = await rq.post(BASE + '/api/ai/public/chat', { data: { message: 'hi' }, headers: { origin: 'https://evil.example' } }); log('anon POST with foreign Origin', xo.status());
  // public/[assistant] segment
  const seg = await rq.post(BASE + '/api/ai/public/conversations', { data: {}, maxRedirects: 0 }); log('POST /api/ai/public/conversations (not allow-listed)', seg.status());
  await b.close();
  fs.writeFileSync(path.join(OUT, 'ai-result.json'), JSON.stringify(out, null, 1));
})().catch(e => { console.error('FAIL', e); process.exit(1); });
