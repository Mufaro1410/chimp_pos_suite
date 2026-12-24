// End-to-end tests: real Chromium + the real built app + the real backend.
//   node e2e/run.mjs            (backend must be running; set CHIMP_API / APP_URL / CHROMIUM_PATH if needed)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

const API = process.env.CHIMP_API ?? 'http://127.0.0.1:3000';
const APP = process.env.APP_URL ?? 'http://127.0.0.1:5173';
// Use CHROMIUM_PATH if given; otherwise Playwright's own download (npx playwright-core install chromium).
const CHROME = process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH) ? process.env.CHROMIUM_PATH : undefined;
const SHOTS = new URL('./screens/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

const PW = 'CorrectHorseBattery!42';
const sfx = Math.random().toString(16).slice(2, 8);
const results = [];
let page;
const pageErrors = [];

async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [ok]   ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`  [FAIL] ${name}\n         ${String(e.message ?? e).split('\n').slice(0, 4).join('\n         ')}`);
    try { await page.screenshot({ path: `${SHOTS}FAIL-${name.replace(/\W+/g, '_').slice(0, 50)}.png` }); } catch { /* ignore */ }
  }
}
const shot = (n) => page.screenshot({ path: `${SHOTS}${n}.png`, fullPage: false });
const T = { timeout: 8000 };

async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(`${API}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function login(username, password) {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// ---------------------------------------------------------------- start the app
let preview;
async function startApp() {
  preview = spawn('npx', ['vite', 'preview', '--port', '5173', '--strictPort', '--host', '127.0.0.1'], { cwd: new URL('..', import.meta.url).pathname, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(APP)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('preview server did not start (run `npm run build` first)');
}

const browser = await (async () => { await startApp(); return chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ['--no-sandbox'] }); })();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.addInitScript(() => { window.__CHIMPPOS_TIMING__ = { engineTick: 15_000, catalogRefresh: 60_000, serverCheckWhenIdle: 0 }; });
page = await context.newPage();
page.setDefaultTimeout(8000);
page.on('pageerror', (e) => pageErrors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) pageErrors.push(`console.error: ${m.text()}`); });

let companyId;
console.log('\n== First run & authentication');
await step('first run shows the setup screen', async () => {
  await page.goto(APP);
  await page.getByRole('heading', { name: 'Welcome to ChimpPOS' }).waitFor(T);
  await shot('01-setup');
});
await step('a new install starts with the hosted server address', async () => {
  const v = await page.getByLabel('Server address').inputValue();
  if (v !== 'https://app.chimppos.com') throw new Error(`server address starts as "${v}"`);
});
await step('unreachable server address is reported clearly', async () => {
  await page.getByLabel('Server address').fill('127.0.0.1:9');
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByText('Cannot reach the server at that address').waitFor(T);
});
await step('connects to the real server and creates a shop', async () => {
  await page.getByLabel('Server address').fill(API.replace('http://', ''));
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.getByText(/Connected to/).waitFor(T);
  await page.getByRole('tab', { name: 'Create a new shop' }).click();
  await page.getByLabel('Shop name').fill(`E2E Shop ${sfx}`);
  await page.getByLabel('Your name').fill('Erin Owner');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Email').fill(`owner-${sfx}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill(PW);
  await page.getByLabel('Confirm password').fill('different-password-123');
  await page.getByRole('button', { name: 'Create shop' }).click();
  await page.getByText('The passwords do not match.').waitFor(T);
  await page.getByLabel('Confirm password').fill(PW);
  await page.getByRole('button', { name: 'Create shop' }).click();
  await page.getByTestId('company-id').waitFor(T);
  companyId = (await page.getByTestId('company-id').textContent()).trim();
  if (!/^[0-9a-f-]{36}$/.test(companyId)) throw new Error(`bad company id ${companyId}`);
  await shot('02-created');
  await page.getByRole('button', { name: 'Continue to sign in' }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(T);
});
await step('wrong password is rejected with a clear message', async () => {
  await login('owner', 'not-the-password-123');
  await page.getByText('Wrong username or password.').waitFor(T);
});
await step('correct password opens the dashboard', async () => {
  await login('owner', PW);
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
  await page.getByText('Sales today').waitFor(T);
  await shot('03-dashboard');
});
await step('reloading the page keeps you signed in (session restored from the stored refresh token)', async () => {
  await page.reload();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
});

