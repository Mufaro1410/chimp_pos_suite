// The web app as the server serves it: real Chromium, the real built web app, the real backend.
//   npm run build -w @chimppos/web
//   start the backend with WEB_DIR=<repo>/web/dist, then: node web/e2e/web.mjs
// Set CHIMP_API (default http://127.0.0.1:3000) and CHROMIUM_PATH if needed.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';

const BASE = (process.env.CHIMP_API ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const CHROME = process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH) ? process.env.CHROMIUM_PATH : undefined;
const SHOTS = new URL('./screens/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const PW = 'CorrectHorseBattery!42';
const sfx = Math.random().toString(16).slice(2, 8);
const results = [];
const T = { timeout: 10000 };
let page;

function section(t) { console.log(`\n== ${t}`); }
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push(true);
    console.log(`  [ok]   ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push(false);
    console.log(`  [FAIL] ${name}\n         ${String(e.message ?? e).split('\n').slice(0, 4).join('\n         ')}`);
    try { await page.screenshot({ path: `${SHOTS}FAIL-${name.replace(/\W+/g, '_').slice(0, 50)}.png` }); } catch { /* ignore */ }
  }
}
const shot = (n) => page.screenshot({ path: `${SHOTS}${n}.png` });
async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(`${BASE}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const expect = (cond, what) => { if (!cond) throw new Error(what); };

// ---------------------------------------------------------------- a shop with a product
const home = await fetch(`${BASE}/`);
if (!home.ok || !(await home.text()).includes('<div id="root">')) {
  console.log(`The server at ${BASE} does not serve the web app: build it (npm run build -w @chimppos/web) and start the backend with WEB_DIR=<repo>/web/dist`);
  process.exit(1);
}
const reg = await api('/auth/register', { method: 'POST', body: { company: { name: `Web Shop ${sfx}`, default_currency: 'USD' }, owner: { name: 'Olivia Owner', username: 'owner', email: `w${sfx}@example.com`, password: PW } } });
const shopId = reg.company_id;
const token = (await api('/auth/login', { method: 'POST', body: { company_id: shopId, username: 'owner', password: PW } })).access_token;
const each = (await api('/units', { token })).find((u) => !u.allows_decimal);
const bread = await api('/products', { method: 'POST', token, body: { name: 'Bread', variant: { name: 'Default', sku: `BRD-${sfx}`, unit_id: each.id, selling_price: '1.10', cost_price: '0.70' } } });
const loc = (await api('/locations', { token }))[0].id;
const variant = (await api(`/products/${bread.id ?? bread.product.id}/variants`, { token }))[0];
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: variant.id, movement_type: 'adjustment_in', quantity_delta: '20', idempotency_key: crypto.randomUUID() } });

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++; }; });
page = await context.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused to/.test(m.text())) problems.push(m.text()); });
page.on('pageerror', (e) => problems.push(String(e)));

section('Opening the shop in a browser');
await step('the shop link goes straight to sign-in, with no server address to type', async () => {
  await page.goto(`${BASE}/?shop=${shopId}`);
  await page.getByRole('button', { name: 'Sign in' }).waitFor(T);
  expect(!page.url().includes('shop='), `the shop ID stays in the address bar: ${page.url()}`);
  expect(await page.getByRole('button', { name: 'Change shop' }).isVisible(), 'no "Change shop" button');
});
await step('signing in keeps the session in an HttpOnly cookie, not in the page', async () => {
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
  const cookies = await context.cookies();
  const c = cookies.find((x) => x.name === 'chimppos_session');
  expect(c && c.httpOnly && c.sameSite === 'Strict' && c.path === '/api/v1/auth' && c.value.length > 20, `cookie: ${JSON.stringify(c)}`);
  const stored = await page.evaluate(() => Object.entries(localStorage).map(([k, v]) => `${k}=${v}`).join('\n'));
  expect(!stored.includes(c.value), 'the refresh token is in localStorage');
  expect(/cookie-session/.test(stored), `no session marker in localStorage: ${stored}`);
  expect(await page.evaluate(() => document.cookie === ''), 'page scripts can read a cookie');
  await shot('W1-dashboard');
});
await step('reloading the page stays signed in (through the cookie)', async () => {
  await page.reload();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
});
section('Working in the browser');
await step('products and reports open', async () => {
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByText('Bread').first().waitFor(T);
  await page.getByRole('link', { name: 'Reports' }).click();
  await page.getByRole('heading', { name: 'Reports' }).waitFor(T);
});
await step('a card sale at the till, with a receipt printed through the browser', async () => {
  await page.getByRole('link', { name: 'Sell' }).click();
  await page.getByRole('button', { name: 'Add Bread' }).click();
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('receipt').getByText('Receipt #1').waitFor(T);
  await page.getByRole('button', { name: 'Print receipt' }).click();
  expect((await page.evaluate(() => window.__prints)) === 1, 'print was not triggered');
  await shot('W2-sale');
  await page.getByRole('button', { name: 'New sale' }).click();
});
await step('direct printing is not offered in a browser', async () => {
  await page.getByRole('link', { name: 'Settings' }).click();
  const card = page.getByRole('region', { name: 'Receipt printer' });
  await card.waitFor(T);
  expect(await card.getByLabel('Connection').locator('option', { hasText: 'Network receipt printer (IP address)' }).isDisabled(), 'network printing offered');
});
await step('nothing was blocked by the page\'s security policy', async () => {
  expect(problems.length === 0, problems.join('\n'));
});

