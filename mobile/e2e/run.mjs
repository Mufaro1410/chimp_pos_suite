// End-to-end tests for the phone app: the real web build in Chromium at phone size, the real backend,
// and the real camera scanner reading barcodes from fake camera footage.
//   npm run build:web && npm run test:e2e   (backend running; CHIMP_API / CHROMIUM_PATH if needed)
// The backend must send push notifications to this script: start it with EXPO_PUSH_URL=http://127.0.0.1:18765/push
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { createRequire } from 'node:module';
import { eanCheck, eanVideo, qrVideo } from './video.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const API = process.env.CHIMP_API ?? 'http://127.0.0.1:3000';
const PORT = Number(process.env.APP_PORT ?? 8099);
const APP = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH) ? process.env.CHROMIUM_PATH : undefined;
const HERE = new URL('.', import.meta.url).pathname;
const DIST = join(HERE, '../dist');
const SHOTS = join(HERE, 'screens/');
const WASM = join(HERE, '../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
mkdirSync(SHOTS, { recursive: true });
if (!existsSync(join(DIST, 'index.html'))) throw new Error('No web build: run `npm run build:web` first');

const PW = 'CorrectHorseBattery!42';
const sfx = Math.random().toString(16).slice(2, 8);
const T = { timeout: 10000 };
const results = [];
const pageErrors = [];
let page;
let ctx;
// Cutting the phone off from the server (the app itself stays loaded): every request to the API fails
// the way a dropped Wi-Fi does.
const API_ROUTE = new RegExp(`^${API.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);
const goOffline = () => ctx.route(API_ROUTE, (route) => route.abort('internetdisconnected'));
const goOnline = () => ctx.unroute(API_ROUTE);

async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [ok]   ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`  [FAIL] ${name}\n         ${String(e.message ?? e).split('\n').slice(0, 5).join('\n         ')}`);
    try { await page.screenshot({ path: `${SHOTS}FAIL-${name.replace(/\W+/g, '_').slice(0, 50)}.png` }); } catch { /* ignore */ }
  }
}
const section = (t) => console.log(`\n== ${t}`);
const shot = (n) => page.screenshot({ path: `${SHOTS}${n}.png` });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function expectEq(actual, expected, what) {
  if (String(actual) !== String(expected)) throw new Error(`${what}: expected ${expected}, got ${actual}`);
}

async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(`${API}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// ------------------------------------------------------------------ the shop
const reg = await api('/auth/register', { method: 'POST', body: {
  company: { name: `Phone Shop ${sfx}`, default_currency: 'USD' },
  owner: { name: 'Olivia Owner', username: 'owner', email: `o-phone-${sfx}@example.com`, password: PW },
} });
const companyId = reg.company_id;
const token = (await api('/auth/login', { method: 'POST', body: { company_id: companyId, username: 'owner', password: PW } })).access_token;
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const loc = (await api('/locations', { token }))[0].id;
const BREAD_CODE = `600${String(Date.now()).slice(-9)}`;
const BREAD = BREAD_CODE + eanCheck(BREAD_CODE);
async function product(name, price, extra = {}) {
  const p = await api('/products', { method: 'POST', token, body: { name, variant: { name: 'Default', unit_id: each.id, selling_price: price, cost_price: '0.50', ...extra } } });
  const v = (await api(`/products/${p.id ?? p.product.id}/variants`, { token }))[0];
  await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: v.id, movement_type: 'adjustment_in', quantity_delta: '50', idempotency_key: crypto.randomUUID() } });
  return v;
}
const bread = await product('Bread', '1.10', { barcode: BREAD, sku: `BRD-${sfx}` });
const sugar = await product('Sugar', '2.35', { sku: `SUG-${sfx}` });
const oil = await product('Cooking Oil', '4.50', { sku: `OIL-${sfx}` });
await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'P1', name: 'Phone Till' } });
await api('/currencies', { method: 'POST', token, body: { currency_code: 'ZWG', rate: '26.75' } });
async function stockOf(variantId) {
  const r = await api(`/inventory/stock?location_id=${loc}&variant_id=${variantId}`, { token });
  return (Array.isArray(r) ? r : r.items)[0]?.quantity_on_hand;
}

async function completedSales() {
  const r = await api('/sales?status=completed&limit=5', { token });
  return Array.isArray(r) ? r : r.items;
}


// ------------------------------------------------------------------ a pretend Bluetooth printer and push service
/** Reads ESC/POS back like a printer: the text lines, whether the drawer opened, how many images. */
function escposText(bytes) {
  const lines = [];
  let cur = '', drawer = false, images = 0;
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    if (b === 0x1b) {
      const c = bytes[i + 1];
      if (c === 0x40) i += 2;
      else if (c === 0x70) { drawer = true; i += 5; }
      else i += 3; // ESC a / E / d n
    } else if (b === 0x1d) {
      const c = bytes[i + 1];
      if (c === 0x76) { const w = bytes[i + 4] | (bytes[i + 5] << 8), h = bytes[i + 6] | (bytes[i + 7] << 8); images++; i += 8 + w * h; }
      else if (c === 0x56) i += 4;
      else i += 3; // GS ! n
    } else if (b === 0x0a) { lines.push(cur); cur = ''; i++; }
    else { cur += String.fromCharCode(b); i++; }
  }
  if (cur) lines.push(cur);
  return { lines, text: lines.join('\n'), drawer, images };
}
const PRINTER = { id: 'AA:BB:CC:01', name: 'MTP-II', rssi: -60, characteristics: [
  { service: '000018f0-0000-1000-8000-00805f9b34fb', characteristic: '00002af1-0000-1000-8000-00805f9b34fb', properties: { Write: 'Write', WriteWithoutResponse: 'WriteWithoutResponse' } },
] };
const SPEAKER = { id: 'AA:BB:CC:02', name: 'JBL Flip 5', rssi: -40, characteristics: [
  { service: '180f', characteristic: '2a19', properties: { Read: 'Read', Notify: 'Notify' } },
] };
const installPrinter = () => page.evaluate(([devices]) => { window.__CHIMPPOS_FAKE_BLE__ = { devices, printed: [] }; }, [[PRINTER, SPEAKER]]);
const printedCount = () => page.evaluate(() => window.__CHIMPPOS_FAKE_BLE__.printed.length);
const printedJob = async (i) => escposText(await page.evaluate((n) => window.__CHIMPPOS_FAKE_BLE__.printed.at(n).bytes, i));

// Expo's push service, as the server sees it (start the server with EXPO_PUSH_URL=http://127.0.0.1:18765/push)
const PUSH_TOKEN = `ExponentPushToken[e2e${sfx}phone0000]`;
const pushed = [];
const pushServer = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const msgs = [].concat(JSON.parse(body || '[]'));
    for (const m of msgs) if (m.to === PUSH_TOKEN) pushed.push(m);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: msgs.map(() => ({ status: 'ok', id: crypto.randomUUID() })) }));
  });
});
await new Promise((r) => pushServer.listen(18765, '127.0.0.1', r));

// ------------------------------------------------------------------ serve the web build
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png', '.ttf': 'font/ttf', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
  let file = join(DIST, url);
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const qrFile = join(SHOTS, 'connect-qr.y4m');
const eanFile = join(SHOTS, 'bread-ean.y4m');
qrVideo(qrFile, `chimppos://connect?server=${encodeURIComponent(API)}&company=${companyId}`);
eanVideo(eanFile, BREAD);

async function phone(video, preset) {
  const browser = await chromium.launch({
    ...(CHROME ? { executablePath: CHROME } : {}),
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  // the suites run at the old, faster pace so a dropped connection shows within seconds (see core timing.ts)
  await context.addInitScript(() => { window.__CHIMPPOS_TIMING__ = { engineTick: 15_000, catalogRefresh: 60_000, serverCheckWhenIdle: 0 }; });
  await context.grantPermissions(['camera'], { origin: APP });
  // The web barcode reader fetches its decoder from a CDN; serve the installed copy instead.
  await context.route(/zxing_reader\.wasm/, (route) => route.fulfill({ path: WASM, contentType: 'application/wasm' }));
  if (preset) {
    await context.addInitScript(([cfg]) => {
      if (!localStorage.getItem('chimppos.mobile.config.v1')) localStorage.setItem('chimppos.mobile.config.v1', cfg);
    }, [JSON.stringify(preset)]);
  }
  // record what gets printed (the receipt prints from a hidden frame)
  await context.addInitScript(() => {
    window.print = () => { const top = window.top; top.__printed = [...(top.__printed ?? []), document.body?.innerText ?? '']; };
  });
  page = await context.newPage();
  ctx = context;
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => pageErrors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|status of 4\d\d/.test(m.text())) pageErrors.push(`console.error: ${m.text()}`); });
  return browser;
}

