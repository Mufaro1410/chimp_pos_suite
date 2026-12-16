// Expenses, reports, users & roles, settings, sync issues, audit log.
//   node e2e/admin.mjs   (backend running; `npm run build` done)
import { PW, T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Admin Shop');
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const loc = (await api('/locations', { token }))[0].id;
const prod = await api('/products', { method: 'POST', token, body: { name: 'Bread', variant: { name: 'Loaf', sku: `BR-${sfx}`, unit_id: each.id, selling_price: '1.20', cost_price: '0.80' } } });
const variant = (await api(`/products/${prod.id ?? prod.product.id}/variants`, { token }))[0];
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: variant.id, movement_type: 'adjustment_in', quantity_delta: '100', idempotency_key: crypto.randomUUID() } });
const reg = await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'R1', name: 'Counter' } });
await api(`/cash-registers/${reg.id}/sessions`, { method: 'POST', token, body: { opening_float: '50' } });
for (const q of ['10', '5']) { // two cash sales: 12.00 + 6.00
  const s = await api('/sales', { method: 'POST', token, body: { location_id: loc, items: [{ variant_id: variant.id, quantity: q, unit_price: '1.20' }] } });
  await api(`/sales/${s.id}/checkout`, { method: 'POST', token, body: { expected_version: s.version, idempotency_key: crypto.randomUUID(), register_id: reg.id, payments: [{ payment_method: 'cash', amount: s.total_amount, tendered_amount: s.total_amount }] } });
}
// An offline sale the server cannot apply: more bread than is in stock.
const push = await api('/sync/push', { method: 'POST', token, body: { device_id: 'tablet-1', operations: [{
  client_op_id: crypto.randomUUID(), op_type: 'sale.checkout', client_created_at: new Date().toISOString(),
  payload: { location_id: loc, items: [{ variant_id: variant.id, quantity: '200', unit_price: '1.20' }], payments: [{ payment_method: 'card', amount: '240.00', tendered_amount: '240.00' }] },
}] } });
if (push.results[0].status !== 'rejected') throw new Error(`expected a rejected op, got ${JSON.stringify(push.results[0])}`);

await startBrowser();
let page = await openAs(companyId, 'owner');
await page.evaluate(([c, r]) => localStorage.setItem(`chimppos.till.${c}`, String(r)), [companyId, reg.id]);
await page.reload();
await page.getByRole('navigation').first().waitFor(T);

section('Expenses');
await step('record a cash expense from the till (validation first)', async () => {
  await nav('Expenses');
  await page.getByText('No expenses in this period').waitFor(T);
  await page.getByRole('button', { name: 'Record expense' }).click();
  await page.getByRole('button', { name: 'Record expense' }).last().click();
  await page.getByText('Choose or type a category.').waitFor(T);
  await page.getByLabel('Category').fill('Transport');
  await page.getByLabel('Description').fill('Delivery to customer');
  await page.getByLabel('Amount').fill('7.50');
  await page.getByRole('button', { name: 'Record expense' }).last().click();
  await page.getByText('Expense recorded').waitFor(T);
  await page.getByTestId('expense-total').getByText('$7.50').waitFor(T);
  const open = await api(`/cash-registers/${reg.id}/sessions/open`, { token });
  const summ = await api(`/cash-sessions/${open.id}/summary`, { token });
  if (summ.total_paid_out !== '7.5000') throw new Error('cash expense did not leave the till');
});
await step('record a bank-transfer expense; the summary adds up', async () => {
  await page.getByRole('button', { name: 'Record expense' }).click();
  await page.getByLabel('Category').fill('Rent');
  await page.getByLabel('Description').fill('November rent');
  await page.getByLabel('Amount').fill('300');
  await page.getByLabel('Paid by').selectOption('bank_transfer');
  await page.getByRole('button', { name: 'Record expense' }).last().click();
  await page.getByTestId('expense-total').getByText('$307.50').waitFor(T);
  await page.getByRole('heading', { name: 'By category' }).waitFor(T);
  await shot('C1-expenses');
});
await step('void the cash expense: the money goes back to the till', async () => {
  await page.getByRole('cell', { name: 'Delivery to customer' }).click();
  await page.getByRole('button', { name: 'Void expense' }).click();
  await page.getByLabel('Reason for voiding').fill('Customer paid for delivery');
  await page.getByRole('button', { name: 'Confirm void' }).click();
  await page.getByText('Expense voided').waitFor(T);
  await page.getByTestId('expense-total').getByText('$300.00').waitFor(T);
});

