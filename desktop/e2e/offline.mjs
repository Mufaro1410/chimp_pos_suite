// Offline suite: the desktop till keeps selling when the server cannot be reached, and sends the sales
// when it can again. "Offline" = every request to the API fails, as when the shop's internet drops.
//   node e2e/offline.mjs   (backend running; `npm run build` done)
import { API, PW, T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Offline Shop');
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const loc = (await api('/locations', { token }))[0].id;
const product = await api('/products', { method: 'POST', token, body: {
  name: 'Mazoe Orange', variant: { name: '2L', sku: `MZO-${sfx}`, barcode: `601${sfx}`, unit_id: each.id, selling_price: '4.50', cost_price: '3.00' },
} });
const variant = (await api(`/products/${product.id ?? product.product.id}/variants`, { token }))[0];
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: variant.id, movement_type: 'adjustment_in', quantity_delta: '50', idempotency_key: crypto.randomUUID() } });
const register = await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'R1', name: 'Front counter' } });
let shift = await api(`/cash-registers/${register.id}/sessions`, { method: 'POST', token, body: { opening_float: '20' } });
await api('/customers', { method: 'POST', token, body: { name: 'Tendai Moyo', phone: '0772000111' } });

const list = (r) => (Array.isArray(r) ? r : r.items ?? []);
const completed = async () => list(await api('/sales?status=completed&limit=200', { token }));
const stockNow = async () => {
  const rows = await api(`/inventory/stock?location_id=${loc}&search=MZO-${sfx}`, { token });
  return Number((rows.items ?? rows)[0]?.quantity_on_hand ?? NaN);
};

await startBrowser();
// this computer is the Front counter till
await (async () => {
  const page = await openAs(companyId, 'owner');
  await page.evaluate(([c, r]) => localStorage.setItem(`chimppos.till.${c}`, String(r)), [companyId, register.id]);
})();
const page = ctx.page;
const offline = () => page.route(`${API}/**`, (r) => r.abort('internetdisconnected'));
const online = () => page.unroute(`${API}/**`);

section('Getting ready while connected');
await step('the till knows its shift is open', async () => {
  await page.reload();
  await nav('Sell');
  await page.getByText('Front counter: open').waitFor(T);
});
await step('Settings → Working offline: a copy of the products is kept on this computer', async () => {
  await nav('Settings');
  await page.getByTestId('offline-connection').getByText('Connected').waitFor(T);
  await page.getByTestId('offline-copy').getByText(/1 product, updated/).waitFor({ timeout: 20000 });
  await page.getByTestId('offline-waiting').getByText('Nothing waiting to be sent').waitFor(T);
});