const button = (name) => page.getByRole('button', { name, exact: true });
const total = () => page.getByTestId('cart-total');

// ================================================================== connect (camera reads the desktop's QR)
let browser = await phone(qrFile);
section('Connecting a phone');
await step('first run asks which server and shop to connect to', async () => {
  await page.goto(APP);
  await page.getByRole('heading', { name: 'Connect to your shop' }).waitFor(T);
  await shot('M01-connect');
});
await step('an unreachable server is reported clearly', async () => {
  expectEq(await page.getByLabel('Server address').inputValue(), 'https://app.chimppos.com', 'a new install starts with the hosted server');
  await page.getByLabel('Server address').fill('127.0.0.1:9');
  await page.getByLabel('Shop ID').fill(companyId);
  await button('Connect').click();
  await page.getByText(/Cannot reach the server at that address/).waitFor(T);
});
await step('“localhost” is explained: it means the phone itself', async () => {
  await page.getByLabel('Server address').fill('localhost:9');
  await button('Connect').click();
  await page.getByText(/means this phone itself/).waitFor(T);
});
await step('a mistyped shop ID is caught before connecting', async () => {
  await page.getByLabel('Server address').fill(API);
  await page.getByLabel('Shop ID').fill('1234');
  await button('Connect').click();
  await page.getByText(/The shop ID is the long code/).waitFor(T);
});
await step('scanning the connect code with the camera connects the phone', async () => {
  await button('Scan connect code').click();
  await page.getByRole('heading', { name: 'Scan the connect code' }).waitFor(T);
  await page.getByRole('heading', { name: 'Sign in' }).waitFor({ timeout: 20000 });
  await page.getByText(`Server ${API}`).waitFor(T);
  await shot('M02-signin');
});
await step('the connection is remembered after the app restarts', async () => {
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(T);
});
await browser.close();

// ================================================================== selling (camera reads a product barcode)
browser = await phone(eanFile, { baseUrl: API, companyId, deviceLabel: 'e2e phone', registerId: null, locationId: null });
section('Signing in');
await step('a wrong password is refused', async () => {
  await page.goto(APP);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('not-the-password');
  await button('Sign in').click();
  await page.getByText('Wrong username or password.').waitFor(T);
});
await step('signs in to the till; the session survives a restart', async () => {
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PW);
  await button('Sign in').click();
  // an owner starts on the Overview tab
  await page.getByRole('tab', { name: 'Overview', selected: true }).waitFor(T);
  await page.getByRole('tab', { name: 'Sell' }).click();
  await page.getByText('The cart is empty').waitFor(T);
  await page.getByTestId('shift-status').getByText('No register').waitFor(T);
  await page.reload();
  await page.getByRole('tab', { name: 'Sell' }).click();
  await page.getByText('The cart is empty').waitFor(T);
  await shot('M03-till-empty');
});

section('Building a sale');
await step('search and tap a product to add it', async () => {
  await page.getByRole('textbox', { name: 'Find a product' }).fill('brea');
  await page.getByRole('button', { name: 'Add Bread Default' }).click();
  await total().getByText('$1.10').waitFor(T);
  await page.getByTestId('cart-line').getByText('Bread').waitFor(T);
});
await step('a typed SKU plus Enter adds that product straight away', async () => {
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('textbox', { name: 'Find a product' }).press('Enter');
  await total().getByText('$3.45').waitFor(T);
  expectEq(await page.getByRole('textbox', { name: 'Find a product' }).inputValue(), '', 'search box after adding');
});
await step('plus and minus change the quantity; minus at one removes the line', async () => {
  await button('One more Bread').click();
  await total().getByText('$4.55').waitFor(T);
  await button('One less Sugar').click();
  await total().getByText('$2.20').waitFor(T);
  expectEq(await page.getByTestId('cart-line').count(), 1, 'lines');
});
await step('a fraction of a whole-unit product is refused and Charge is disabled', async () => {
  await page.getByLabel('Quantity of Bread').fill('1.5');
  await page.getByText(/Whole numbers only/).waitFor(T);
  if (!(await button('Charge').isDisabled())) throw new Error('Charge should be disabled');
  await page.getByLabel('Quantity of Bread').fill('2');
  await total().getByText('$2.20').waitFor(T);
});

section('Camera scanning');
await step('the camera reads a barcode and adds the product', async () => {
  await button('Scan barcodes').click();
  await page.getByRole('heading', { name: 'Scan products' }).waitFor(T);
  await page.getByTestId('scan-feedback').getByText(/Added Bread\. 3 items, (US)?\$3\.30/).waitFor({ timeout: 20000 });
  await shot('M04-scanning');
});
await step('a barcode held in view is added once, not over and over', async () => {
  await wait(4000);
  await page.getByTestId('scan-feedback').getByText(/3 items, (US)?\$3\.30/).waitFor(T);
});
await step('an unknown code typed into the scanner is reported', async () => {
  await page.getByLabel('Or type the code').fill('0000000000000');
  await button('Enter code').click();
  await page.getByTestId('scan-feedback').getByText('No product has the code “0000000000000”.').waitFor(T);
  await button('Close scanner').click();
  await total().getByText('$3.30').waitFor(T);
  expectEq(await page.getByLabel('Quantity of Bread').inputValue(), '3', 'bread quantity');
});

