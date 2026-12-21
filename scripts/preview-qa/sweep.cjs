// Competition-preview browser QA (verification tooling, not application code). See scripts/preview-qa/README.md.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS verification script; Playwright and axe-core are resolved from the runner's environment */
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const BASE = process.env.BASE || 'http://localhost:3100';
const PASS = process.env.SEED_PASSWORD; if (!PASS) throw new Error('Set SEED_PASSWORD to the password used when seeding.');
const OUT = process.env.QA_OUT || path.join(os.tmpdir(), 'nexora-preview-qa'); fs.mkdirSync(OUT, { recursive: true });
const WIDTHS = [375, 768, 1280];
const SETS = {
  anon: ['/', '/categories', '/categories/clothing', '/search?q=mug', '/product/nexora-essential-hoodie', '/product/nexora-form-mug', '/cart', '/auth/signin', '/auth/signup', '/assistant', '/does-not-exist-xyz'],
  customer: ['/account/profile', '/account/orders', '/account/addresses', '/account/notifications', '/account/support', '/account/support/new', '/account/intelligence', '/account/assistant', '/cart', '/checkout'],
  admin: ['/admin', '/admin/products', '/admin/orders', '/admin/customers', '/admin/payments', '/admin/payments/reconciliation', '/admin/inventory', '/admin/categories', '/admin/coupons', '/admin/support', '/admin/notifications', '/admin/intelligence', '/admin/assistant'],
};
const SHOT = new Set(['anon:/', 'anon:/product/nexora-essential-hoodie', 'anon:/categories', 'customer:/account/intelligence', 'admin:/admin', 'admin:/admin/intelligence', 'customer:/account/support', 'admin:/admin/products', 'anon:/auth/signin', 'customer:/checkout']);
const role = process.env.ROLE || 'anon';
const email = { customer: 'john@example.com', admin: 'admin@example.com' }[role];
(async () => {
  const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  const rows = [];
  for (const locale of ['en', 'ar']) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    await ctx.addCookies([{ name: 'locale', value: locale, url: BASE }]);
    if (email) {
      const p = await ctx.newPage();
      await p.goto(BASE + '/auth/signin', { waitUntil: 'networkidle' });
      await p.fill('input[type="email"]', email); await p.fill('input[type="password"]', PASS);
      await Promise.all([p.waitForURL(u => !u.pathname.startsWith('/auth/signin'), { timeout: 20000 }).catch(() => {}), p.click('button[type="submit"]')]);
      console.error('login', role, '->', new URL(p.url()).pathname);
      await p.close();
    }
    if (role === 'customer') { // seed cart for checkout
      const p = await ctx.newPage(); await p.goto(BASE + '/product/nexora-form-mug', { waitUntil: 'networkidle' });
      const b = p.getByRole('button', { name: /add to cart|أضف إلى السلة/i }).first(); if (await b.isVisible().catch(() => false)) { await b.click(); await p.waitForTimeout(1200); } await p.close();
    }
    for (const path of SETS[role]) {
      const page = await ctx.newPage();
      const errs = [], failed = [];
      await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + '|' + e.blockedURI)); });
      page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 140)); });
      page.on('pageerror', e => errs.push('PAGEERR ' + String(e).slice(0, 140)));
      page.on('requestfailed', r => failed.push(r.url().slice(0, 90)));
      let status = null, final = null;
      try { await page.setViewportSize({ width: 1280, height: 900 }); const r = await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 30000 }); status = r && r.status(); await page.waitForTimeout(500); final = new URL(page.url()).pathname + new URL(page.url()).search; } catch (e) { errs.push('NAV ' + String(e).slice(0, 100)); }
      const meta = await page.evaluate(() => ({ dir: document.documentElement.dir, lang: document.documentElement.lang, title: document.title, imgs: [...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.src.slice(-60)), links: [...document.querySelectorAll('a[href^="/"]')].map(a => a.getAttribute('href')) })).catch(() => ({}));
      const cs = await page.evaluate(() => window.__csp).catch(() => []);
      const overflow = []; const axe = {};
      for (const w of WIDTHS) {
        await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(150);
        const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => 0);
        if (o > 1) overflow.push(w + ':+' + o);
        if (w === 375 || w === 1280) {
          await page.evaluate(AXE).catch(() => {});
          const res = await page.evaluate(() => window.axe ? axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }).then(r => r.violations.map(v => v.id + '(' + v.impact + ',' + v.nodes.length + ')')) : ['axe-missing']).catch(() => ['axe-error']);
          for (const v of res) axe[v] = (axe[v] || 0) + 1;
        }
        if (SHOT.has(role + ':' + path) && (w === 1280 || w === 375)) await page.screenshot({ path: `${OUT}/${role}_${locale}_${path.replace(/[^a-z0-9]+/gi, '_')}_${w}.png`, fullPage: false }).catch(() => {});
      }
      rows.push({ role, locale, path, status, final, dir: meta.dir, lang: meta.lang, title: meta.title, brokenImgs: meta.imgs, nlinks: (meta.links || []).length, links: meta.links || [], errs, csp: cs, failed, overflow, axe: Object.keys(axe) });
      await page.close();
    }
    await ctx.close();
  }
  fs.writeFileSync(path.join(OUT, `result_${role}.json`), JSON.stringify(rows, null, 1));
  for (const r of rows) console.log(`${r.locale} ${r.path.padEnd(40)} ${r.status} ${r.final === r.path ? '' : '->' + r.final} dir=${r.dir} ovf=${r.overflow.join(',') || '-'} err=${r.errs.length} csp=${r.csp.length} img=${r.brokenImgs.length} axe=${r.axe.join(',') || '-'}`);
  await browser.close();
})();