section('Selling while the server cannot be reached');
await step('the connection drops: the till says so and keeps going', async () => {
  await offline();
  await nav('Sell');
  // noticed within one round of the till's connection check (15 s)
  await page.getByTestId('offline-banner').waitFor({ timeout: 25000 });
  await page.getByTestId('pos-offline').waitFor(T);
  await page.getByText('Front counter: open').waitFor(T);
  if (!(await page.getByRole('button', { name: 'Customer' }).isDisabled())) throw new Error('customers are offered offline');
  if (!(await page.getByRole('button', { name: 'Parked sales' }).isDisabled())) throw new Error('parked sales are offered offline');
});
await step('a cash sale from the copy: change, an offline receipt, the receipt printed', async () => {
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /Charge/ }).click();
  await page.getByLabel('Cash given').fill('10');
  await page.getByRole('button', { name: 'Complete sale offline' }).click();
  await page.getByRole('heading', { name: /Sale [A-Z0-9]{3}-0001 saved on this computer/ }).waitFor(T);
  await page.getByTestId('change-due').getByText(/\$5\.50/).waitFor(T);
  await page.getByRole('dialog').getByText('RECORDED OFFLINE').first().waitFor(T);
  await shot('O1-offline-sale');
  await page.getByRole('button', { name: 'Print receipt' }).click();
  if ((await page.evaluate(() => window.__prints)) < 1) throw new Error('the receipt was not printed');
  await page.getByRole('button', { name: 'New sale' }).click();
  await page.getByTestId('offline-status').getByText('Offline · 1 waiting').waitFor(T);
});
await step('a scanned barcode is found in the copy', async () => {
  const box = page.getByLabel('Find or scan a product');
  await box.fill(`601${sfx}`);
  await box.press('Enter');
  await page.getByTestId('cart-line').getByText('Mazoe Orange').waitFor(T);
});
await step('closing the program and opening it again offline: still signed in, still selling', async () => {
  await page.reload();
  await page.getByTestId('offline-banner').waitFor({ timeout: 15000 });
  await nav('Sell');
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /Charge/ }).click();
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Complete sale offline' }).click();
  await page.getByRole('heading', { name: /-0002 saved on this computer/ }).waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
  await page.getByTestId('offline-status').getByText('Offline · 2 waiting').waitFor(T);
});
await step('signing out is held while this person\'s sales are waiting', async () => {
  await page.getByRole('button', { name: /Olivia Owner/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await page.getByText(/2 sales you made offline are not sent yet/).waitFor(T);
  await page.getByTestId('offline-waiting').getByText('2 sales waiting to be sent').waitFor(T);
});

section('Back online');
await step('the sales are sent, with the time they were made', async () => {
  const before = (await completed()).length;
  await new Promise((r) => setTimeout(r, 1500));
  const backAt = new Date();
  await online();
  await page.getByRole('button', { name: /Try now|Send and update now/ }).click();
  await page.getByTestId('offline-waiting').getByText('Nothing waiting to be sent').waitFor({ timeout: 20000 });
  await page.getByTestId('offline-connection').getByText('Connected').waitFor(T);
  const sales = await completed();
  if (sales.length !== before + 2) throw new Error(`expected 2 new sales, found ${sales.length - before}`);
  const fresh = sales.filter((x) => /Sold offline/.test(x.notes ?? ''));
  if (fresh.length !== 2) throw new Error(`${fresh.length} sales are marked as sold offline`);
  for (const x of fresh) if (new Date(x.completed_at) >= backAt) throw new Error(`a sale is dated ${x.completed_at}, when it was sent, not when it was made`);
  if ((await stockNow()) !== 48) throw new Error(`stock is ${await stockNow()}, expected 48`);
  const summary = await api(`/cash-sessions/${shift.id}/summary`, { token });
  if (!JSON.stringify(summary).includes('24.5')) throw new Error(`the cash sale is not in the shift: ${JSON.stringify(summary).slice(0, 300)}`);
});

section('When the server cannot accept an offline sale');
await step('a cash sale made after the shift was closed elsewhere is kept for a manager', async () => {
  await offline();
  await nav('Sell');
  await page.getByTestId('offline-banner').waitFor({ timeout: 25000 });
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /Charge/ }).click();
  await page.getByRole('button', { name: 'Complete sale offline' }).click();
  await page.getByRole('heading', { name: /saved on this computer/ }).waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
  // meanwhile a manager closes the shift on another computer
  await api(`/cash-sessions/${shift.id}/close`, { method: 'POST', token, body: { closing_cash_count: '24.50' } });
  await online();
  await nav('Settings');
  await page.getByRole('button', { name: /Try now|Send and update now/ }).click();
  await page.getByTestId('rejected-reason').first().waitFor({ timeout: 20000 });
  await page.getByTestId('offline-status').getByText('1 not accepted').waitFor(T);
  await shot('O2-not-accepted');
  await page.getByRole('button', { name: 'Clear this list' }).click();
  await page.getByTestId('offline-status').getByText('1 not accepted').waitFor({ state: 'detached', ...T });
  const ops = await api('/sync/operations?status=rejected', { token });
  if (!JSON.stringify(ops).includes('Sold offline')) throw new Error('the refused sale is not on the server for a manager');
});

section('The connection drops while paying');
await step('"Save on this computer instead" keeps the sale; it is recorded once', async () => {
  shift = await api(`/cash-registers/${register.id}/sessions`, { method: 'POST', token, body: { opening_float: '20' } });
  await page.reload(); // the shift was opened on another computer
  await nav('Sell');
  await page.getByText('Front counter: open').waitFor({ timeout: 15000 });
  const before = (await completed()).length;
  await page.route(`${API}/api/v1/sales/*/checkout`, (r) => r.abort('internetdisconnected'));
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /Charge/ }).click();
  await page.getByRole('button', { name: 'Complete sale', exact: true }).click();
  await page.getByText(/The connection dropped/).waitFor(T);
  await page.getByRole('button', { name: 'Save on this computer instead' }).click();
  await page.getByRole('heading', { name: /saved on this computer/ }).waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
  await page.unroute(`${API}/api/v1/sales/*/checkout`);
  await nav('Settings');
  await page.getByRole('button', { name: /Try now|Send and update now/ }).click();
  await page.getByTestId('offline-waiting').getByText('Nothing waiting to be sent').waitFor({ timeout: 20000 });
  const sales = await completed();
  if (sales.length !== before + 1) throw new Error(`expected 1 new sale, found ${sales.length - before}`);
  // the draft left by the attempt that lost its connection is cancelled
  for (let i = 0; i < 20; i++) {
    const drafts = list(await api('/sales?status=draft&limit=50', { token }));
    if (!drafts.length) break;
    await new Promise((r) => setTimeout(r, 300));
    if (i === 19) throw new Error(`${drafts.length} draft(s) left behind`);
  }
});

section('Signing out');
await step('signing out works once everything is sent', async () => {
  await page.getByRole('button', { name: /Olivia Owner/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in' }).waitFor(T);
});
void PW;
await finish();