section('Card sale without a register');
let firstSale;
await step('cash needs an open shift; card works without one', async () => {
  await button('Charge').click();
  await page.getByTestId('pay-total').getByText('$3.30').waitFor(T);
  if ((await button('Card').getAttribute('aria-pressed')) !== 'true') throw new Error('card should be preselected when no shift is open');
  await button('Cash').click();
  await page.getByText(/This phone has no register/).waitFor(T);
  await button('Complete sale').click();
  await page.getByTestId('pay-error').getByText(/No shift is open/).waitFor(T);
  await button('Card').click();
  await page.getByLabel('Reference').fill('APP123');
  await shot('M05-pay-card');
  await button('Complete sale').click();
  await page.getByRole('heading', { name: /Sale #\d+ complete/ }).waitFor(T);
  const r = page.getByTestId('receipt');
  await r.getByText(/3 × (US)?\$1\.10/).waitFor(T);
  await r.getByText('Card').waitFor(T);
  await r.getByText('Served by Olivia Owner').waitFor(T);
  firstSale = (await completedSales())[0];
  expectEq(firstSale.total_amount.replace(/0+$/, '').replace(/\.$/, ''), '3.3', 'sale total on the server');
  expectEq(firstSale.payments[0].reference, 'APP123', 'payment reference');
  await shot('M06-done');
});
await step('Print sends just the receipt to the printer', async () => {
  await button('Print').click();
  await page.waitForFunction(() => (window.__printed ?? []).length > 0, null, T);
  const printed = await page.evaluate(() => window.__printed[0]);
  if (!/TOTAL/.test(printed) || !/3 × (US)?\$1\.10/.test(printed) || /New sale/.test(printed)) throw new Error(`unexpected printout: ${printed.slice(0, 200)}`);
  await button('New sale').click();
  await page.getByText('The cart is empty').waitFor(T);
});

section('Register, shift and ZiG cash');
await step('choose this phone’s register and open the shift with USD and ZiG floats', async () => {
  await button('Settings').click();
  await page.getByRole('button', { name: /^Phone Till/ }).click();
  await page.getByLabel('Opening float (USD)').fill('20');
  await page.getByLabel('Opening float (ZWG)').fill('500');
  await button('Open shift').click();
  await page.getByTestId('shift-open').waitFor(T);
  await shot('M07-settings');
  await button('Back').click();
  await page.getByTestId('shift-status').getByText('Phone Till open').waitFor(T);
});
await step('switching to ZiG converts prices at the rate (4.50 × 26.75 = 120.38)', async () => {
  await button('ZWG').click();
  await page.getByTestId('sale-rate').getByText('1 USD = 26.75 ZWG').waitFor(T);
  await page.getByRole('textbox', { name: 'Find a product' }).fill('oil');
  await page.getByRole('button', { name: 'Add Cooking Oil Default' }).getByText('ZWG 120.38').waitFor(T);
  await page.getByRole('button', { name: 'Add Cooking Oil Default' }).click();
  await button('One more Cooking Oil').click();
  await total().getByText('ZWG 240.76').waitFor(T);
  await button('USD').click();
  await total().getByText('$9.00').waitFor(T);
  await button('ZWG').click();
  await total().getByText('ZWG 240.76').waitFor(T);
});
await step('ZiG cash with change; the receipt shows the rate', async () => {
  await button('Charge').click();
  if ((await button('Cash').getAttribute('aria-pressed')) !== 'true') throw new Error('cash should be preselected with an open shift');
  await button('Cash given 250.00').click();
  await page.getByTestId('pay-change').getByText('ZWG 9.24').waitFor(T);
  await page.getByRole('textbox', { name: 'Cash given' }).fill('300');
  await page.getByTestId('pay-change').getByText('ZWG 59.24').waitFor(T);
  await button('Complete sale').click();
  await page.getByTestId('change-due').getByText('ZWG 59.24').waitFor(T);
  await page.getByTestId('receipt').getByText('1 USD = 26.75 ZWG').waitFor(T);
  await shot('M08-zig-receipt');
  await button('New sale').click();
});
await step('a new rate set while paying is caught: re-priced, then paid at the new rate', async () => {
  await button('ZWG').click();
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('textbox', { name: 'Find a product' }).press('Enter');
  await total().getByText('ZWG 62.86').waitFor(T);
  await button('Charge').click();
  await page.getByTestId('pay-total').getByText('ZWG 62.86').waitFor(T);
  await api('/currencies/ZWG/rates', { method: 'POST', token, body: { rate: '27', notes: 'e2e' } });
  await button('Complete sale').click();
  await page.getByTestId('pay-error').getByText(/exchange rate/).waitFor(T);
  await page.getByTestId('pay-total').getByText('ZWG 63.45').waitFor(T);
  await button('Complete sale').click();
  await page.getByRole('heading', { name: /Sale #\d+ complete/ }).waitFor(T);
  const s = (await completedSales())[0];
  expectEq(Number(s.exchange_rate), 27, 'sale rate');
  expectEq(Number(s.total_amount), 63.45, 'sale total');
  await button('New sale').click();
});
await step('the server agrees: stock went down and the ZiG cash is in the drawer', async () => {
  expectEq(Number(await stockOf(bread.id)), 47, 'bread stock');
  expectEq(Number(await stockOf(oil.id)), 48, 'oil stock');
  expectEq(Number(await stockOf(sugar.id)), 49, 'sugar stock');
  const regs = await api('/cash-registers', { token });
  const session = await api(`/cash-registers/${regs[0].id}/sessions/open`, { token });
  const summary = await api(`/cash-sessions/${session.id}/summary`, { token });
  const zig = (summary.currencies ?? []).find((c) => c.currency_code === 'ZWG');
  if (!zig) throw new Error(`no ZWG in summary: ${JSON.stringify(summary).slice(0, 300)}`);
  expectEq(Number(zig.calculated_expected_cash).toFixed(2), (500 + 240.76 + 63.45).toFixed(2), 'ZiG expected in the drawer');
});

section('Customers, price changes and parked sales');
const tendai = await api('/customers', { method: 'POST', token, body: { name: 'Tendai Moyo', phone: '0772 000 111' } });
await api(`/customers/${tendai.id}/credit-policy`, { method: 'PATCH', token, body: { expected_version: tendai.version, credit_enabled: true, credit_limit: '100', payment_terms_days: 30 } });
await step('park a sale to serve someone else, then resume it', async () => {
  await button('USD').click();
  await page.getByRole('textbox', { name: 'Find a product' }).fill('brea');
  await page.getByRole('button', { name: 'Add Bread Default' }).click();
  await button('One more Bread').click();
  await button('Park sale').click();
  await page.getByText(/Sale parked as #\d+/).waitFor(T);
  await page.getByText('The cart is empty').waitFor(T);
  await button('Parked sales').click();
  await page.getByTestId('parked-sale').first().waitFor(T);
  await shot('M23-parked');
  await page.getByRole('button', { name: /^Resume sale \d+$/ }).first().click();
  await page.getByText(/Resumed sale #\d+/).waitFor(T);
  expectEq(await page.getByLabel('Quantity of Bread').inputValue(), '2', 'bread quantity after resuming');
});
await step('lower the price and give a discount on a line', async () => {
  await button('Edit Bread').click();
  await page.getByLabel('Price each').fill('1.50');
  await page.getByText(/Up to the list price/).waitFor(T);
  await page.getByLabel('Price each').fill('1.00');
  await page.getByLabel('Discount on this line').fill('0.50');
  await page.getByTestId('line-total').getByText(/1\.50/).waitFor(T);
  await shot('M24-line-edit');
  await button('Save').click();
  await page.getByTestId('line-changed').getByText(/1\.00 each \(was (US)?\$1\.10\) · (US)?\$0\.50 off/).waitFor(T);
  await total().getByText(/1\.50/).waitFor(T);
});
await step('a walk-in cannot buy on account; a credit customer can', async () => {
  await button('Charge').click();
  expectEq(await button('On account').count(), 0, 'on account for a walk-in');
  await button('Back').click();
  await button('Choose customer').click();
  await page.getByLabel('Find a customer').fill('tendai');
  await page.getByRole('button', { name: 'Choose Tendai Moyo' }).click();
  await page.getByTestId('sale-customer').getByText('Tendai Moyo').waitFor(T);
  await button('Charge').click();
  await button('On account').click();
  await page.getByTestId('pay-account').getByText(/goes on Tendai Moyo’s account/).waitFor(T);
  await button('Complete sale').click();
  await page.getByRole('heading', { name: /Sale #\d+ complete/ }).waitFor(T);
  const r = page.getByTestId('receipt');
  await r.getByText('Customer: Tendai Moyo').waitFor(T);
  await r.getByText('On account').waitFor(T);
  await shot('M25-on-account');
  const acct = await api(`/customers/${tendai.id}/account`, { token });
  expectEq(Number(acct.balance).toFixed(2), '1.50', 'Tendai owes 1.50');
  const sale = (await completedSales())[0];
  expectEq(sale.customer_id, tendai.id, 'the sale is Tendai’s');
  expectEq(Number(sale.discount_total).toFixed(2), '0.50', 'the discount is recorded');
  await button('New sale').click();
  await page.getByTestId('sale-customer').getByText('Walk-in customer').waitFor(T);
});

section('Sales history, returns and voids');
await step('the Sales tab lists sales; a return is recorded and refunded', async () => {
  await page.getByRole('tab', { name: 'Sales' }).click();
  await page.getByRole('heading', { name: 'Sales' }).waitFor(T);
  await page.getByLabel('Find a sale').fill(String(firstSale.sale_number));
  await page.getByRole('button', { name: `Sale ${firstSale.sale_number}` }).click();
  await page.getByRole('heading', { name: `Sale #${firstSale.sale_number}` }).waitFor(T);
  await button('Return items').click();
  await page.getByLabel('Returned Bread').fill('5');
  await page.getByLabel('Reason').fill('Stale loaf');
  await button('Record return').click();
  await page.getByText(/Only 3 of Bread can still be returned/).waitFor(T);
  await page.getByLabel('Returned Bread').fill('1');
  await button('Record return').click();
  await page.getByTestId('return-recorded').getByText(/Refund due: (US)?\$1\.10/).waitFor(T);
  await button('Card').click();
  await shot('M26-refund');
  await button('Pay refund').click();
  await page.getByTestId('sale-notice').getByText(/Refunded (US)?\$1\.10 by card/).waitFor(T);
  await page.getByTestId('sale-return').getByText(/1 × Bread/).waitFor(T);
  const refunds = await api(`/sales/${firstSale.id}/refunds`, { token });
  expectEq(refunds.length, 1, 'one refund on the server');
  expectEq(Number(refunds[0].amount).toFixed(2), '1.10', 'refund amount');
  // a sale with returns cannot be voided whole
  expectEq(await button('Void sale').count(), 0, 'void button after a return');
  await button('Back').click();
});
await step('a sale is voided with a reason: refunded and gone from the list', async () => {
  const dr = await api('/sales', { method: 'POST', token, body: { location_id: loc, items: [{ variant_id: sugar.id, quantity: '1', unit_price: '2.35' }] } });
  const sold = await api(`/sales/${dr.id}/checkout`, { method: 'POST', token, body: { expected_version: dr.version, idempotency_key: crypto.randomUUID(), payments: [{ payment_method: 'card', amount: dr.total_amount, tendered_amount: dr.total_amount }] } });
  // coming back to the tab refreshes the list
  await page.getByRole('tab', { name: 'Sell' }).click();
  await page.getByRole('tab', { name: 'Sales' }).click();
  await page.getByLabel('Find a sale').fill('');
  await page.getByRole('button', { name: `Sale ${sold.sale_number}` }).click();
  await button('Void sale').click();
  await button('Void and refund').click();
  await page.getByText('Give a reason for voiding.').waitFor(T);
  await page.getByLabel('Reason').fill('Rung up twice');
  await button('Void and refund').click();
  await page.getByTestId('sale-voided').getByText(/Rung up twice/).waitFor(T);
  await shot('M27-voided');
  const v = await api(`/sales/${sold.id}/void`, { token });
  expectEq(v.reason, 'Rung up twice', 'void on the server');
  await button('Back').click();
  await page.getByLabel('Find a sale').fill(String(sold.sale_number));
  await page.getByText(new RegExp(`No sale #${sold.sale_number}`)).waitFor(T);
  await page.getByLabel('Find a sale').fill('');
  await page.getByRole('tab', { name: 'Sell' }).click();
});

section('Fiscal receipt');
await step('with the fiscal simulator on, the phone receipt carries the verification code and QR', async () => {
  const st = await api('/tax/settings', { token });
  await api('/tax/settings', { method: 'PUT', token, body: { expected_version: st.version, vat_registered: true, tin: '2000123456', vat_number: '220012345', prices_include_tax: true } });
  await api('/fiscal/devices/simulation', { method: 'POST', token });
  // the till learns the new VAT setup at the next sign-in
  await button('Settings').click();
  await button('Sign out').click();
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PW);
  await button('Sign in').click();
  await page.getByRole('tab', { name: 'Sell' }).click();
  await button('USD').click();
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('textbox', { name: 'Find a product' }).press('Enter');
  await page.getByTestId('cart-vat').getByText('Includes VAT').waitFor(T);
  await button('Charge').click();
  await button('Card').click();
  await button('Complete sale').click();
  const r = page.getByTestId('receipt');
  await r.getByText('*** SIMULATION ***').first().waitFor(T);
  await r.getByTestId('verification-code').waitFor(T);
  await r.getByRole('img', { name: 'Receipt QR code' }).waitFor(T);
  await shot('M09-fiscal-receipt');
  await button('New sale').click();
});

section('Stock tab: look up, count, receive, transfer');
const store = (await api('/locations', { method: 'POST', token, body: { name: 'Storeroom', code: 'STORE', location_type: 'warehouse' } })).id;
async function stockAt(location, variantId) {
  const r = await api(`/inventory/stock?location_id=${location}&variant_id=${variantId}`, { token });
  return Number((Array.isArray(r) ? r : r.items)[0]?.quantity_on_hand ?? 0);
}
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: store, variant_id: sugar.id, movement_type: 'adjustment_in', quantity_delta: '20', idempotency_key: crypto.randomUUID() } });
const supplier = await api('/suppliers', { method: 'POST', token, body: { name: 'Acme Wholesale', payment_terms_days: 30 } });
const po = await api('/purchases', { method: 'POST', token, body: { supplier_id: supplier.id, items: [{ variant_id: bread.id, ordered_quantity: '6', unit_cost: '0.60' }, { variant_id: oil.id, ordered_quantity: '4', unit_cost: '3.00' }] } });
await api(`/purchases/${po.id}/submit`, { method: 'POST', token });
const incoming = await api('/inventory/transfers', { method: 'POST', token, body: { from_location_id: store, to_location_id: loc, items: [{ variant_id: sugar.id, quantity: '5' }], idempotency_key: crypto.randomUUID(), notes: 'Restock' } });
const breadBefore = await stockAt(loc, bread.id);

await step('the Stock tab shows what is waiting: one delivery and one transfer', async () => {
  await page.getByRole('tab', { name: 'Stock' }).click();
  await page.getByRole('heading', { name: 'Stock' }).waitFor(T);
  await page.getByRole('radiogroup', { name: 'Working at' }).getByRole('button', { name: 'Main Store' }).waitFor(T);
  await page.getByRole('button', { name: 'Receive a delivery' }).getByLabel('1 waiting').waitFor(T);
  await page.getByRole('button', { name: 'Transfers' }).getByLabel('1 waiting').waitFor(T);
  await shot('M10-stock-home');
});
await step('look up: the camera reads a barcode and shows price and stock at every location', async () => {
  await button('Look up an item').click();
  await button('Scan barcodes').click();
  await page.getByRole('heading', { name: 'Look up an item' }).waitFor(T);
  await page.getByTestId('lookup-name').getByText('Bread').waitFor({ timeout: 20000 });
  await page.getByTestId('lookup-stock').getByText(new RegExp(`^${breadBefore} ${each.code}$`)).first().waitFor(T);
  await page.getByTestId('lookup-price').getByText(/1\.10/).waitFor(T);
  await shot('M11-lookup');
  await button('Back').click();
});
let counted;
await step('count: the camera counts bread once while it stays in view; typed counts work too', async () => {
  await button('Count stock').click();
  await page.getByText('Nothing counted yet').waitFor(T);
  await button('Scan barcodes').click();
  await page.getByTestId('scan-feedback').getByText('Bread: 1 counted').waitFor({ timeout: 20000 });
  await wait(3000);
  await page.getByTestId('scan-feedback').getByText('Bread: 1 counted').waitFor(T);
  await button('Close scanner').click();
  counted = breadBefore - 2;
  await page.getByLabel('Counted Bread').fill(String(counted));
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('button', { name: 'Choose Sugar Default' }).click();
  const sugarHere = await stockAt(loc, sugar.id);
  await page.getByLabel('Counted Sugar').fill(String(sugarHere));
  await page.getByText('Saved on this phone until you post it.').waitFor(T);
  await shot('M12-counting');
});
await step('an unfinished count survives closing the app', async () => {
  await page.reload();
  await page.getByRole('tab', { name: 'Stock' }).click();
  await button('Count stock').click();
  expectEq(await page.getByLabel('Counted Bread').inputValue(), String(counted), 'bread count after restart');
  expectEq(await page.getByTestId('count-line').count(), 2, 'lines after restart');
});
await step('review shows the difference; posting keeps a sale made during the count', async () => {
  await button('Review count').click();
  await page.getByTestId('count-review-summary').getByText(/1 of 2 products differ/).waitFor(T);
  await page.getByTestId('count-review-line').first().getByText('-2').waitFor(T);
  await shot('M13-count-review');
  // a loaf is sold at the till while the count is being checked
  await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: bread.id, movement_type: 'adjustment_out', quantity_delta: '-1', idempotency_key: crypto.randomUUID() } });
  await button('Post count').click();
  await page.getByTestId('count-posted').getByText(/2 products counted at Main Store\. 1 differed/).waitFor(T);
  expectEq(await stockAt(loc, bread.id), breadBefore - 1 - 2, 'bread after the count (sale kept, 2 missing)');
  const counts = await api('/inventory/counts', { token });
  expectEq(counts[0].items_with_variance, 1, 'count on the server');
  await button('Back to stock').click();
});
await step('discarding a count asks first', async () => {
  await button('Count stock').click();
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('button', { name: 'Choose Sugar Default' }).click();
  await button('Discard count').click();
  await page.getByText(/Throw away this count of 1 product/).waitFor(T);
  await button('Keep counting').click();
  expectEq(await page.getByTestId('count-line').count(), 1, 'lines kept');
  await button('Discard count').click();
  await button('Throw away').click();
  await page.getByText('Nothing counted yet').waitFor(T);
  await button('Back').click();
});
await step('receive a delivery: scan, type, and post a part delivery', async () => {
  await button('Receive a delivery').click();
  await page.getByRole('button', { name: /Order \d+ from Acme Wholesale/ }).click();
  await button('Scan items').click();
  await page.getByTestId('scan-feedback').getByText('Bread: 1 of 6').waitFor({ timeout: 20000 });
  await button('Close scanner').click();
  await page.getByLabel('Received Bread').fill('6');
  await page.getByLabel('Received Cooking Oil').fill('5');
  await page.getByText('Enter 0 to 4.').waitFor(T);
  if (!(await button('Receive delivery').isDisabled())) throw new Error('more than ordered should block receiving');
  await page.getByLabel('Received Cooking Oil').fill('0');
  await page.getByTestId('receive-short').getByText('1 line short').waitFor(T);
  await shot('M14-receive');
  await button('Receive delivery').click();
  await page.getByTestId('receipt-done').getByText(/Received into Main Store: 6 Bread/).waitFor(T);
  const after = await api(`/purchases/${po.id}`, { token });
  expectEq(after.status, 'partially_received', 'order status');
  expectEq(await stockAt(loc, bread.id), breadBefore - 3 + 6, 'bread after the delivery');
  await button('Done').click();
  await page.getByRole('button', { name: /Order \d+ from Acme Wholesale/ }).getByText('PART RECEIVED').waitFor(T);
  await button('Back').click();
});
await step('receive a transfer with a shortfall', async () => {
  const sugarHere = await stockAt(loc, sugar.id);
  await page.getByRole('button', { name: 'Transfers' }).click();
  await page.getByRole('button', { name: `Receive transfer ${incoming.transfer_number}` }).click();
  await page.getByLabel('Received Sugar').fill('4');
  await button('Receive transfer').click();
  await page.getByTestId('transfer-received').getByText(/1 short/).waitFor(T);
  expectEq(await stockAt(loc, sugar.id), sugarHere + 4, 'sugar after receiving');
  expectEq((await api(`/inventory/transfers/${incoming.id}`, { token })).status, 'received', 'transfer status');
  await button('Done').click();
  await page.getByText('Nothing on its way here.').waitFor(T);
});
await step('send stock: availability is checked, then moved in one step', async () => {
  const oilHere = await stockAt(loc, oil.id);
  await button('Send stock').click();
  await page.getByRole('radiogroup', { name: 'Send to' }).getByRole('button', { name: 'Storeroom', pressed: true }).waitFor(T);
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`OIL-${sfx}`);
  await page.getByRole('button', { name: 'Choose Cooking Oil Default' }).click();
  await page.getByLabel('Quantity Cooking Oil').fill(String(oilHere + 1));
  await page.getByText(`Only ${oilHere} here.`).waitFor(T);
  await page.getByLabel('Quantity Cooking Oil').fill('2');
  await page.getByLabel('Receive it now').click();
  await shot('M15-send');
  await button('Send transfer').click();
  await page.getByTestId('transfer-sent').getByText('Moved to Storeroom.').waitFor(T);
  expectEq(await stockAt(loc, oil.id), oilHere - 2, 'oil left the shop');
  expectEq(await stockAt(store, oil.id), 2, 'oil arrived in the storeroom');
  await button('Done').click();
  await button('Back').click();
  await page.getByRole('tab', { name: 'Sell' }).click();
  await page.getByText('The cart is empty').waitFor(T);
});

