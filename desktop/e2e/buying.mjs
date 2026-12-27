// Suppliers, purchasing and customer accounts suite.
//   node e2e/buying.mjs   (backend running; `npm run build` done)
import { PW, T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Buying Shop');
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const loc = (await api('/locations', { token }))[0].id;
const prod = await api('/products', { method: 'POST', token, body: { name: 'Cooking Oil', variant: { name: '2L', sku: `OIL-${sfx}`, unit_id: each.id, selling_price: '5.00', cost_price: '3.50' } } });
const pid = prod.id ?? prod.product.id;
const variant = (await api(`/products/${pid}/variants`, { token }))[0];
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: variant.id, movement_type: 'adjustment_in', quantity_delta: '10', idempotency_key: crypto.randomUUID() } });
const reg = await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'R1', name: 'Counter' } });
await api(`/cash-registers/${reg.id}/sessions`, { method: 'POST', token, body: { opening_float: '100' } });
const roles = await api('/roles', { token });
await api('/users', { method: 'POST', token, body: { name: 'Mary Manager', username: 'mary', initial_password: PW, role_ids: [roles.find((r) => r.role_key === 'manager').id] } });
const stockOf = async () => (await api(`/inventory/stock?variant_id=${variant.id}&location_id=${loc}`, { token }))[0].quantity_on_hand;

await startBrowser();
let page = await openAs(companyId, 'owner');
// This computer is register R1 (the till setting lives in local storage).
await page.evaluate(([c, r]) => localStorage.setItem(`chimppos.till.${c}`, String(r)), [companyId, reg.id]);
await page.reload();
await page.getByRole('navigation').first().waitFor(T);

section('Suppliers');
await step('create a supplier (validation first)', async () => {
  await nav('Suppliers');
  await page.getByText('No suppliers yet').waitFor(T);
  await page.getByRole('button', { name: 'New supplier' }).click();
  await page.getByRole('button', { name: 'Add supplier' }).click();
  await page.getByText('Enter a name.').waitFor(T);
  await page.getByLabel('Name', { exact: true }).fill('Olivine Industries');
  await page.getByLabel('Contact person').fill('Mr Dube');
  await page.getByLabel('Payment terms (days)').fill('30');
  await page.getByRole('button', { name: 'Add supplier' }).click();
  await page.getByRole('heading', { name: 'Olivine Industries' }).waitFor(T);
  await page.getByText('Nothing outstanding').waitFor(T);
  await page.getByRole('button', { name: 'Close' }).click();
});