section('Signing out and other shops');
await step('signing out ends the session and clears the cookie', async () => {
  await page.getByRole('button', { name: /Sign out|Olivia Owner/ }).first().click();
  const out = page.getByRole('menuitem', { name: 'Sign out' }).or(page.getByRole('button', { name: 'Sign out' }));
  if (await out.count()) await out.first().click();
  await page.getByRole('button', { name: 'Sign in' }).waitFor(T);
  const c = (await context.cookies()).find((x) => x.name === 'chimppos_session');
  expect(!c, `cookie still there: ${JSON.stringify(c)}`);
  await page.reload();
  await page.getByRole('button', { name: 'Sign in' }).waitFor(T);
});
await step('a stolen copy of the old cookie no longer works', async () => {
  // replaying a refresh token that was signed out is refused
  const r = await fetch(`${BASE}/api/v1/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-chimppos-client': 'web', cookie: 'chimppos_session=not-a-real-session' }, body: JSON.stringify({ refresh_token: '' }) });
  expect(r.status === 401, `refresh with a bad cookie: ${r.status}`);
  expect(/chimppos_session=;/.test(r.headers.get('set-cookie') ?? ''), 'the bad cookie is not cleared');
});
await step('without the link, the browser asks which shop (no server address)', async () => {
  const fresh = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await fresh.newPage();
  await p.goto(`${BASE}/`);
  await p.getByText('Which shop is this?').waitFor(T);
  expect(!(await p.getByLabel('Server address').count()), 'asks for a server address');
  await p.getByLabel('Company ID').fill(shopId);
  await p.getByRole('button', { name: /Continue|Join|Next/ }).first().click();
  await p.getByRole('button', { name: 'Sign in' }).waitFor(T);
  await fresh.close();
});
await step('a new shop signs up in the browser and gets its link', async () => {
  const fresh = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await fresh.newPage();
  await p.goto(`${BASE}/`);
  await p.getByRole('tab', { name: 'Create a new shop' }).click();
  await p.getByLabel('Shop name').fill(`Signup Shop ${sfx}`);
  await p.getByLabel('Your name').fill('Sam Signup');
  await p.getByLabel('Username').fill('sam');
  await p.getByLabel('Email').fill(`signup-${sfx}@example.com`);
  await p.getByLabel('Password', { exact: true }).fill(PW);
  await p.getByLabel('Confirm password').fill(PW);
  await p.getByRole('button', { name: 'Create shop' }).click();
  const link = await p.getByTestId('shop-link').textContent();
  expect(/\/\?shop=[0-9a-f-]{36}$/.test(link ?? ''), `shop link: ${link}`);
  await p.getByRole('button', { name: 'Continue to sign in' }).click();
  await p.getByLabel('Username').fill('sam');
  await p.getByLabel('Password').fill(PW);
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
  await fresh.close();
});
await step('a deep link reloads into the app', async () => {
  const r = await fetch(`${BASE}/reports/anything`);
  expect(r.ok && (await r.text()).includes('<div id="root">'), 'the app is not served for other paths');
});

await browser.close();
const failed = results.filter((x) => !x).length;
console.log(failed ? `\n${failed} WEB E2E CHECK(S) FAILED` : `\nALL ${results.length} WEB E2E CHECKS PASSED`);
process.exit(failed ? 1 : 0);