section('Reports');
await step('sales report shows today’s takings', async () => {
  await nav('Reports');
  await page.getByRole('button', { name: 'Today' }).click();
  await page.getByTestId('gross-sales').getByText('$18.00').waitFor(T);
  await page.getByRole('cell', { name: 'Cash' }).waitFor(T);
  await shot('C2-reports-sales');
});
await step('profit uses the cost price: 15 × (1.20 − 0.80) = 6.00', async () => {
  await page.getByRole('tab', { name: 'Products & profit' }).click();
  await page.getByTestId('gross-profit').getByText('$6.00').waitFor(T);
});
await step('stock value at cost: 85 × 0.80 = 68.00, and CSV export downloads', async () => {
  await page.getByRole('tab', { name: 'Stock' }).click();
  await page.getByTestId('stock-value').getByText('$68.00').waitFor(T);
  const [dl] = await Promise.all([page.waitForEvent('download', T), page.getByRole('button', { name: 'Export CSV' }).click()]);
  if (!dl.suggestedFilename().startsWith('stock-on-hand-')) throw new Error(`bad file name ${dl.suggestedFilename()}`);
});

section('Users & roles');
await step('create a cashier (password rules enforced in the form)', async () => {
  await nav('Users & roles');
  await page.getByRole('button', { name: 'New user' }).click();
  await page.getByLabel('Full name').fill('Tafadzwa Cashier');
  await page.getByLabel('Username').fill('tafadzwa');
  await page.getByLabel('Temporary password').fill('short');
  await page.getByLabel('Confirm password').fill('short');
  await page.getByRole('button', { name: 'Create user' }).click();
  await page.getByText(/at least 15 characters \(a short/).waitFor(T);
  await page.getByLabel('Temporary password').fill(PW);
  await page.getByLabel('Confirm password').fill(PW);
  await page.getByRole('button', { name: 'Create user' }).click();
  await page.getByText('Choose at least one role.').waitFor(T);
  await page.getByRole('group', { name: 'Roles' }).getByLabel(/^Cashier/).check();
  await page.getByRole('button', { name: 'Create user' }).click();
  await page.getByText(/can now sign in as “tafadzwa”/).waitFor(T);
  await page.getByRole('cell', { name: 'Tafadzwa Cashier' }).waitFor(T);
});
await step('reset their password: they must choose a new one at sign-in', async () => {
  await page.getByRole('cell', { name: 'Tafadzwa Cashier' }).click();
  await page.getByLabel('Temporary password').fill('Temporary-Password-2026');
  await page.getByRole('button', { name: 'Reset password' }).click();
  await page.getByText(/must choose a new one at the next sign-in/).waitFor(T);
  await page.getByRole('button', { name: 'Close' }).click();
});
await step('built-in roles are read-only; copy Cashier into a custom role with “view expenses”', async () => {
  await page.getByRole('tab', { name: 'Roles & permissions' }).click();
  await page.getByRole('cell', { name: /^Cashier/ }).click();
  await page.getByText(/Built-in roles cannot be changed/).waitFor(T);
  await page.getByRole('button', { name: 'Copy as new role' }).click();
  await page.getByLabel('Role name').fill('Senior cashier');
  await page.getByRole('dialog').getByLabel(/^View expenses/i).check();
  if (!(await page.getByRole('dialog').getByLabel(/^Manage roles/i).isDisabled())) throw new Error('owner-only permission is selectable');
  await page.getByRole('button', { name: 'Create role' }).click();
  await page.getByText('Role “Senior cashier” created').waitFor(T);
  const role = (await api('/roles', { token })).find((r) => r.name === 'Senior cashier');
  const keys = role.permissions.map((p) => p.permission_key);
  if (!keys.includes('expenses.view') || !keys.includes('sales.checkout')) throw new Error(`permissions not copied: ${keys}`);
});
await step('give the user the custom role instead of Cashier', async () => {
  await page.getByRole('tab', { name: 'Users' }).click();
  await page.getByRole('cell', { name: 'Tafadzwa Cashier' }).click();
  const roles = page.getByRole('dialog').getByRole('group', { name: 'Roles' });
  await roles.getByLabel(/^Senior cashier/).check();
  await roles.getByLabel(/^Cashier/).uncheck();
  await page.getByRole('button', { name: 'Save roles' }).click();
  await page.getByText('Roles updated').waitFor(T);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('cell', { name: 'Senior cashier' }).waitFor(T);
});
let mutare;
await step('limit the cashier to one branch; the list shows where each person works', async () => {
  mutare = await api('/locations', { method: 'POST', token, body: { name: 'Mutare Branch', code: 'MUT', location_type: 'store' } });
  await api('/cash-registers', { method: 'POST', token, body: { location_id: mutare.id, code: 'M1', name: 'Mutare till' } });
  await page.reload();
  await page.getByRole('cell', { name: 'Tafadzwa Cashier' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Works at').selectOption('some');
  await dlg.getByRole('button', { name: 'Save branches' }).click();
  await page.getByText('Choose at least one branch.').waitFor(T);
  await dlg.getByRole('group', { name: 'Branches' }).getByLabel('Mutare Branch').check();
  await dlg.getByRole('button', { name: 'Save branches' }).click();
  await page.getByText('Branches updated').waitFor(T);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('cell', { name: 'Mutare Branch' }).waitFor(T);
  await page.getByRole('cell', { name: 'All branches' }).first().waitFor(T);
  await page.getByRole('cell', { name: 'owner', exact: true }).click();
  await page.getByRole('dialog').getByText(/Username/).waitFor(T);
  if (await page.getByRole('dialog').getByRole('button', { name: 'Save branches' }).count()) throw new Error('you can limit your own branches');
  await page.getByRole('button', { name: 'Close' }).click();
  await shot('A7-user-branches');
});

await step('reports and the dashboard filter by branch; VAT payable is for the whole business only', async () => {
  await nav('Reports');
  await page.getByRole('button', { name: 'Today' }).click();
  await page.getByTestId('gross-sales').getByText('$18.00').waitFor(T);
  await page.getByLabel('Branch').selectOption({ label: 'Mutare Branch' });
  await page.getByTestId('gross-sales').getByText('$0.00').waitFor(T);
  await page.getByRole('tab', { name: 'VAT' }).click();
  await page.getByText('This is the VAT on this branch’s sales only').waitFor(T);
  await page.getByTestId('vat-payable').getByText('—').waitFor(T);
  await shot('C2b-reports-branch');
  await page.getByLabel('Branch').selectOption({ label: 'All branches' });
  await page.getByText('This is the VAT on this branch’s sales only').waitFor({ state: 'detached', ...T });
  await nav('Dashboard');
  await page.locator('.stat', { hasText: 'Sales today' }).getByText('$18.00').waitFor(T);
  await page.getByLabel('Branch').selectOption({ label: 'Mutare Branch' });
  await page.locator('.page-header p').getByText(/Trading today · .* · Mutare Branch/).waitFor(T);
  await page.locator('.stat', { hasText: 'Sales today' }).getByText('$0.00').waitFor(T);
  await page.getByLabel('Branch').selectOption({ label: 'All branches' });
  await page.locator('.stat', { hasText: 'Sales today' }).getByText('$18.00').waitFor(T);
});

section('Settings');
await step('rename the shop: the new name shows in the top bar', async () => {
  await nav('Settings');
  await page.getByTestId('settings-company-id').getByText(companyId).waitFor(T);
  await page.getByLabel('Shop name').fill(`Chimp Bakery ${sfx}`);
  await page.getByRole('button', { name: 'Save shop details' }).click();
  await page.getByText('Shop details saved').waitFor(T);
  await page.getByRole('banner').getByText(`Chimp Bakery ${sfx}`).waitFor(T);
  await page.getByTestId('sidebar-brand').getByText(`Chimp Bakery ${sfx}`).waitFor(T);
  await shot('C3-settings');
});

await step('the sidebar shows the chimp until the shop sets its own logo, then the logo', async () => {
  const brand = page.getByTestId('sidebar-brand').getByRole('img');
  if (!(await brand.getAttribute('src'))?.endsWith('/chimppos-mark.svg')) throw new Error('no logo yet: the chimp should show');
  await page.getByLabel('Logo image file').setInputFiles(new URL('./fixtures/logo.png', import.meta.url).pathname);
  await page.getByText('Logo saved').waitFor(T);
  await page.getByTestId('sidebar-brand').getByRole('img', { name: `Chimp Bakery ${sfx} logo` }).waitFor(T);
  if (!(await brand.getAttribute('src'))?.startsWith('data:image/png;base64,')) throw new Error('the sidebar should show the uploaded logo');
  await page.getByTestId('logo-preview').and(page.getByRole('img', { name: 'Your logo' })).waitFor(T);
  await shot('C3b-logo');
  await page.reload();
  await page.getByTestId('sidebar-brand').getByRole('img', { name: `Chimp Bakery ${sfx} logo` }).waitFor(T);
  await nav('Settings');
  await page.getByRole('button', { name: 'Remove logo' }).click();
  await page.getByText('Logo removed').waitFor(T);
  await page.getByTestId('sidebar-brand').getByRole('img', { name: 'ChimpPOS' }).waitFor(T);
});

section('Sync issues');
await step('a rejected offline sale is listed with its reason', async () => {
  await nav('Sync issues');
  await page.getByRole('cell', { name: 'Sale' }).waitFor(T);
  await page.getByRole('cell', { name: 'tablet-1' }).click();
  await page.getByText('INSUFFICIENT_STOCK').waitFor(T);
  await page.getByText('"quantity": "200"').waitFor(T);
});
await step('retry fails until the stock is fixed, then applies', async () => {
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText(/Still failing|not enough stock/i).waitFor(T);
  await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: variant.id, movement_type: 'adjustment_in', quantity_delta: '200', idempotency_key: crypto.randomUUID() } });
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText('Applied', { exact: true }).waitFor(T);
  await page.getByText('No sync problems').waitFor(T);
});

