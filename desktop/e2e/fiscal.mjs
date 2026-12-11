// Tax & fiscalisation suite: VAT settings, VAT categories, VAT at the till, the built-in FDMS simulator,
// simulated fiscal receipts with QR codes, credit notes, fiscal days and Z reports.
//   node e2e/fiscal.mjs   (backend running; `npm run build` done)
import { API, T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Fiscal Shop');
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const loc = (await api('/locations', { token }))[0].id;
const rates = await api('/tax/rates', { token });
const exempt = rates.find((r) => r.percent === null);
const mk = async (name, price, tax_rate_id = null) => {
  const p = await api('/products', { method: 'POST', token, body: { name, variant: { name: 'Default', sku: `${name.slice(0, 3).toUpperCase()}-${sfx}`, unit_id: each.id, selling_price: price, cost_price: '1.00', tax_rate_id } } });
  const id = p.id ?? p.product.id;
  for (const v of await api(`/products/${id}/variants`, { token })) {
    await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: v.id, movement_type: 'adjustment_in', quantity_delta: '50', idempotency_key: crypto.randomUUID() } });
  }
  return id;
};
const oilId = await mk('Cooking Oil', '11.55');
const kg = units.find((u) => u.code === 'kg');
const potatoes = await api('/products', { method: 'POST', token, body: { name: 'Potatoes', variant: { name: 'Loose', sku: `POT-${sfx}`, unit_id: kg.id, selling_price: '1.10', cost_price: '0.70' } } });
const potatoVariant = (await api(`/products/${potatoes.id ?? potatoes.product.id}/variants`, { token }))[0];
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: potatoVariant.id, movement_type: 'adjustment_in', quantity_delta: '20', idempotency_key: crypto.randomUUID() } });
const breadId = await mk('Bread Loaf', '2.00');

await startBrowser();
const page = await openAs(companyId, 'owner');
const prints = () => page.evaluate(() => window.__prints);