section('Offline selling');
// Settings → the "send now" button (its words depend on whether the phone thinks it is online)
const syncNow = () => page.getByRole('button', { name: /^(Send and update now|Try to connect now)$/ }).click();
let offlineBefore;
await step('the phone keeps a copy of the products for offline selling', async () => {
  await page.getByRole('tab', { name: 'Sell' }).click();
  await button('Settings').click();
  await page.getByTestId('offline-copy').getByText(/\d+ products on this phone, updated/).waitFor({ timeout: 30000 });
  await page.getByTestId('offline-status-line').getByText('Online · nothing waiting').waitFor(T);
  await button('Back').click();
  offlineBefore = { bread: await stockOf(bread.id), sales: (await api('/sales?status=completed&limit=100', { token })).length };
});
let regSession;
await step('when the server cannot be reached, the till sells from the copy: scan, search, cash with change', async () => {
  // the shift must be open (it was, on Phone Till) before the connection goes
  const regs = await api('/cash-registers', { token });
  regSession = await api(`/cash-registers/${regs[0].id}/sessions/open`, { token });
  await goOffline();
  await page.getByRole('textbox', { name: 'Find a product' }).fill('brea');
  await page.getByTestId('offline-banner').getByText(/Offline: selling from the copy on this phone/).waitFor({ timeout: 20000 });
  await page.getByTestId('offline-status').getByText('Offline').waitFor(T);
  await page.getByRole('button', { name: 'Add Bread Default' }).click();
  await button('Scan barcodes').click();
  await page.getByTestId('scan-feedback').getByText(/Added Bread\. 2 items/).waitFor({ timeout: 20000 });
  await button('Close scanner').click();
  await total().getByText(/2\.20/).waitFor(T);
  if (!(await button('ZWG').isDisabled())) throw new Error('ZiG should be off while offline');
  await shot('M19-offline-till');
  await button('Charge').click();
  await page.getByTestId('pay-offline').waitFor(T);
  await button('Cash given 5.00').click();
  await button('Complete sale').click();
  await page.getByTestId('offline-saved').waitFor(T);
  await page.getByTestId('change-due').getByText(/2\.80/).waitFor(T);
  await page.getByTestId('receipt').getByText('RECORDED OFFLINE').waitFor(T);
  await page.getByTestId('offline-number').getByText(/^Receipt [A-Z0-9]{3}-0001$/).waitFor(T);
  await shot('M20-offline-receipt');
  await button('New sale').click();
});
await step('a second offline sale (card); the app restarts without a connection and carries on', async () => {
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('textbox', { name: 'Find a product' }).press('Enter');
  await total().getByText(/2\.35/).waitFor(T);
  await button('Charge').click();
  await button('Card').click();
  await button('Complete sale').click();
  await page.getByTestId('offline-saved').waitFor(T);
  await button('New sale').click();
  await page.reload();
  await page.getByRole('tab', { name: 'Sell' }).click();
  await page.getByTestId('offline-status').getByText('Offline · 2').waitFor({ timeout: 20000 });
  await page.getByText('The cart is empty').waitFor(T);
  await button('Settings').click();
  await page.getByTestId('offline-status-line').getByText('Offline · 2 sales waiting to be sent').waitFor(T);
  await page.getByText(/2 sales made offline are still on this phone/).waitFor(T);
  await page.getByTestId('shift-offline').getByText(/Phone Till was open when last checked/).waitFor(T);
  await shot('M21-offline-settings');
  await button('Back').click();
  expectEq((await api('/sales?status=completed&limit=100', { token })).length, offlineBefore.sales, 'nothing reached the server yet');
});
await step('back online, the sales are sent and recorded on the server, at the time they were made', async () => {
  await wait(3000);
  const reconnectedAt = Date.now();
  await goOnline();
  await button('Settings').click();
  await syncNow();
  await page.getByTestId('offline-status-line').getByText(/^Online.*nothing waiting/).waitFor({ timeout: 30000 });
  await button('Back').click();
  const sales = await api('/sales?status=completed&limit=100', { token });
  expectEq(sales.length, offlineBefore.sales + 2, 'two more sales on the server');
  const offlineSales = sales.filter((x) => /Sold offline: receipt/.test(x.notes ?? ''));
  expectEq(offlineSales.length, 2, 'marked as sold offline');
  const cashSale = offlineSales.find((x) => x.payments[0].payment_method === 'cash');
  expectEq(Number(cashSale.total_amount).toFixed(2), '2.20', 'cash sale total');
  expectEq(Number(cashSale.payments[0].change_given).toFixed(2), '2.80', 'change recorded');
  for (const x of offlineSales) {
    if (new Date(x.completed_at).getTime() > reconnectedAt) throw new Error(`sale ${x.sale_number} has the sync time ${x.completed_at}, not the time it was made`);
  }
  expectEq(Number(await stockOf(bread.id)), Number(offlineBefore.bread) - 2, 'bread stock went down');
  const summary = await api(`/cash-sessions/${regSession.id}/summary`, { token });
  if (Number(summary.cash_sales) < 2.2) throw new Error(`cash sale not in the shift: ${summary.cash_sales}`);
});
await step('a sale the server cannot accept is kept for a manager, not lost', async () => {
  await goOffline();
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`OIL-${sfx}`);
  await page.getByRole('textbox', { name: 'Find a product' }).press('Enter');
  await page.getByTestId('offline-status').waitFor({ timeout: 20000 });
  await page.getByLabel('Quantity of Cooking Oil').fill('999');
  await button('Charge').click();
  await button('Card').click();
  await button('Complete sale').click();
  await page.getByTestId('offline-saved').waitFor(T);
  await button('New sale').click();
  await goOnline();
  await button('Settings').click();
  await syncNow();
  await page.getByTestId('offline-rejected').getByText(/Not enough|stock/i).first().waitFor({ timeout: 30000 });
  const ops = await api('/sync/operations?status=rejected', { token });
  const list = Array.isArray(ops) ? ops : ops.items;
  expectEq(list.length, 1, 'one rejected operation on the server for a manager');
  expectEq(list[0].error_code, 'INSUFFICIENT_STOCK', 'its reason');
  await shot('M22-offline-rejected');
  await button('Clear these from this phone').click();
  await page.getByTestId('offline-rejected').waitFor({ state: 'detached', timeout: 5000 });
  await button('Back').click();
});
await step('the connection drops during payment: saved on the phone, sent later, never charged twice', async () => {
  const drafts = async () => { const r = await api('/sales?status=draft&limit=100', { token }); return (Array.isArray(r) ? r : r.items).length; };
  const draftsBefore = await drafts();
  const salesBefore = (await api('/sales?status=completed&limit=100', { token })).length;
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('textbox', { name: 'Find a product' }).press('Enter');
  await page.getByTestId('cart-line').waitFor(T);
  await button('Charge').click();
  await button('Card').click();
  // the sale is created on the server, then the line drops just as it is paid
  const CHECKOUT = /\/api\/v1\/sales\/\d+\/checkout$/;
  await ctx.route(CHECKOUT, (route) => route.abort('internetdisconnected'));
  await button('Complete sale').click();
  await button('Save offline').click();
  await page.getByTestId('offline-saved').waitFor(T);
  await button('New sale').click();
  await ctx.unroute(CHECKOUT);
  await button('Settings').click();
  await syncNow();
  await page.getByTestId('offline-status-line').getByText(/^Online.*nothing waiting/).waitFor({ timeout: 30000 });
  await button('Back').click();
  expectEq((await api('/sales?status=completed&limit=100', { token })).length, salesBefore + 1, 'exactly one sale');
  await wait(1000);
  expectEq(await drafts(), draftsBefore, 'the half-finished draft was cancelled');
});