console.log('\n== Categories');
await step('create a category', async () => {
  await page.getByRole('link', { name: 'Categories' }).click();
  await page.getByRole('button', { name: 'New category' }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByText('Required').waitFor(T); // validation
  await page.getByLabel('Name').fill('Drinks');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('cell', { name: 'Drinks' }).waitFor(T);
});

console.log('\n== Products');
await step('empty product form shows validation errors', async () => {
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByRole('button', { name: 'New product' }).click();
  await page.getByRole('button', { name: 'Create product' }).click();
  await page.getByText('Choose a unit').waitFor(T);
  await page.getByText('Enter a number such as 2.50').waitFor(T);
  await shot('04-product-validation');
});
await step('create a product with its first variant', async () => {
  await page.getByLabel('Product name').fill('Cola');
  await page.getByRole('dialog').getByLabel('Category').selectOption({ label: 'Drinks' });
  await page.getByLabel('Variant name').fill('500ml');
  await page.getByLabel('Unit').selectOption({ index: 1 });
  await page.getByLabel('SKU').fill(`COLA-${sfx}`);
  await page.getByLabel('Barcode').fill(`600${sfx}`);
  await page.getByLabel('Selling price').fill('1.50');
  await page.getByLabel('Cost price').fill('1.00');
  await page.getByLabel('Reorder at').fill('abc');
  await page.getByRole('button', { name: 'Create product' }).click();
  await page.getByText('Enter a number such as 6').waitFor(T);
  await page.getByLabel('Reorder at').fill('12');
  await page.getByRole('button', { name: 'Create product' }).click();
  await page.getByRole('cell', { name: /Cola/ }).waitFor(T);
  await page.getByText(/\$1\.50/).first().waitFor(T);
  await shot('05-products');
});
await step('search finds it by SKU; a nonsense search shows the empty state', async () => {
  await page.getByLabel('Search products').fill(`COLA-${sfx}`);
  await page.getByRole('cell', { name: /Cola/ }).waitFor(T);
  await page.getByLabel('Search products').fill('zzzzzz-nothing');
  await page.getByText('No products match your search').waitFor(T);
  await page.getByLabel('Search products').fill('');
  await page.getByRole('cell', { name: /Cola/ }).waitFor(T);
});
await step('edit the product and add / edit a variant', async () => {
  await page.getByRole('cell', { name: /Cola/ }).click();
  if ((await page.getByLabel('Reorder at').inputValue()) !== '12') throw new Error('reorder level not saved');
  await page.getByLabel('Description').fill('Sparkling soft drink');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Product saved').waitFor(T);
  await page.getByRole('cell', { name: /Sparkling soft drink/ }).waitFor(T);
  await page.getByRole('tab', { name: 'Variants' }).click();
  await page.getByRole('button', { name: 'Add variant' }).click();
  await page.getByLabel('Variant name').fill('2 litre');
  await page.getByLabel('Unit').selectOption({ index: 1 });
  await page.getByLabel('SKU').fill(`COLA2-${sfx}`);
  await page.getByLabel('Selling price').fill('3.00');
  await page.getByRole('button', { name: 'Add variant' }).last().click();
  await page.getByRole('cell', { name: '2 litre' }).waitFor(T);
  await shot('06-variants');
  await page.getByRole('row', { name: /2 litre/ }).getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Selling price').fill('3.25');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('cell', { name: /^(US)?\$3\.25$/ }).waitFor(T);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByText(/1\.50 – .*3\.25/).waitFor(T);
  await page.getByRole('dialog').waitFor({ state: 'detached', ...T });
});
await step('a duplicate SKU is explained in plain words', async () => {
  await page.getByRole('cell', { name: /Cola/ }).first().click();
  await page.getByRole('tab', { name: 'Variants' }).click();
  await page.getByRole('button', { name: 'Add variant' }).click();
  await page.getByLabel('Variant name').fill('Dup');
  await page.getByLabel('Unit').selectOption({ index: 1 });
  await page.getByLabel('SKU').fill(`COLA2-${sfx}`);
  await page.getByLabel('Selling price').fill('1');
  await page.getByRole('button', { name: 'Add variant' }).last().click();
  await page.getByText(/already used|already exists|duplicate/i).first().waitFor(T);
  await page.keyboard.press('Escape'); // closes only the variant dialog
  await page.getByRole('dialog', { name: 'Add variant' }).waitFor({ state: 'detached', ...T });
  await page.getByRole('dialog', { name: 'Cola' }).waitFor(T); // product dialog still open
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached', ...T });
});

console.log('\n== Inventory');
await step('add stock through the product picker', async () => {
  await page.getByRole('link', { name: 'Stock & movements' }).click();
  await page.getByRole('button', { name: 'Adjust stock' }).click();
  await page.getByLabel('Find a product').fill('Cola');
  await page.getByRole('option', { name: /Cola — 500ml/ }).click();
  await page.getByLabel('Quantity').fill('10');
  await page.getByLabel('Reason / notes').fill('Opening count');
  await page.getByText(/new total/).waitFor(T);
  await page.getByRole('button', { name: 'Apply adjustment' }).click();
  await page.getByText('Stock updated').waitFor(T);
  await page.getByRole('row', { name: /500ml/ }).getByText(/^10 /).waitFor(T);
  await shot('07-stock');
});
await step('removing more than is on hand is blocked before it reaches the server', async () => {
  await page.getByRole('row', { name: /500ml/ }).getByRole('button', { name: 'Adjust' }).click();
  await page.getByLabel('What are you doing?').selectOption('out');
  await page.getByLabel('Quantity').fill('99');
  await page.getByRole('button', { name: 'Apply adjustment' }).click();
  await page.getByText(/only have 10 on hand/).first().waitFor(T); // live warning, before pressing the button
});
await step('a stock count sets the quantity (delta computed for you)', async () => {
  await page.getByLabel('What are you doing?').selectOption('count');
  await page.getByLabel('Counted quantity').fill('7');
  await page.getByText(/remove 3/).waitFor(T);
  await page.getByRole('button', { name: 'Apply adjustment' }).click();
  await page.getByText('Stock updated').waitFor(T);
  await page.getByRole('row', { name: /500ml/ }).getByText(/^7 /).waitFor(T);
});
await step('movements show product names, labels and who did it', async () => {
  await page.getByRole('tab', { name: 'Movements' }).click();
  await page.getByRole('cell', { name: 'Stock count' }).waitFor(T);
  await page.getByRole('cell', { name: 'Stock added' }).waitFor(T);
  await page.getByText('Erin Owner').first().waitFor(T);
  await page.getByRole('cell', { name: '-3', exact: true }).waitFor(T);
  await shot('08-movements');
});
await step('locations tab lists the default location', async () => {
  await page.getByRole('tab', { name: 'Locations' }).click();
  await page.getByRole('cell', { name: /Main Store/ }).waitFor(T);
});

console.log('\n== Resilience');
await step('an expired access token is refreshed transparently mid-use', async () => {
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByRole('cell', { name: /Cola/ }).first().waitFor(T);
  let blocked = false; let refreshed = false;
  const onRequest = (r) => { if (r.url().includes('/auth/refresh')) refreshed = true; };
  page.on('request', onRequest);
  await page.route('**/api/v1/products?*', async (route) => {
    if (!blocked) { blocked = true; return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired' } }) }); }
    return route.continue();
  });
  try {
    const refreshCall = page.waitForRequest((r) => r.url().includes('/auth/refresh'), { timeout: 8000 });
    await page.getByLabel('Search products').fill('col'); // a brand new query, so a real request is made
    await refreshCall;
    await page.getByRole('cell', { name: /Cola/ }).first().waitFor(T);
    if (!blocked) throw new Error('the 401 was never injected');
    if (!refreshed) throw new Error('no refresh call was made');
  } finally {
    page.off('request', onRequest);
    await page.unroute('**/api/v1/products?*');
  }
});
await step('losing the connection: Products switches to this computer’s copy, and back when it returns', async () => {
  try {
    await context.setOffline(true);
    await page.getByLabel('Search products').fill('cola');
    await page.getByText(/Offline: products and prices from this computer’s copy/).waitFor({ timeout: 20000 });
    await shot('09-offline');
  } finally {
    await context.setOffline(false);
  }
  await page.getByLabel('Search products').waitFor({ timeout: 40000 });
  await page.getByLabel('Search products').fill('cola');
  await page.getByRole('cell', { name: /Cola/ }).first().waitFor(T);
  await page.getByLabel('Search products').fill('');
});

console.log('\n== Permissions & forced password change');
let ownerToken, cashierId;
await step('a cashier sees a reduced menu and no write buttons', async () => {
  ownerToken = (await api('/auth/login', { method: 'POST', body: { company_id: companyId, username: 'owner', password: PW } })).access_token;
  const roles = await api('/roles', { token: ownerToken });
  const cashier = roles.find((r) => r.role_key === 'cashier');
  await api('/users', { method: 'POST', token: ownerToken, body: { name: 'Cathy Cashier', username: 'cathy', initial_password: PW, role_ids: [cashier.id] } });
  cashierId = (await api('/users', { token: ownerToken })).items.find((u) => u.username === 'cathy').id;
  await page.getByRole('button', { name: /Erin Owner/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(T);
  await login('cathy', PW);
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
  if (await page.getByRole('link', { name: 'Categories' }).count()) throw new Error('cashier must not see Categories');
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByRole('cell', { name: /Cola/ }).waitFor(T);
  if (await page.getByRole('button', { name: 'New product' }).count()) throw new Error('cashier must not see "New product"');
  await page.getByRole('link', { name: 'Stock & movements' }).click();
  await page.getByRole('heading', { name: 'Inventory' }).waitFor(T);
  if (await page.getByRole('button', { name: 'Adjust stock' }).count()) throw new Error('cashier must not see "Adjust stock"');
  await shot('10-cashier');
});
await step('a manager-reset password forces a change before anything else', async () => {
  await api(`/users/${cashierId}/reset-password`, { method: 'POST', token: ownerToken, body: { new_password: 'Temporary-Password-2026' } });
  // the cashier's session was revoked by the reset: the next call bounces to sign-in
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(T);
  await login('cathy', 'Temporary-Password-2026');
  await page.getByRole('heading', { name: 'Choose a new password' }).waitFor(T);
  await shot('11-forced-change');
  await page.getByLabel('Temporary password').fill('Temporary-Password-2026');
  await page.getByLabel('New password', { exact: true }).fill('short');
  await page.getByLabel('Confirm new password').fill('short');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByText('at least 15 characters').first().waitFor(T);
  await page.getByLabel('New password', { exact: true }).fill('My-Own-Passphrase-2026');
  await page.getByLabel('Confirm new password').fill('My-Own-Passphrase-2026');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
});

console.log('\n== Archive, responsive, dark mode');
await step('owner archives the product and it disappears', async () => {
  await page.getByRole('button', { name: /Cathy Cashier/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await login('owner', PW);
  await page.getByRole('link', { name: 'Products' }).click();
  await page.getByRole('cell', { name: /Cola/ }).first().click();
  await page.getByRole('button', { name: 'Archive product' }).click();
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await page.getByText('Product archived').waitFor(T);
  await page.getByText('No products yet').waitFor(T);
});
await step('phone-sized screen: menu collapses behind a button', async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('link', { name: 'Categories' }).waitFor(T);
  await page.waitForTimeout(400); // let the slide-in animation finish
  await shot('12-mobile');
  await page.getByTestId('menu-backdrop').click({ position: { x: 360, y: 400 } }); // tapping outside closes it
  await page.getByTestId('menu-backdrop').waitFor({ state: 'detached', ...T });
  // left open while the window grows (e.g. maximising): the page must get its full width back
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId('menu-backdrop').waitFor({ state: 'detached', ...T });
  const main = await page.locator('.main').boundingBox();
  if (!main || main.width < 1000) throw new Error(`the page is squeezed to ${main?.width}px after widening the window`);
});
await step('wide screen: the menu button hides and shows the menu, and it is remembered', async () => {
  await page.getByRole('button', { name: 'Hide menu' }).click();
  await page.getByRole('link', { name: 'Categories' }).waitFor({ state: 'hidden', ...T });
  if ((await page.locator('.main').boundingBox()).width < 1270) throw new Error('the page did not take the menu\'s place');
  await page.reload();
  await page.getByRole('button', { name: 'Show menu' }).waitFor(T);
  await page.getByRole('button', { name: 'Show menu' }).click();
  await page.getByRole('link', { name: 'Categories' }).waitFor(T);
});
await step('the menu and the page scroll on their own; the window does not', async () => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'Settings' }).waitFor(T);
  const m = await page.evaluate(() => {
    const content = document.querySelector('.content');
    const side = document.querySelector('.sidebar');
    side.scrollTop = 0; // clicking Settings scrolled the menu down to it
    content.scrollTop = 300;
    return { window: document.scrollingElement.scrollHeight - innerHeight, content: content.scrollHeight - content.clientHeight, contentTop: content.scrollTop, side: side.scrollHeight - side.clientHeight, sideTop: side.scrollTop };
  });
  if (m.window > 1) throw new Error(`the whole window scrolls (${m.window}px)`);
  if (m.content < 100 || m.contentTop !== 300) throw new Error(`the page does not scroll by itself: ${JSON.stringify(m)}`);
  if (m.side < 1 || m.sideTop !== 0) throw new Error(`the menu does not scroll by itself: ${JSON.stringify(m)}`);
  await page.setViewportSize({ width: 1280, height: 800 });
});
await step('dark mode renders', async () => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('link', { name: 'Dashboard' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor(T);
  await shot('13-dark');
  await page.emulateMedia({ colorScheme: 'light' });
});
await step('no unexpected JavaScript errors occurred during the whole run', async () => {
  if (pageErrors.length) throw new Error(pageErrors.slice(0, 3).join(' | '));
});

await browser.close();
preview?.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n${'='.repeat(60)}\n${failed.length ? `${failed.length} FAILED of ${results.length}` : `ALL ${results.length} E2E CHECKS PASSED`}`);
process.exit(failed.length ? 1 : 0);