section('Audit log');
await step('the audit log shows who did what', async () => {
  await nav('Audit log');
  await page.getByRole('cell', { name: 'Olivia Owner' }).first().waitFor(T);
  await page.getByRole('cell', { name: /expenses › \d+ › void/ }).waitFor(T);
  await shot('C4-audit');
});

section('Connect a phone');
await step('Settings shows a connect code for the phone app, with the server’s network address', async () => {
  await nav('Settings');
  const card = page.getByRole('region', { name: 'Connect a phone' });
  await card.getByText(/which a phone cannot use/).waitFor(T);
  await card.getByText('Enter the server address to show the code').waitFor(T);
  await card.getByLabel('Server address for phones').fill('localhost:3000');
  await card.getByText(/Phones cannot use this computer’s own address/).waitFor(T);
  await card.getByLabel('Server address for phones').fill('192.168.1.5:3000');
  const img = card.getByRole('img', { name: 'Connect code for the phone app' });
  await img.waitFor(T);
  const code = await img.getAttribute('data-code');
  const want = `chimppos://connect?server=${encodeURIComponent('http://192.168.1.5:3000')}&company=${companyId}`;
  if (code !== want) throw new Error(`code ${code} != ${want}`);
  await card.getByTestId('shop-id').getByText(companyId).waitFor(T);
  await shot('C5-connect-phone');
  await card.getByTestId('qr-larger').click();
  const large = page.getByTestId('qr-large');
  await large.waitFor(T);
  const box = await large.boundingBox();
  if (!box || box.width < 400) throw new Error(`the larger code is only ${box?.width}px wide`);
  if ((await large.getAttribute('src')) !== (await img.getAttribute('src'))) throw new Error('the larger code is a different code');
  await shot('C5b-connect-phone-large');
  await page.keyboard.press('Escape');
  await large.waitFor({ state: 'detached', ...T });
});