section('Wide screen: products as tiles beside the cart');
await step('turned sideways, the till shows products as tiles beside the cart', async () => {
  await page.getByRole('tab', { name: 'Sell' }).click();
  await button('USD').click();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByTestId('product-grid').waitFor(T);
  await page.getByRole('button', { name: 'Add Sugar Default' }).waitFor(T);
  await page.getByTestId('cart-panel').waitFor(T);
  await shot('M32-landscape');
});
await step('on a tablet: tapping tiles fills the cart, typing filters the tiles', async () => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole('button', { name: 'Add Sugar Default' }).click();
  await page.getByRole('button', { name: 'Add Sugar Default' }).click();
  await total().getByText(/(US)?\$4\.70/).waitFor(T);
  await page.getByRole('textbox', { name: 'Find a product' }).fill('oil');
  await page.getByRole('button', { name: 'Add Bread Default' }).waitFor({ state: 'detached', ...T });
  await page.getByRole('button', { name: 'Add Cooking Oil Default' }).click();
  await total().getByText(/(US)?\$9\.20/).waitFor(T);
  // the search stays, so several items can be found in a row; the cart keeps its place beside it
  expectEq(await page.getByRole('textbox', { name: 'Find a product' }).inputValue(), 'oil', 'search box');
  await shot('M33-tablet');
  await page.getByRole('textbox', { name: 'Find a product' }).fill('');
  await button('Clear').click();
  await page.getByText('The cart is empty').waitFor(T);
});
await step('upright again, the phone layout is back', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('product-grid').waitFor({ state: 'detached', ...T });
  await page.getByText('The cart is empty').waitFor(T);
});

