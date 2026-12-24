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
// a customer with an account, and ZiG with a rate: both copied to this computer for offline use
let moyo = await api('/customers', { method: 'POST', token, body: { name: 'Moyo Builders', phone: '0772999888', tax_number: '2000999888' } });
moyo = await api(`/customers/${moyo.id}/credit-policy`, { method: 'PATCH', token, body: { expected_version: moyo.version, credit_enabled: true, credit_limit: '500', payment_terms_days: 14 } });
await api('/currencies', { method: 'POST', token, body: { currency_code: 'ZWG' } });
await api('/currencies/ZWG/rates', { method: 'POST', token, body: { rate: '26.50' } });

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
  await page.getByTestId('offline-copy').getByText(/1 product, 2 customers, updated/).waitFor({ timeout: 20000 });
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

section('More work offline: customers, ZiG, parking, cash, expenses, quotes, looking things up');
await step('offline again (with the shift open on this computer)', async () => {
  await page.reload();
  await nav('Sell');
  await page.getByText('Front counter: open').waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  await offline();
  await page.reload();
  await page.getByTestId('offline-banner').waitFor({ timeout: 25000 });
  await nav('Sell');
  await page.getByTestId('pos-offline').waitFor(T);
});
await step('a sale to Moyo Builders, part by card and the rest on their account', async () => {
  await page.getByRole('button', { name: 'Customer' }).click();
  const pick = page.getByRole('dialog', { name: 'Choose customer' });
  await pick.getByText('Offline: from this computer’s copy of the customer list').waitFor(T);
  await pick.getByLabel('Find a customer').fill('moyo');
  await pick.getByRole('cell', { name: 'Moyo Builders' }).click();
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Card' }).click();
  await page.getByLabel('Amount').fill('1.50');
  await page.getByText('To customer account').waitFor(T);
  await page.getByText(/credit limit is checked then/).waitFor(T);
  await page.getByRole('button', { name: 'Complete sale offline' }).click();
  const r = page.getByRole('dialog').getByTestId('receipt');
  await r.getByText('Customer: Moyo Builders').waitFor(T);
  await r.getByText('To customer account').waitFor(T);
  await shot('O3-offline-account');
  await page.getByRole('button', { name: 'New sale' }).click();
});
await step('a sale in ZiG at the rate this computer last saw (26.50)', async () => {
  await page.getByRole('group', { name: 'Sale currency' }).getByRole('button', { name: 'ZWG' }).click();
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).getByText('ZWG 119.25').waitFor(T);
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /^Charge ZWG 119\.25/ }).click();
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Complete sale offline' }).click();
  await page.getByRole('dialog').getByTestId('receipt').getByText(/ZWG\s?119\.25/).first().waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
});
await step('parking a sale on this computer and taking it up again', async () => {
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: 'Park sale' }).click();
  await page.getByText('Sale parked on this computer').waitFor(T);
  await page.getByRole('button', { name: 'Parked sales (1 here)' }).click();
  const dlg = page.getByRole('dialog', { name: 'Parked sales' });
  await dlg.getByRole('cell', { name: '1 item', exact: true }).click();
  await page.getByTestId('cart-line').getByText('Mazoe Orange').waitFor(T);
  await page.getByRole('button', { name: /^Charge US\$9\.00/ }).waitFor(T);
  await page.getByRole('button', { name: 'Parked sales', exact: true }).waitFor(T);
  // parked again, then thrown away
  await page.getByRole('button', { name: 'Park sale' }).click();
  await page.getByRole('button', { name: 'Parked sales (1 here)' }).click();
  await page.getByRole('button', { name: 'Throw away 1 item' }).click();
  await page.getByRole('dialog', { name: 'Parked sales' }).getByText('Nothing parked on this computer').waitFor(T);
  await page.keyboard.press('Escape');
});
await step('cash out of the till, offline', async () => {
  await page.getByRole('button', { name: 'Cash in / out' }).click();
  const dlg = page.getByRole('dialog', { name: 'Cash in / out: Front counter' });
  await dlg.getByRole('button', { name: 'Cash out' }).click();
  await dlg.getByLabel('Amount (USD)').fill('5');
  await dlg.getByLabel('What for').fill('banked at lunchtime');
  await dlg.getByRole('button', { name: 'Save offline' }).click();
  await page.getByText(/Cash out saved on this computer/).waitFor(T);
});
await step('an expense paid from the till, offline', async () => {
  await nav('Expenses');
  await page.getByText(/Offline: the list below needs the connection/).waitFor(T);
  await page.getByRole('button', { name: 'Record expense' }).click();
  const dlg = page.getByRole('dialog', { name: 'Record expense' });
  await dlg.getByLabel('Category').fill('Transport');
  await dlg.getByLabel('Amount').fill('2.50');
  await dlg.getByLabel('Description').fill('Fuel for deliveries');
  if ((await dlg.getByLabel('Paid by').inputValue()) !== 'cash') throw new Error('the expense does not default to the till');
  await dlg.getByRole('button', { name: 'Save offline' }).click();
  await page.getByRole('table', { name: 'Expenses waiting to be sent' }).getByRole('row', { name: /Transport .*Fuel for deliveries .*Waiting .*2\.50/ }).waitFor(T);
});
await step('a quote made offline, printed straight away with a draft number', async () => {
  await nav('Quotes');
  await page.getByText(/Offline: the quotes list needs the connection/).waitFor(T);
  await page.getByRole('button', { name: 'New quote' }).click();
  const dlg = page.getByRole('dialog', { name: 'New quote' });
  await dlg.getByRole('button', { name: 'Choose customer' }).click();
  await page.getByRole('dialog', { name: 'Choose customer' }).getByRole('cell', { name: 'Moyo Builders' }).click();
  await dlg.getByLabel('Add items').fill('mazoe');
  await dlg.getByRole('cell', { name: /Mazoe Orange/ }).click();
  await dlg.getByLabel('Quantity of Mazoe Orange (2L)').fill('3');
  await dlg.getByRole('button', { name: 'Save quote offline' }).click();
  const doc = page.getByTestId('quote-document');
  await doc.getByText('QUOTATION', { exact: true }).waitFor(T);
  await doc.getByText(/^Draft [A-Z0-9]{3}-\d{4}$/).waitFor(T);
  await doc.getByText('Moyo Builders', { exact: true }).waitFor(T);
  await doc.getByText('TIN / VAT 2000999888').waitFor(T);
  await doc.getByRole('row', { name: /^Total US\$13\.50$/ }).waitFor(T);
  await shot('O4-offline-quote');
  await page.getByTestId('print-a4').click();
  await page.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('table', { name: 'Quotes made on this computer' }).getByRole('row', { name: /Moyo Builders .*13\.50 .*Waiting to be sent/ }).waitFor(T);
});
await step('looking up products, stock and today’s sales from the copy', async () => {
  await nav('Products');
  await page.getByText(/Offline: products and prices from this computer’s copy/).waitFor(T);
  await page.getByRole('table', { name: 'Products (offline copy)' }).getByRole('row', { name: /Mazoe Orange .*MZO-.*US\$4\.50/ }).waitFor(T);
  await nav('Stock & movements');
  await page.getByRole('table', { name: 'Stock (offline copy)' }).getByRole('row', { name: /Mazoe Orange/ }).waitFor(T);
  await shot('O5-offline-stock');
  await nav('Sales history');
  const here = page.getByRole('table', { name: 'Made on this computer' });
  await here.getByRole('row', { name: /Moyo Builders .*Card .*Waiting/ }).waitFor(T);
  await page.getByRole('table', { name: 'Today’s sales (as last seen online)' }).getByRole('row').nth(1).waitFor(T);
  await shot('O6-offline-sales');
});
await step('back online: everything is sent and lands where it belongs', async () => {
  const acctBefore = await api(`/customers/${moyo.id}/account`, { token });
  await online();
  await nav('Settings');
  await page.getByRole('button', { name: /Try now|Send and update now/ }).click();
  await page.getByTestId('offline-waiting').getByText('Nothing waiting to be sent').waitFor({ timeout: 25000 });
  const acct = await api(`/customers/${moyo.id}/account`, { token });
  if (Number(acct.balance) - Number(acctBefore.balance) !== 3) throw new Error(`Moyo's balance went ${acctBefore.balance} → ${acct.balance}, expected +3.00`);
  const sales = await completed();
  const zig = sales.find((x) => x.currency_code === 'ZWG');
  if (!zig || Number(zig.exchange_rate) !== 26.5 || Number(zig.total_amount) !== 119.25) throw new Error(`the ZiG sale: ${JSON.stringify(zig)?.slice(0, 200)}`);
  const moves = JSON.stringify(await api(`/cash-sessions/${shift.id}/movements`, { token }));
  if (!moves.includes('banked at lunchtime')) throw new Error(`the cash out is not in the shift: ${moves.slice(0, 300)}`);
  const exps = JSON.stringify(await api('/expenses?limit=20', { token }));
  if (!exps.includes('Fuel for deliveries')) throw new Error('the expense was not recorded');
  const quotes = (await api('/quotes', { token })).items;
  const q = quotes.find((x) => x.customer_id === moyo.id);
  if (!q || Number(q.total_amount) !== 13.5) throw new Error(`the quote: ${JSON.stringify(q)}`);
  await nav('Quotes');
  await page.getByRole('table', { name: 'Quotes made on this computer' }).getByRole('row', { name: new RegExp(`Q-${String(q.quote_number).padStart(4, '0')} .*Moyo Builders .*Sent`) }).waitFor(T);
  await page.getByRole('table', { name: 'Quotes', exact: true }).getByRole('row', { name: /Moyo Builders .*Open/ }).waitFor(T);
});

section('Signing out');
await step('signing out works once everything is sent', async () => {
  await page.getByRole('button', { name: /Olivia Owner/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in' }).waitFor(T);
});
void PW;
await finish();