section('Cashier view');
await step('the cashier must change the reset password, then sees only their menu', async () => {
  page = await openAs(companyId, 'tafadzwa', 'Temporary-Password-2026');
  await page.getByRole('heading', { name: 'Choose a new password' }).waitFor(T);
  await page.getByLabel('Temporary password').fill('Temporary-Password-2026');
  await page.getByLabel('New password', { exact: true }).fill(`${PW}-tz`);
  await page.getByLabel('Confirm new password').fill(`${PW}-tz`);
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByRole('link', { name: 'Expenses' }).waitFor(T);
  for (const hidden of ['Reports', 'Users & roles', 'Audit log', 'Purchase orders']) {
    if (await page.getByRole('link', { name: hidden, exact: true }).count()) throw new Error(`cashier sees ${hidden}`);
  }
  await nav('Expenses');
  await page.getByRole('cell', { name: 'November rent' }).waitFor(T);
  if (await page.getByRole('button', { name: 'Record expense' }).count()) throw new Error('cashier can record expenses');
});
await step('working only at Mutare, the cashier sees only Mutare’s till', async () => {
  await nav('Cash registers');
  await page.getByText('Mutare till').first().waitFor(T);
  if (await page.getByText('Counter', { exact: true }).count()) throw new Error('the other branch’s till is listed');
});
void ctx;
await finish();