section('Purchase orders');
await step('create a draft order: supplier, product, quantity, cost', async () => {
  await nav('Purchase orders');
  await page.getByRole('button', { name: 'New order' }).click();
  await page.getByRole('button', { name: /Save as draft/ }).click();
  await page.getByText('Choose a supplier.').waitFor(T);
  await page.getByRole('button', { name: 'Choose supplier' }).click();
  await page.getByRole('cell', { name: 'Olivine Industries' }).click();
  await page.getByRole('button', { name: 'Add product' }).click();
  await page.getByRole('cell', { name: /Cooking Oil/ }).click();
  await page.getByLabel('Order cost of Cooking Oil — 2L').waitFor(T);
  if ((await page.getByLabel('Order cost of Cooking Oil — 2L').inputValue()) !== '3.5') throw new Error('cost not prefilled from the variant');
  await page.getByLabel('Order quantity of Cooking Oil — 2L').fill('24');
  await page.getByLabel('Order cost of Cooking Oil — 2L').fill('3.25');
  await page.getByRole('button', { name: /Save as draft \(US\$78\.00\)/ }).click();
  await page.getByText('Draft PO #1 created').waitFor(T);
  await page.getByRole('heading', { name: 'PO #1 · Olivine Industries' }).waitFor(T);
});
await step('place the order', async () => {
  await page.getByRole('button', { name: 'Place order' }).click();
  await page.getByRole('dialog').locator('.badge', { hasText: /^Ordered$/ }).waitFor(T);
});
await step('receive part of the delivery, then the rest; stock follows', async () => {
  await page.getByRole('button', { name: 'Receive goods' }).click();
  await page.getByLabel('Received quantity of Cooking Oil 2L').fill('30');
  await page.getByRole('button', { name: 'Receive into stock' }).click();
  await page.getByText(/Only 24 of Cooking Oil is still to come/).waitFor(T);
  await page.getByLabel('Received quantity of Cooking Oil 2L').fill('10');
  await page.getByRole('button', { name: 'Receive into stock' }).click();
  await page.getByText(/Delivery received \(GRN #1\)/).waitFor(T);
  await page.getByRole('dialog').locator('.badge', { hasText: /^Partly received$/ }).waitFor(T);
  if ((await stockOf()) !== '20.0000') throw new Error(`stock after part delivery: ${await stockOf()}`);
  await page.getByRole('button', { name: 'Receive goods' }).click();
  await page.getByRole('button', { name: 'Receive into stock' }).click();
  await page.getByRole('cell', { name: 'GRN #2' }).waitFor(T);
  await page.getByRole('dialog').locator('.badge', { hasText: /^Received$/ }).waitFor(T);
  if ((await stockOf()) !== '34.0000') throw new Error(`stock after full delivery: ${await stockOf()}`);
  await shot('B1-po-received');
});
await step('record the supplier invoice from the order (lines prefilled)', async () => {
  await page.getByRole('button', { name: 'Record supplier invoice' }).click();
  await page.getByLabel('Line description').waitFor(T);
  await page.waitForFunction(() => document.querySelector('input[aria-label="Line quantity"]')?.value === '24', null, T);
  if ((await page.getByLabel('Line quantity').inputValue()) !== '24') throw new Error('invoice lines not prefilled');
  await page.getByRole('button', { name: /Record invoice/ }).click();
  await page.getByText('Enter the supplier’s invoice number.').waitFor(T);
  await page.getByLabel('Invoice number').fill(`OL-${sfx}`);
  await page.getByLabel('Other charges (delivery etc.)').fill('2');
  await page.getByRole('button', { name: /Record invoice \(US\$80\.00\)/ }).click();
  await page.getByText(`Invoice OL-${sfx} recorded`).waitFor(T);
  await page.getByRole('button', { name: 'Close' }).last().click();
});

section('Supplier account');
await step('balance shows what we owe; pay part by bank transfer', async () => {
  await nav('Suppliers');
  await page.getByRole('cell', { name: 'Olivine Industries' }).click();
  await page.getByTestId('party-balance').getByText('$80.00').waitFor(T);
  await page.getByRole('button', { name: 'Pay supplier' }).click();
  await page.getByLabel('Amount').fill('50');
  await page.getByLabel('Method').selectOption('bank_transfer');
  await page.getByLabel('Reference').fill('EFT 123');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.getByText('Payment to Olivine Industries recorded').waitFor(T);
  await page.getByTestId('party-balance').getByText('$30.00').waitFor(T);
});
await step('reverse the payment (bounced): balance goes back up', async () => {
  await page.getByRole('row', { name: /Payment made/ }).getByRole('button', { name: 'Reverse' }).click();
  await page.getByLabel('Reason').fill('Payment bounced');
  await page.getByRole('button', { name: 'Reverse payment' }).click();
  await page.locator('.toast', { hasText: 'Payment reversed' }).waitFor(T);
  await page.getByTestId('party-balance').getByText('$80.00').waitFor(T);
  // the invoice is unpaid again: total 80, paid 0, outstanding 80
  await page.getByRole('row', { name: new RegExp(`OL-${sfx} .*\\S*80\\.00 \\S*0\\.00 \\S*80\\.00`) }).waitFor(T);
  await shot('B2-supplier-account');
});
await step('pay from the office safe: "Cash (back office)" needs no till, and Reports → Cash shows it apart', async () => {
  await page.getByRole('button', { name: 'Pay supplier' }).click();
  await page.getByLabel('Amount').fill('20');
  await page.getByLabel('Method').selectOption('cash_office');
  await page.getByText('Cash from or into the office or safe: no till.').waitFor(T);
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.getByText('Payment to Olivine Industries recorded').waitFor(T);
  await page.getByTestId('party-balance').getByText('$60.00').waitFor(T);
  await page.keyboard.press('Escape');
  await nav('Reports');
  await page.getByRole('tab', { name: 'Cash' }).click();
  const t = page.getByRole('table', { name: /Money in and out by method/ });
  await t.getByRole('row', { name: /Cash \(back office\) USD \S*0\.00 \S*0\.00 \S*20\.00 \S*0\.00 [-−]\S*20\.00/ }).waitFor(T);
  await t.getByRole('row', { name: /Bank transfer USD \S*0\.00 \S*0\.00 \S*0\.00 \S*0\.00 \S*0\.00/ }).waitFor(T);
  await shot('B2b-money-by-method');
  await nav('Suppliers');
  await page.getByRole('cell', { name: 'Olivine Industries' }).click();
});
await step('the invoice is listed on the Invoices tab', async () => {
  await page.getByRole('tab', { name: 'Invoices' }).click();
  await page.getByRole('cell', { name: `OL-${sfx}` }).click();
  await page.getByRole('heading', { name: `Invoice OL-${sfx}` }).waitFor(T);
  await page.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('button', { name: 'Close' }).last().click();
});

section('Customers');
let customerId;
await step('create a customer and give them credit terms', async () => {
  await nav('Customers');
  await page.getByRole('button', { name: 'New customer' }).click();
  await page.getByLabel('Name').fill('Rudo Chikwanha');
  await page.getByLabel('Phone').fill('0773555666');
  await page.getByRole('button', { name: 'Add customer' }).click();
  await page.getByRole('heading', { name: 'Rudo Chikwanha' }).waitFor(T);
  await page.getByRole('tab', { name: 'Details & credit' }).click();
  await page.getByLabel('Allow this customer to buy on account').check();
  await page.getByLabel('Credit limit').fill('200');
  await page.getByLabel('Days to pay').fill('14');
  await page.getByRole('button', { name: 'Save credit terms' }).click();
  await page.getByText('Credit terms saved').waitFor(T);
  const list = await api('/customers?search=Rudo', { token });
  customerId = list[0].id;
  if (!list[0].credit_enabled || list[0].credit_limit !== '200.0000') throw new Error('credit terms not saved');
  await page.getByRole('button', { name: 'Close' }).click();
});
await step('two sales on account appear as unpaid; receive cash, oldest first', async () => {
  for (const q of ['4', '6']) {
    const s = await api('/sales', { method: 'POST', token, body: { location_id: loc, customer_id: customerId, items: [{ variant_id: variant.id, quantity: q, unit_price: '5.00' }] } });
    await api(`/sales/${s.id}/checkout`, { method: 'POST', token, body: { expected_version: s.version, idempotency_key: crypto.randomUUID(), payments: [] } });
  }
  await page.getByRole('cell', { name: 'Rudo Chikwanha' }).click();
  await page.getByTestId('party-balance').getByText('$50.00').waitFor(T);
  await page.getByRole('button', { name: 'Receive payment' }).click();
  await page.getByLabel('Amount').fill('25');
  // auto-allocation: first sale (20) fully, second gets 5
  if ((await page.getByLabel('Apply to 1').inputValue()) !== '20') throw new Error('oldest sale not allocated first');
  if ((await page.getByLabel('Apply to 2').inputValue()) !== '5') throw new Error('remainder not allocated to the next sale');
  await page.getByLabel('Method').selectOption('cash');
  await page.getByRole('button', { name: 'Record payment' }).click();
  await page.getByText('Payment from Rudo Chikwanha recorded').waitFor(T);
  await page.getByTestId('party-balance').getByText('$25.00').waitFor(T);
  const summary = await api(`/cash-sessions/${(await api(`/cash-registers/${reg.id}/sessions/open`, { token })).id}/summary`, { token });
  if (summary.total_customer_receipts !== '25.0000') throw new Error('cash receipt did not reach the till');
});
await step('credit note against a sale, then reverse it', async () => {
  await page.getByRole('button', { name: 'Credit note' }).click();
  await page.getByLabel('Amount').fill('5');
  await page.getByLabel('Against sale').selectOption({ index: 1 });
  await page.getByLabel('Reason').fill('Price match');
  await page.getByRole('button', { name: 'Issue credit note' }).click();
  await page.getByText('Credit note issued').waitFor(T);
  await page.getByTestId('party-balance').getByText('$20.00').waitFor(T);
  await page.getByRole('row', { name: /Credit note/ }).getByRole('button', { name: 'Reverse' }).click();
  await page.getByLabel('Reason').fill('Issued by mistake');
  await page.getByRole('button', { name: 'Reverse credit note' }).click();
  await page.locator('.toast', { hasText: 'Credit note reversed' }).waitFor(T);
  await page.getByTestId('party-balance').getByText('$25.00').waitFor(T);
  await shot('B3-customer-account');
  await page.getByRole('button', { name: 'Close' }).click();
});
await step('money received but not applied: balance is right, the payment starts there, and it can be applied to sales', async () => {
  await api(`/customers/${customerId}/payments`, { method: 'POST', token, body: { amount: '10.00', payment_method: 'other', reference: 'EFT 42', idempotency_key: crypto.randomUUID(), allocations: [] } });
  await page.getByRole('cell', { name: 'Rudo Chikwanha' }).click();
  await page.getByTestId('party-balance').getByText('$15.00').waitFor(T);
  await page.getByTestId('party-unapplied').getByText('$10.00').waitFor(T);
  await page.getByText(/is not applied to any sale yet, so the unpaid sales below add up to more/).waitFor(T);
  await page.getByRole('button', { name: 'Receive payment' }).click();
  if ((await page.getByLabel('Amount').inputValue()) !== '15') throw new Error('payment should start at what they owe ($15), not the unpaid sales ($25)');
  await page.getByLabel('Payment', { exact: true }).getByRole('button', { name: 'Apply to sales' }).click();
  await page.getByRole('heading', { name: 'Apply money received from Rudo Chikwanha' }).waitFor(T);
  if ((await page.getByLabel('Apply to 2').inputValue()) !== '10') throw new Error('the $10 should go to the unpaid sale');
  await page.getByRole('button', { name: /^Apply .*10\.00$/ }).click();
  await page.getByText('$10.00 applied to Rudo Chikwanha’s sales').waitFor(T);
  await page.getByTestId('party-balance').getByText('$15.00').waitFor(T);
  await page.getByTestId('party-unapplied').waitFor({ state: 'detached', ...T });
  await page.getByRole('cell', { name: '$15.00' }).first().waitFor(T);
  await shot('B3b-applied');
  await page.getByRole('button', { name: 'Close' }).click();
});

section('Manager');
await step('a manager can order and receive but cannot change customer credit terms', async () => {
  page = await openAs(companyId, 'mary');
  await nav('Purchase orders');
  await page.getByRole('button', { name: 'New order' }).waitFor(T);
  await nav('Customers');
  await page.getByRole('cell', { name: 'Rudo Chikwanha' }).click();
  await page.getByRole('button', { name: 'Receive payment' }).waitFor(T);
  if (await page.getByRole('button', { name: 'Credit note' }).count()) throw new Error('manager sees credit notes');
  await page.getByRole('tab', { name: 'Details & credit' }).click();
  await page.getByText(/Can buy on account up to/).waitFor(T);
  if (await page.getByRole('button', { name: 'Save credit terms' }).count()) throw new Error('manager can edit credit terms');
});
void ctx;
await finish();