section('Bluetooth receipt printer');
await step('in a browser, Settings says Bluetooth printers need the phone app', async () => {
  await page.getByRole('tab', { name: 'Sell' }).click();
  await button('Settings').click();
  await page.getByTestId('printer-unavailable').getByText(/not in a browser/).waitFor(T);
  await page.getByTestId('printer-current').getByText(/phone's print service/).waitFor(T);
  await button('Back').click();
});
await step('find nearby printers; a speaker is not a printer', async () => {
  await installPrinter();
  await button('Settings').click();
  await button('Find a Bluetooth printer').click();
  await page.getByRole('button', { name: 'Use MTP-II' }).waitFor(T);
  // printers first; other devices are marked
  await page.getByRole('button', { name: 'Use JBL Flip 5' }).getByText('JBL Flip 5 (may not be a printer)').waitFor(T);
  await page.getByRole('button', { name: 'Use JBL Flip 5' }).click();
  await page.getByTestId('printer-message').getByText(/does not take print data/).waitFor(T);
  expectEq(await printedCount(), 0, 'pages printed on the speaker');
});
await step('choosing the printer prints a test page', async () => {
  await page.getByRole('button', { name: 'Use MTP-II' }).click();
  await page.getByTestId('printer-message').getByText('Receipts now print on MTP-II. A test page was printed.').waitFor(T);
  await page.getByTestId('printer-current').getByText('Bluetooth: MTP-II').waitFor(T);
  const job = await printedJob(0);
  if (!/Printer test/.test(job.text) || !job.lines.includes('12345678901234567890123456789012') || job.images !== 1) throw new Error(`test page: ${job.text}`);
});
await step('80 mm paper, print every receipt, open the drawer on cash sales', async () => {
  await button('80 mm').click();
  await page.getByRole('button', { name: '80 mm', pressed: true }).waitFor(T);
  await page.getByLabel('Print every receipt automatically').click();
  await page.getByLabel('Open the cash drawer on cash sales').click();
  if (!(await page.getByLabel('Print every receipt automatically').isChecked())) throw new Error('automatic printing is not on');
  if (!(await page.getByLabel('Open the cash drawer on cash sales').isChecked())) throw new Error('the drawer is not on');
  await wait(400); // let the switches finish moving
  await shot('M30-printer');
  await button('Back').click();
});
await step('a cash sale prints its receipt by itself and opens the drawer', async () => {
  await button('USD').click();
  await page.getByRole('textbox', { name: 'Find a product' }).fill(`SUG-${sfx}`);
  await page.getByRole('textbox', { name: 'Find a product' }).press('Enter');
  await total().getByText(/(US)?\$2\.35/).waitFor(T);
  await button('Charge').click();
  await button('Cash').click();
  await button('Complete sale').click();
  await page.getByRole('heading', { name: /Sale #\d+ complete/ }).waitFor(T);
  await page.waitForFunction(() => window.__CHIMPPOS_FAKE_BLE__.printed.length === 2, null, T);
  const job = await printedJob(1);
  if (!job.drawer) throw new Error('the drawer did not open');
  if (!job.lines.includes('-'.repeat(48))) throw new Error('not printed 48 characters wide');
  if (!/TOTAL/.test(job.text) || !/Sugar/.test(job.text) || !/Phone Shop/.test(job.text)) throw new Error(`receipt: ${job.text}`);
  await button('New sale').click();
});
await step('Sales: Print receipt reprints it on the printer (no drawer)', async () => {
  const latest = (await completedSales())[0];
  await page.getByRole('tab', { name: 'Sales' }).click();
  await page.getByLabel('Find a sale').fill(String(latest.sale_number));
  await page.getByRole('button', { name: `Sale ${latest.sale_number}` }).click();
  await page.getByRole('heading', { name: `Sale #${latest.sale_number}` }).waitFor(T);
  await button('Print receipt').click();
  await page.waitForFunction(() => window.__CHIMPPOS_FAKE_BLE__.printed.length === 3, null, T);
  const job = await printedJob(2);
  if (job.drawer || !/TOTAL/.test(job.text)) throw new Error(`reprint: drawer ${job.drawer}, ${job.text.slice(0, 80)}`);
});
await step('a printer that does not answer says so', async () => {
  await page.evaluate(() => { window.__CHIMPPOS_FAKE_BLE__.off = true; });
  await button('Print receipt').click();
  await page.getByText(/The printer did not answer/).waitFor(T);
  await page.evaluate(() => { window.__CHIMPPOS_FAKE_BLE__.off = false; });
  await button('Back').click();
});
await step('back to the phone\'s print service', async () => {
  await page.getByRole('tab', { name: 'Sell' }).click();
  await button('Settings').click();
  await button("Use the phone's print service").click();
  await page.getByTestId('printer-current').getByText(/phone's print service/).waitFor(T);
  await button('Back').click();
});

section('Shift: cash in and out, expenses, closing');
await step('the shift screen shows what should be in the drawer', async () => {
  await page.getByRole('tab', { name: 'Sell' }).click();
  await button('Shift').click();
  await page.getByRole('heading', { name: 'Phone Till' }).waitFor(T);
  await page.getByTestId('expected-cash').waitFor(T);
  await page.getByTestId('expected-cash-ZWG').waitFor(T);
  await shot('M28-shift');
});
await step('cash in (more change) and an expense paid from the drawer', async () => {
  const regs = await api('/cash-registers', { token });
  const session = await api(`/cash-registers/${regs[0].id}/sessions/open`, { token });
  await button('Cash in / out').click();
  await page.getByLabel('Amount').fill('10');
  await page.getByLabel('Reference').fill('More change from the safe');
  await button('Record').click();
  await page.getByTestId('shift-notice').getByText(/Cash in: (US)?\$10\.00 recorded/).waitFor(T);
  await button('Pay an expense').click();
  await button('Transport').click();
  await page.getByLabel('What for').fill('Taxi for the delivery');
  await page.getByLabel('Amount').fill('3');
  await button('Pay from the drawer').click();
  await page.getByTestId('shift-notice').getByText(/Expense recorded: (US)?\$3\.00 for Transport/).waitFor(T);
  const summ = await api(`/cash-sessions/${session.id}/summary`, { token });
  expectEq(Number(summ.total_cash_in).toFixed(2), '10.00', 'cash in on the server');
  expectEq(Number(summ.total_paid_out).toFixed(2), '3.00', 'expense paid out of the drawer');
});
await step('close the shift counting each currency: $2 short in USD, ZiG exact', async () => {
  const regs = await api('/cash-registers', { token });
  const session = await api(`/cash-registers/${regs[0].id}/sessions/open`, { token });
  const summ = await api(`/cash-sessions/${session.id}/summary`, { token });
  const usd = Number(summ.calculated_expected_cash);
  const zig = Number(summ.currencies.find((c) => c.currency_code === 'ZWG').calculated_expected_cash);
  await button('Close shift').click();
  await button('Close the shift').click();
  await page.getByText(/Enter the USD cash you counted/).waitFor(T);
  await page.getByLabel('Counted cash (USD)').fill((usd - 2).toFixed(2));
  await page.getByLabel('Counted cash (ZWG)').fill(zig.toFixed(2));
  await page.getByLabel('Notes').fill('Two dollars missing');
  await button('Close the shift').click();
  await page.getByTestId('shift-closed').waitFor(T);
  await page.getByTestId('closed-USD').getByText(/short (US)?\$2\.00/).waitFor(T);
  await page.getByTestId('closed-ZWG').getByText(/exact/).waitFor(T);
  await shot('M29-shift-closed');
  await button('Open shift').waitFor(T);
  await button('Back').click();
  await page.getByTestId('shift-status').getByText('Phone Till closed').waitFor(T);
});

section('Owner overview');
await step('the overview shows today’s sales, matching the server', async () => {
  // set up things to be alerted about: oil below its reorder level, the phone till closed $2 short, a late delivery
  const prod = (await api(`/products?search=OIL-${sfx}`, { token }));
  const oilProduct = (Array.isArray(prod) ? prod : prod.items)[0];
  const ov = oilProduct.variants[0];
  await api(`/products/${oilProduct.id}/variants/${ov.id}`, { method: 'PUT', token, body: { name: ov.name, sku: ov.sku, barcode: ov.barcode, unit_id: ov.unit_id, selling_price: ov.selling_price, cost_price: ov.cost_price, reorder_level: '100', expected_version: ov.version } });
  // (the till was closed $2 short on the phone, in the shift steps above)
  const sup = await api('/suppliers', { method: 'POST', token, body: { name: 'Late Supplies', payment_terms_days: 7 } });
  const po2 = await api('/purchases', { method: 'POST', token, body: { supplier_id: sup.id, order_date: '2026-01-01', expected_delivery_date: '2026-01-05', items: [{ variant_id: sugar.id, ordered_quantity: '10', unit_cost: '1.50' }] } });
  await api(`/purchases/${po2.id}/submit`, { method: 'POST', token });

  await page.getByRole('tab', { name: 'Overview' }).click();
  const dash = await api('/reports/dashboard', { token });
  const today = await api(`/reports/sales/summary?from=${dash.date}&to=${dash.date}&interval=day`, { token });
  const want = Number(today.net_sales).toFixed(2);
  await page.getByTestId('owner-sales').getByText(new RegExp(want.replace('.', '\\.'))).waitFor(T);
  await page.getByTestId('owner-sales-detail').getByText(new RegExp(`^${today.transaction_count} sales`)).waitFor(T);
  await page.getByTestId('owner-profit').waitFor(T);
  await page.getByTestId('trend-chart').waitFor(T);
  await page.getByTestId('owner-best').getByText(/Bread/).waitFor(T);
  await shot('M16-overview');
});
await step('what needs attention: a till short, low stock, a late delivery; the tab shows a badge', async () => {
  await page.getByRole('heading', { name: 'Needs attention' }).waitFor(T);
  await page.getByRole('tab', { name: 'Overview' }).getByTestId('badge-overview').waitFor(T);
  const tillAlert = page.getByRole('button', { name: '1 till short in the last 7 days' });
  await tillAlert.click();
  await page.getByTestId('alert-line').getByText(/^Phone Till: short (US)?\$2\.00/).waitFor(T);
  await page.getByRole('button', { name: /products? low on stock/ }).click();
  await page.getByTestId('alert-line').getByText(/Cooking Oil: \d+ \w+ \(reorder at 100\)/).waitFor(T);
  await page.getByRole('button', { name: '1 delivery overdue' }).click();
  await page.getByTestId('alert-line').getByText(/PO #\d+ from Late Supplies: due 2026-01-05/).waitFor(T);
  await page.getByTestId('owner-tills').getByText('Closed').waitFor(T);
  await shot('M17-alerts');
});
await step('7 and 30 days compare with the period before; tapping a sale opens its receipt', async () => {
  await button('7 days').click();
  await page.getByRole('button', { name: '7 days', pressed: true }).waitFor(T);
  await page.getByTestId('owner-sales').waitFor(T);
  await button('30 days').click();
  await page.getByText('Last 30 days').waitFor(T);
  await page.getByTestId('owner-recent').getByRole('button').first().click();
  await page.getByRole('heading', { name: /Sale #\d+/ }).waitFor(T);
  await page.getByTestId('receipt').getByText('TOTAL').first().waitFor(T);
  await shot('M18-sale-detail');
  await button('Back').click();
  await button('Today').click();
});
await step('with two branches the overview starts at this phone’s branch and can show the other or all', async () => {
  const home = (await api('/locations', { token }))[0];
  const gweru = await api('/locations', { method: 'POST', token, body: { name: 'Gweru Branch', code: `GW${sfx}`.slice(0, 10), location_type: 'store' } });
  await page.reload();
  await page.getByRole('tab', { name: 'Overview' }).click();
  const chips = page.getByTestId('overview-branches');
  await chips.getByRole('button', { name: home.name, pressed: true }).waitFor(T);
  const dash = await api('/reports/dashboard', { token });
  const today = await api(`/reports/sales/summary?from=${dash.date}&to=${dash.date}&interval=day&location_id=${home.id}`, { token });
  await page.getByTestId('owner-sales').getByText(new RegExp(Number(today.net_sales).toFixed(2).replace('.', '\\.'))).waitFor(T);
  await chips.getByRole('button', { name: 'Gweru Branch' }).click();
  await chips.getByRole('button', { name: 'Gweru Branch', pressed: true }).waitFor(T);
  await page.getByTestId('owner-sales').getByText(/\$0\.00/).waitFor(T);
  await shot('M18b-overview-branch');
  await chips.getByRole('button', { name: 'All branches' }).click();
  await chips.getByRole('button', { name: 'All branches', pressed: true }).waitFor(T);
  // close the extra branch again so the rest of the run has one
  await api(`/locations/${gweru.id}`, { method: 'PUT', token, body: { expected_version: gweru.version, name: gweru.name, location_type: gweru.location_type, address: null, is_active: false } });
});
await step('alerts on this phone: off in a browser', async () => {
  await button('Settings').click();
  await page.getByTestId('alerts-unavailable').getByText(/not in a browser/).waitFor(T);
  await button('Back').click();
});
await step('turning alerts on registers the phone; a test arrives', async () => {
  await page.evaluate((t) => { window.__CHIMPPOS_FAKE_PUSH__ = { token: t }; }, PUSH_TOKEN);
  await button('Settings').click();
  await page.getByLabel('Tell me about new alerts').click();
  await page.getByTestId('alerts-message').getByText('Alerts are on. This phone will be told about new alerts.').waitFor(T);
  await button('Send a test notification').click();
  await page.getByTestId('alerts-message').getByText(/Test sent/).waitFor(T);
  if (!pushed.some((m) => m.data?.kind === 'test' && /alerts are on/.test(m.title))) throw new Error(`no test notification reached the push service (is the server started with EXPO_PUSH_URL=http://127.0.0.1:18765/push?) ${JSON.stringify(pushed)}`);
  await shot('M31-alerts-on');
  await button('Back').click();
});
await step('a new alert is sent to the phone; tapping it opens the Overview', async () => {
  pushed.length = 0;
  // the alerts already showing were noted when alerts were turned on: void a sale to make a new one
  const draft = await api('/sales', { method: 'POST', token, body: { location_id: loc, items: [{ variant_id: bread.id, quantity: '1', unit_price: '1.10' }] } });
  const sale = await api(`/sales/${draft.id}/checkout`, { method: 'POST', token, body: { expected_version: draft.version, idempotency_key: crypto.randomUUID(),
    payments: [{ payment_method: 'card', amount: draft.total_amount, tendered_amount: draft.total_amount }] } });
  await api(`/sales/${sale.id}/void`, { method: 'POST', token, body: { idempotency_key: crypto.randomUUID(), reason: 'Customer changed mind',
    refunds: [{ payment_method: 'card', amount: sale.total_amount }] } });
  const r = await api('/notifications/check', { method: 'POST', token });
  expectEq(r.new_alerts.map((a) => a.kind).join(','), 'void', 'new alerts');
  const m = pushed.find((x) => x.data?.kind === 'alerts');
  if (!m || !/Sale voided/.test(m.title) || !/Customer changed mind/.test(m.body)) throw new Error(`notification: ${JSON.stringify(pushed)}`);
  await page.getByRole('tab', { name: 'Sell' }).click();
  await button('Settings').click();
  await page.evaluate(() => window.__chimpposPushTap({ kind: 'alerts' }));
  await page.getByRole('heading', { name: 'Needs attention' }).waitFor(T);
  await page.getByRole('button', { name: /voided today/ }).waitFor(T);
});
await step('signing out stops alerts coming to this phone', async () => {
  await button('Settings').click();
  await button('Sign out').click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(T);
  const r = await fetch(`${API}/api/v1/notifications/test`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  expectEq(r.status, 404, 'test notification after signing out');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PW);
  await button('Sign in').click();
  await page.getByRole('heading', { name: 'Needs attention' }).waitFor(T);
  await button('Settings').click();
  if (await page.getByLabel('Tell me about new alerts').isChecked()) throw new Error('alerts still on after signing out');
  await button('Back').click();
});
await step('a cashier sees no Overview tab', async () => {
  const roles = await api('/roles', { token });
  await api('/users', { method: 'POST', token, body: { name: 'Chipo Cashier', username: 'chipo', initial_password: PW, role_ids: [roles.find((r) => r.role_key === 'cashier').id] } });
  await button('Settings').click();
  await button('Sign out').click();
  await page.getByLabel('Username').fill('chipo');
  await page.getByLabel('Password').fill(PW);
  await button('Sign in').click();
  // a new user may have to choose their own password first
  await page.getByRole('heading', { name: 'Choose a new password' }).or(page.getByText('The cart is empty')).first().waitFor(T);
  if (await page.getByRole('heading', { name: 'Choose a new password' }).count()) {
  await page.getByLabel('Current password').fill(PW);
  await page.getByLabel('New password', { exact: true }).fill(`${PW}-chipo`);
  await page.getByLabel('New password again').fill(`${PW}-chipo`);
  await button('Save password').click();
  }
  await page.getByText('The cart is empty').waitFor(T);
  expectEq(await page.getByRole('tab', { name: 'Overview' }).count(), 0, 'overview tabs for a cashier');
});
await step('a cashier adds a customer at the till only when the shop allows it', async () => {
  await button('Choose customer').click();
  await page.getByLabel('Find a customer').fill('Nobody by this name');
  await page.getByText(/Ask a manager to add the customer/).waitFor(T);
  expectEq(await button('New customer').count(), 0, 'New customer while the shop has it off');
  await button('Back').click();
  await api('/shop/till-customers', { method: 'PUT', token, body: { enabled: true } });
  await page.reload();
  await page.getByText('The cart is empty').waitFor(T);
  await button('Choose customer').click();
  await page.getByLabel('Find a customer').fill('Rudo Moyo');
  await button('New customer').click();
  expectEq(await page.getByRole('textbox', { name: 'Name', exact: true }).inputValue(), 'Rudo Moyo', 'the search text becomes the name');
  await page.getByRole('textbox', { name: 'TIN', exact: true }).fill('123');
  await button('Add and choose').click();
  await page.getByText('A TIN has 10 digits.').waitFor(T);
  await page.getByRole('textbox', { name: 'TIN', exact: true }).fill('2000123456');
  await page.getByRole('textbox', { name: 'Phone', exact: true }).fill('0772 111 222');
  await shot('M33b-till-new-customer');
  await button('Add and choose').click();
  await page.getByTestId('sale-customer').getByText('Rudo Moyo').waitFor(T);
  const found = await api('/customers?search=Rudo', { token });
  const rudo = (Array.isArray(found) ? found : found.items)[0];
  expectEq(rudo?.tax_number, '2000123456', 'Rudo’s TIN');
});

section('Appearance');
await step('with the phone set to dark, the app opens dark', async () => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await page.getByRole('tab', { name: 'Sell' }).waitFor(T);
  const dark = await page.evaluate(() => [...document.querySelectorAll('div')].some((el) => getComputedStyle(el).backgroundColor === 'rgb(15, 18, 22)'));
  if (!dark) throw new Error('no dark background found');
  await page.getByRole('tab', { name: 'Sell' }).click();
  await shot('M34-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await page.getByRole('tab', { name: 'Sell' }).waitFor(T);
});

section('Leaving');
await step('signing out returns to the sign-in screen and forgets the session', async () => {
  await button('Settings').click();
  await button('Sign out').click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(T);
  await page.reload();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor(T);
});
await step('no unexpected JavaScript errors during the whole run', async () => {
  if (pageErrors.length) throw new Error(pageErrors.slice(0, 5).join('\n'));
});

await browser.close();
server.close();
pushServer.close();
const failed = results.filter((r) => !r.ok);
console.log('\n' + '='.repeat(60));
if (failed.length) {
  console.log(`${failed.length} of ${results.length} MOBILE E2E CHECKS FAILED:`);
  for (const f of failed) console.log('  -', f.name);
  process.exit(1);
}
console.log(`ALL ${results.length} MOBILE E2E CHECKS PASSED`);
process.exit(0);