section('VAT settings');
await step('VAT registration needs a 10-digit TIN and a 9-digit VAT number', async () => {
  await nav('Settings');
  const card = page.getByRole('region', { name: 'VAT' });
  await card.getByLabel('This shop is registered for VAT').check();
  await card.getByRole('button', { name: 'Save VAT settings' }).click();
  await card.getByText('A VAT-registered shop needs its TIN and VAT number.').waitFor(T);
  await card.getByLabel('TIN').fill('12345');
  await card.getByLabel('VAT number').fill('220012345');
  await card.getByRole('button', { name: 'Save VAT settings' }).click();
  await card.getByText('The TIN is 10 digits.').waitFor(T);
  await card.getByLabel('TIN').fill('2000123456');
  await card.getByRole('button', { name: 'Save VAT settings' }).click();
  await page.getByText('VAT settings saved').waitFor(T);
});
await step('the default categories are listed (A 15.5% default, B 0%, C exempt)', async () => {
  const table = page.getByRole('table', { name: 'VAT categories' });
  await table.getByRole('cell', { name: '15.5%' }).waitFor(T);
  await table.getByRole('cell', { name: 'Exempt', exact: true }).first().waitFor(T);
  await table.getByText('Default').waitFor(T);
});
await step('add a VAT category; a bad rate is refused', async () => {
  await page.getByRole('button', { name: 'Add category' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Code').fill('D');
  await dlg.getByLabel('Name').fill('Special');
  await dlg.getByLabel('Rate %').fill('abc');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await dlg.getByText(/Enter the rate as a percentage/).waitFor(T);
  await dlg.getByLabel('Rate %').fill('5');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await page.getByText('VAT category saved').waitFor(T);
  await page.getByRole('table', { name: 'VAT categories' }).getByRole('cell', { name: '5%', exact: true }).waitFor(T);
  await shot('F1-vat-settings');
});

section('Products');
await step('a product can be put in the exempt category', async () => {
  await nav('Products');
  await page.getByRole('cell', { name: 'Bread Loaf' }).click();
  await page.getByLabel('VAT rate').selectOption(String(exempt.id));
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Product saved').waitFor(T);
  const p = await api(`/products/${breadId}`, { token });
  if (p.variants[0].tax_rate_id !== exempt.id) throw new Error('tax category not saved');
  await page.keyboard.press('Escape');
});

section('Fiscalisation set-up');
await step('start the built-in simulation', async () => {
  await nav('Fiscalisation');
  await page.getByRole('heading', { name: 'Not set up' }).waitFor(T);
  await page.getByRole('button', { name: 'Start simulation' }).click();
  await page.getByText('Simulation started').waitFor(T);
  await page.getByText(/not fiscal tax invoices/).first().waitFor(T);
  await page.getByTestId('fiscal-device-id').waitFor(T);
  await shot('F2-fiscal-device');
});

section('Selling with VAT');
let saleId;
await step('the till shows the VAT included in prices (exempt items carry none)', async () => {
  await nav('Sell');
  await page.getByRole('button', { name: 'Add Cooking Oil Default' }).click();
  await page.getByRole('button', { name: 'Add Bread Loaf Default' }).click();
  await page.getByTestId('cart-total').getByText('$13.55').waitFor(T);
  await page.getByTestId('cart-vat').getByText('Includes VAT').waitFor(T);
  await page.getByTestId('cart-vat').getByText('$1.55').waitFor(T);
});
await step('the receipt is a simulated fiscal invoice with a verification code and QR code', async () => {
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  const r = page.getByTestId('receipt');
  await r.getByText('FISCAL TAX INVOICE (SIMULATED)').waitFor(T);
  await r.getByText('NOT A FISCAL TAX INVOICE').first().waitFor(T);
  await r.getByText('TIN: 2000123456 · VAT No: 220012345').waitFor(T);
  const code = await page.getByTestId('verification-code').innerText();
  if (!/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(code)) throw new Error(`bad verification code ${code}`);
  await r.getByRole('img', { name: 'Receipt QR code' }).waitFor(T);
  await r.getByText('A 15.5%').waitFor(T);
  await r.getByText('C Exempt').waitFor(T);
  await shot('F3-fiscal-receipt');
  await page.getByRole('button', { name: 'Print receipt' }).click();
  await page.waitForFunction(() => window.__prints === 1, null, T);
  await page.getByRole('button', { name: 'New sale' }).click();
  saleId = (await api('/fiscal/receipts', { token }))[0].sale_id;
});
await step('the QR link opens this server’s check page, clearly marked as a simulation', async () => {
  const [doc] = await api(`/sales/${saleId}/fiscal`, { token });
  if (!doc.qr_link.startsWith(API)) throw new Error(`QR goes to ${doc.qr_link}`);
  if (doc.qr_link.includes('zimra.co.zw')) throw new Error('simulated QR points at ZIMRA');
  const html = await (await fetch(doc.qr_link)).text();
  if (!/SIMULATION/.test(html) || !/NOT A ZIMRA FISCAL TAX INVOICE/.test(html)) throw new Error('verify page lacks the simulation banner');
  const fake = await (await fetch(doc.qr_link.replace(/.{4}$/, '0000'))).text();
  if (!/not found/i.test(fake)) throw new Error('a tampered code was accepted');
});

section('Credit notes');
await step('voiding the sale issues a credit note that can be printed', async () => {
  await nav('Sales history');
  await page.getByRole('cell', { name: '#1', exact: true }).click();
  const fr = page.getByRole('table', { name: 'Fiscal receipts' });
  await fr.getByText('FISCAL TAX INVOICE').waitFor(T);
  await page.getByRole('button', { name: 'Void sale' }).click();
  await page.getByLabel('Reason').fill('Customer changed their mind');
  await page.getByRole('button', { name: 'Void and refund' }).click();
  await page.getByText('Sale #1 voided').waitFor(T);
  await fr.getByText('FISCAL CREDIT NOTE').waitFor(T);
  const before = await prints();
  await page.getByRole('button', { name: 'Print credit note' }).click();
  await page.waitForFunction((n) => window.__prints === n + 1, before, T);
  await shot('F4-credit-note');
  await page.getByRole('button', { name: 'Close' }).last().click();
});

section('Fiscal days');
await step('both receipts are accepted by the simulated FDMS', async () => {
  await nav('Fiscalisation');
  await page.getByRole('tab', { name: 'Receipts' }).click();
  const t = page.getByRole('table', { name: 'Fiscal receipts' });
  await t.getByText('Credit note (void)').waitFor(T);
  for (let i = 0; i < 20 && (await t.getByText('Accepted').count()) < 2; i++) { await page.waitForTimeout(500); await page.getByRole('tab', { name: 'Fiscal days' }).click(); await page.getByRole('tab', { name: 'Receipts' }).click(); }
  if ((await t.getByText('Accepted').count()) !== 2) throw new Error('receipts not accepted');
});
await step('close the fiscal day and print its Z report', async () => {
  await page.getByRole('button', { name: 'Close fiscal day (Z report)' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close day' }).click();
  await page.getByText('Fiscal day closed').waitFor(T);
  await page.getByRole('tab', { name: 'Fiscal days' }).click();
  for (let i = 0; i < 20 && !(await page.getByRole('table', { name: 'Fiscal days' }).getByText('closed', { exact: true }).count()); i++) {
    await page.waitForTimeout(500);
    await page.getByRole('tab', { name: 'Receipts' }).click(); await page.getByRole('tab', { name: 'Fiscal days' }).click();
  }
  await page.getByRole('button', { name: 'Z report' }).click();
  const z = page.getByTestId('z-report');
  await z.getByText('Z REPORT').waitFor(T);
  await z.getByText('VAT on sales').waitFor(T);
  await z.getByText('Credit notes by tax').waitFor(T);
  await z.getByText('NOT A FISCAL REPORT').waitFor(T);
  await shot('F5-z-report');
  const before = await prints();
  await page.getByRole('dialog').getByRole('button', { name: 'Print' }).click();
  await page.waitForFunction((n) => window.__prints === n + 1, before, T);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
});

section('Whole cents');
await step('weighed goods: 0.75 kg × $1.10 charges $0.83, never a fraction of a cent', async () => {
  await nav('Sell');
  await page.getByRole('button', { name: 'Add Potatoes Loose' }).click();
  await page.getByLabel('Quantity of Potatoes').fill('0.75');
  await page.getByTestId('cart-total').getByText('$0.83').waitFor(T);
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('receipt').getByText('$0.83').first().waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
  const [r] = await api('/fiscal/receipts?limit=1', { token });
  const sale = await api(`/sales/${r.sale_id}`, { token });
  if (sale.total_amount !== '0.83' && sale.total_amount !== '0.8300') throw new Error(`total ${sale.total_amount}`);
});
await step('partial returns of a weighed line refund whole cents that add up to what was paid', async () => {
  const draft = await api('/sales', { method: 'POST', token, body: { location_id: loc, items: [{ variant_id: potatoVariant.id, quantity: '1', unit_price: '1.10' }] } });
  const sale = await api(`/sales/${draft.id}/checkout`, { method: 'POST', token, body: { expected_version: draft.version, idempotency_key: crypto.randomUUID(), payments: [{ payment_method: 'card', amount: draft.total_amount, tendered_amount: draft.total_amount }] } });
  const refunds = [];
  for (const q of ['0.25', '0.25', '0.5']) {
    const ret = await api(`/sales/${sale.id}/returns`, { method: 'POST', token, body: { reason: 'Bad potatoes', idempotency_key: crypto.randomUUID(), items: [{ sale_item_id: sale.items[0].id, quantity: q, item_condition: 'damaged' }] } });
    refunds.push(Number(ret.items[0].refundable_amount));
  }
  const want = [0.28, 0.28, 0.54];
  if (refunds.some((x, i) => x !== want[i])) throw new Error(`refunds ${refunds.join(', ')}`);
});

section('VAT added on top');
await step('with exclusive pricing the till adds VAT and the server agrees on the total', async () => {
  await nav('Settings');
  const card = page.getByRole('region', { name: 'VAT' });
  await card.getByLabel('Selling prices already include VAT').uncheck();
  await card.getByRole('button', { name: 'Save VAT settings' }).click();
  await page.getByText('VAT settings saved').waitFor(T);
  await nav('Sell');
  await page.getByRole('button', { name: 'Add Cooking Oil Default' }).click();
  await page.getByTestId('cart-total').getByText('$13.34').waitFor(T);
  await page.getByTestId('cart-vat').getByText('$1.79').waitFor(T);
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  const r = page.getByTestId('receipt');
  await r.getByText('$13.34').first().waitFor(T);
  await r.getByText('Fiscal day').waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
});

section('VAT report');
await step('the VAT tab nets the void against its sale and shows the VAT payable', async () => {
  await nav('Reports');
  await page.getByRole('tab', { name: 'VAT' }).click();
  await page.getByRole('button', { name: 'Today' }).click();
  // 1.55 on the first sale, -1.55 when it was voided, +0.11 in the 0.83 of potatoes (standard rate),
  // 0.15 in the 1.10 of potatoes returned in full (-0.15), +1.79 on the VAT-on-top sale; no purchases
  await page.getByTestId('vat-payable').getByText('$1.90').waitFor(T);
  const t = page.getByRole('table', { name: 'Output VAT by category' });
  await t.getByText('A · 15.5%').waitFor(T);
  await t.getByText('C · Exempt').waitFor(T);
  await shot('F6-vat-report');
});

section('Branches');
let byo;
await step('a second branch gets its own fiscal device, printed with its own name', async () => {
  byo = await api('/locations', { method: 'POST', token, body: { name: 'Bulawayo Branch', code: 'BYO', location_type: 'store', address: '12 Fife Street, Bulawayo' } });
  await nav('Fiscalisation');
  await page.reload();
  const card = page.getByTestId(`fiscal-branch-${byo.id}`);
  await card.getByText('Not fiscalising').waitFor(T);
  await page.getByTestId(`fiscal-branch-${loc}`).getByTestId('fiscal-device-id').waitFor(T);
  await card.getByRole('button', { name: 'Start simulation' }).click();
  await page.getByText('Simulation started at Bulawayo Branch').waitFor(T);
  await card.getByTestId('fiscal-device-id').waitFor(T);
  await card.getByText('12 Fife Street, Bulawayo').waitFor(T);
  const s = await api('/fiscal/status', { token });
  const [main, second] = [s.branches.find((b) => b.location_id === loc).device, s.branches.find((b) => b.location_id === byo.id).device];
  if (!main || !second || main.device_id === second.device_id) throw new Error('expected two different devices');
  await shot('F7-fiscal-branches');
});
await step('a sale at the branch is signed by its device; receipts can be shown per branch', async () => {
  const v = (await api(`/products/${oilId}/variants`, { token }))[0];
  await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: byo.id, variant_id: v.id, movement_type: 'adjustment_in', quantity_delta: '5', idempotency_key: crypto.randomUUID() } });
  const draft = await api('/sales', { method: 'POST', token, body: { location_id: byo.id, items: [{ variant_id: v.id, quantity: '1', unit_price: '11.55' }] } });
  const sale = await api(`/sales/${draft.id}/checkout`, { method: 'POST', token, body: { expected_version: draft.version, idempotency_key: crypto.randomUUID(), payments: [{ payment_method: 'card', amount: draft.total_amount, tendered_amount: draft.total_amount }] } });
  const [doc] = await api(`/sales/${sale.id}/fiscal`, { token });
  if (doc.branch_name !== 'Bulawayo Branch' || doc.receipt_global_no !== 1) throw new Error(`branch ${doc.branch_name}, no. ${doc.receipt_global_no}`);
  await page.getByRole('tab', { name: 'Receipts' }).click();
  await page.getByLabel('Branch', { exact: true }).selectOption({ label: 'Bulawayo Branch' });
  const t = page.getByRole('table', { name: 'Fiscal receipts' });
  await t.getByRole('cell', { name: 'Bulawayo Branch' }).waitFor(T);
  for (let i = 0; i < 20 && (await t.locator('tbody tr').count()) !== 1; i++) await page.waitForTimeout(250);
  if ((await t.locator('tbody tr').count()) !== 1) throw new Error('expected only the branch’s receipt');
});
await step('each branch closes its own fiscal day', async () => {
  await page.reload(); // the sale above was made through the API: show its open day now
  const card = page.getByTestId(`fiscal-branch-${byo.id}`);
  await card.getByRole('button', { name: 'Close fiscal day (Z report)' }).click();
  await page.getByRole('dialog', { name: /at Bulawayo Branch/ }).getByRole('button', { name: 'Close day' }).click();
  await page.getByText('Fiscal day closed at Bulawayo Branch').waitFor(T);
  const s = await api('/fiscal/status', { token });
  const days = Object.fromEntries(s.branches.filter((b) => b.device).map((b) => [b.location_id, b.device.current_day?.status]));
  if (days[byo.id] !== 'closed' || days[loc] !== 'open') throw new Error(JSON.stringify(days));
});

await step('the day closes by itself at 23:30 unless changed; a late-closing branch sets its own time', async () => {
  const card = page.getByTestId(`fiscal-branch-${byo.id}`);
  const box = card.getByLabel('Close the fiscal day automatically at');
  if (!(await box.isChecked())) throw new Error('automatic close should be on by default');
  const time = card.getByLabel('Closing time at Bulawayo Branch');
  if ((await time.inputValue()) !== '23:30') throw new Error(`default time ${await time.inputValue()}`);
  await time.fill('02:00');
  await card.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Bulawayo Branch: the day closes by itself at 02:00').waitFor(T);
  await shot('F9-auto-close');
  const s = await api('/fiscal/status', { token });
  const b = s.branches.find((x) => x.location_id === byo.id);
  if (b.auto_close?.time !== '02:00' || !b.auto_close?.enabled) throw new Error(JSON.stringify(b.auto_close));
});

section('Permissions');
await step('a cashier cannot see the Fiscalisation page', async () => {
  const roles = await api('/roles', { token });
  await api('/users', { method: 'POST', token, body: { name: 'Chipo Cashier', username: 'chipo', initial_password: 'CorrectHorseBattery!42', role_ids: [roles.find((r) => r.role_key === 'cashier').id] } });
  const p = await openAs(companyId, 'chipo');
  if (await p.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name: 'Fiscalisation' }).count()) throw new Error('cashier sees Fiscalisation');
});

void ctx;
await finish();
