// Shared helpers for the module end-to-end suites (real Chromium + built app + real backend).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

export const API = process.env.CHIMP_API ?? 'http://127.0.0.1:3000';
export const APP = process.env.APP_URL ?? 'http://127.0.0.1:5173';
const CHROME = process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH) ? process.env.CHROMIUM_PATH : undefined;
export const SHOTS = new URL('./screens/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
export const PW = 'CorrectHorseBattery!42';
export const sfx = Math.random().toString(16).slice(2, 8);
export const T = { timeout: 8000 };

export const results = [];
export const pageErrors = [];
export const ctx = { page: null, browser: null, preview: null };

export async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [ok]   ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`  [FAIL] ${name}\n         ${String(e.message ?? e).split('\n').slice(0, 4).join('\n         ')}`);
    try { await ctx.page.screenshot({ path: `${SHOTS}FAIL-${name.replace(/\W+/g, '_').slice(0, 50)}.png` }); } catch { /* ignore */ }
  }
}
export const shot = (n) => ctx.page.screenshot({ path: `${SHOTS}${n}.png` });
export const section = (t) => console.log(`\n== ${t}`);

export async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(`${API}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

/** Registers a fresh shop and returns { companyId, token }. */
export async function newShop(label) {
  const reg = await api('/auth/register', { method: 'POST', body: {
    company: { name: `${label} ${sfx}`, default_currency: 'USD' },
    owner: { name: 'Olivia Owner', username: 'owner', email: `o-${label.toLowerCase().replace(/\W/g, '')}-${sfx}@example.com`, password: PW },
  } });
  const lg = await api('/auth/login', { method: 'POST', body: { company_id: reg.company_id, username: 'owner', password: PW } });
  return { companyId: reg.company_id, token: lg.access_token };
}

export async function startBrowser() {
  ctx.preview = spawn('npx', ['vite', 'preview', '--port', '5173', '--strictPort', '--host', '127.0.0.1'], { cwd: new URL('..', import.meta.url).pathname, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(APP)).ok) break; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  ctx.browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ['--no-sandbox'] });
}

/** A fresh browser profile already configured for the shop, signed in as `username`. */
export async function openAs(companyId, username, password = PW) {
  if (ctx.page) await ctx.page.context().close();
  const context = await ctx.browser.newContext({ viewport: { width: 1366, height: 860 } });
  // the suites run at the old, faster pace so a dropped connection shows within seconds (see core timing.ts)
  await context.addInitScript(() => { window.__CHIMPPOS_TIMING__ = { engineTick: 15_000, catalogRefresh: 60_000, serverCheckWhenIdle: 0 }; });
  await context.addInitScript(([cfg]) => {
    if (!localStorage.getItem('chimppos.config.v1')) localStorage.setItem('chimppos.config.v1', cfg);
  }, [JSON.stringify({ baseUrl: API, companyId, deviceLabel: 'e2e' })]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => pageErrors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) pageErrors.push(`console.error: ${m.text()}`); });
  // window.print() would block a headed browser; record calls instead.
  await page.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++; }; });
  ctx.page = page;
  await page.goto(APP);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Either the app (sidebar) or the forced password-change screen.
  await page.locator('aside, form[aria-label="Change password"]').first().waitFor(T);
  return page;
}

export async function nav(name) {
  await ctx.page.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name, exact: true }).click();
}

export async function finish() {
  await step('no unexpected JavaScript errors occurred during the whole run', async () => {
    if (pageErrors.length) throw new Error(pageErrors.slice(0, 5).join('\n'));
  });
  await ctx.browser?.close();
  ctx.preview?.kill();
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + '='.repeat(60));
  if (failed.length) {
    console.log(`${failed.length} of ${results.length} E2E CHECKS FAILED:`);
    for (const f of failed) console.log('  -', f.name);
    process.exit(1);
  }
  console.log(`ALL ${results.length} E2E CHECKS PASSED`);
  process.exit(0);
}
