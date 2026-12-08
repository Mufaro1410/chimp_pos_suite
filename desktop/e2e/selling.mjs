// Selling suite: cash registers, the till (POS), sales history, returns, refunds, voids, permissions.
//   node e2e/selling.mjs   (backend running; `npm run build` done)
import { PW, T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Selling Shop');
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const loc = (await api('/locations', { token }))[0].id;
const product = await api('/products', { method: 'POST', token, body: {
  name: 'Mazoe Orange', variant: { name: '2L', sku: `MZ2-${sfx}`, barcode: `600${sfx}`, unit_id: each.id, selling_price: '4.50', cost_price: '3.00' },
} });
const pid = product.id ?? product.product.id;
const v2 = await api(`/products/${pid}/variants`, { method: 'POST', token, body: { name: '500ml', sku: `MZ5-${sfx}`, unit_id: each.id, selling_price: '1.50', cost_price: '1.00' } });
const variants = await api(`/products/${pid}/variants`, { token });
for (const v of variants) {
  await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: v.id, movement_type: 'adjustment_in', quantity_delta: '50', idempotency_key: crypto.randomUUID() } });
}
void v2;
const customer = await api('/customers', { method: 'POST', token, body: { name: 'Tendai Moyo', phone: '0772000111' } });
await api(`/customers/${customer.id}/credit-policy`, { method: 'PATCH', token, body: { expected_version: customer.version, credit_enabled: true, credit_limit: '100', payment_terms_days: 30 } });
const roles = await api('/roles', { token });
await api('/users', { method: 'POST', token, body: { name: 'Chipo Cashier', username: 'chipo', initial_password: PW, role_ids: [roles.find((r) => r.role_key === 'cashier').id] } });

await startBrowser();
const page = await openAs(companyId, 'owner');
const money = (s) => page.getByText(s, { exact: true });

section('Cash registers');
await step('create a register and use it on this computer', async () => {
  await nav('Cash registers');
  await page.getByText('No cash registers yet').waitFor(T);
  await page.getByRole('button', { name: 'New register' }).click();
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByText('Name and code are required.').waitFor(T);
  await page.getByLabel('Name').fill('Front counter');
  await page.getByLabel('Code').fill('R1');
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByRole('button', { name: 'Use this register on this computer' }).click();
  await page.getByText('This computer', { exact: true }).waitFor(T);
});
await step('open the shift with a float', async () => {
  await page.getByRole('button', { name: 'Open shift' }).click();
  await page.getByLabel('Opening float').fill('abc');
  await page.getByRole('button', { name: 'Open shift' }).last().click();
  await page.getByText('Enter the cash in the drawer').waitFor(T);
  await page.getByLabel('Opening float').fill('50');
  await page.getByRole('button', { name: 'Open shift' }).last().click();
  await page.getByTestId('expected-cash').getByText('$50.00').waitFor(T);
  await shot('A1-register-open');
});

section('Point of sale');
await step('click products into the cart; quantities merge', async () => {
  await nav('Sell');
  await page.getByText('Front counter: open').waitFor(T);
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByLabel('Quantity of Mazoe Orange').waitFor(T);
  if ((await page.getByLabel('Quantity of Mazoe Orange').inputValue()) !== '2') throw new Error('quantity did not merge');
  await page.getByTestId('cart-total').getByText('$9.00').waitFor(T);
});
await step('scanning a barcode (search + Enter) adds the exact variant', async () => {
  const box = page.getByLabel('Find or scan a product');
  await box.fill(`MZ5-${sfx}`);
  await box.press('Enter');
  await page.getByTestId('cart-total').getByText('$10.50').waitFor(T);
  if ((await page.getByTestId('cart-line').count()) !== 2) throw new Error('expected 2 cart lines');
});
await step('fractional quantity is refused for a whole-unit product', async () => {
  await page.getByLabel('Quantity of Mazoe Orange').first().fill('1.5');
  await page.getByText(/Whole numbers only/).waitFor(T);
  await page.getByLabel('Quantity of Mazoe Orange').first().fill('2');
});
await step('cash sale: change is worked out and a receipt is shown', async () => {
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByLabel('Cash given').fill('20');
  await page.getByText('$9.50').first().waitFor(T); // change in the payment summary
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('change-due').getByText('$9.50').waitFor(T);
  await page.getByTestId('receipt').getByText('Receipt #1').waitFor(T);
  await shot('A2-sale-complete');
  await page.getByRole('button', { name: 'Print receipt' }).click();
  if ((await page.evaluate(() => window.__prints)) !== 1) throw new Error('print was not triggered');
  await page.getByRole('button', { name: 'New sale' }).click();
  await page.getByText('The cart is empty').waitFor(T);
});
await step('walk-in sale must be paid in full', async () => {
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByLabel('Amount').fill('2');
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByText(/Walk-in sales must be paid in full/).waitFor(T);
  await page.getByRole('button', { name: 'Back' }).click();
});
await step('split payment: card + cash', async () => {
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByLabel('Amount').fill('2.50');
  await page.getByRole('button', { name: 'Split payment' }).click();
  await page.getByRole('group', { name: 'Payment method' }).nth(1).getByRole('button', { name: 'Card' }).click();
  await page.getByLabel('Reference').fill('APPROVED-1');
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('receipt').getByText('Receipt #2').waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
});
await step('sale on account for a customer with credit', async () => {
  await page.getByRole('button', { name: 'Customer' }).click();
  await page.getByRole('cell', { name: 'Tendai Moyo' }).click();
  await page.getByText('Tendai Moyo').first().waitFor(T);
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: 'Add Mazoe Orange 2L' }).click();
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByLabel('Amount').fill('4');
  await page.getByText('To customer account').waitFor(T);
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('receipt').getByText('On account').waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
  const acct = await api(`/customers/${customer.id}/account`, { token });
  if (acct.balance !== '5.0000') throw new Error(`customer balance ${acct.balance}`);
});
await step('park a sale and resume it from “Parked sales”', async () => {
  await page.getByRole('button', { name: 'Add Mazoe Orange 500ml' }).click();
  await page.getByRole('button', { name: 'Park sale' }).click();
  await page.getByText(/Sale parked as draft/).waitFor(T);
  await page.getByText('The cart is empty').waitFor(T);
  await page.getByRole('button', { name: 'Parked sales' }).click();
  await page.getByRole('dialog').getByRole('cell', { name: '1 × Mazoe Orange' }).click();
  await page.getByText(/Draft #/).waitFor(T);
  await page.getByRole('button', { name: 'Cancel draft' }).click();
  await page.getByText('Draft cancelled').waitFor(T);
});
await step('too much quantity is stopped by the server with a clear message', async () => {
  await page.getByRole('button', { name: 'Add Mazoe Orange 500ml' }).click();
  await page.getByLabel('Quantity of Mazoe Orange').fill('999');
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByText(/not enough stock/).waitFor(T);
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Remove Mazoe Orange' }).click();
});

section('Sales history');
await step('history lists the completed sales', async () => {
  await nav('Sales history');
  await page.getByRole('cell', { name: '#1', exact: true }).waitFor(T);
  await page.getByRole('cell', { name: '#3', exact: true }).waitFor(T);
});
await step('return one item and refund it in cash', async () => {
  await page.getByRole('cell', { name: '#1', exact: true }).click();
  await page.getByRole('button', { name: 'Return items' }).click();
  await page.getByLabel('Return quantity of Mazoe Orange').first().fill('5');
  await page.getByRole('button', { name: 'Record return' }).click();
  await page.getByText(/can still be returned/).waitFor(T);
  await page.getByLabel('Return quantity of Mazoe Orange').first().fill('1');
  await page.getByRole('button', { name: 'Record return' }).click();
  await page.getByText('Give a reason for the return.').waitFor(T);
  await page.getByLabel('Reason').fill('Leaking bottle');
  await page.getByRole('button', { name: 'Record return' }).click();
  await page.getByRole('heading', { name: 'Refund the customer' }).waitFor(T);
  await page.getByRole('button', { name: 'Pay refund' }).click();
  await page.getByText('Refund recorded').waitFor(T);
  await page.getByText('1 returned').waitFor(T);
  await shot('A3-sale-with-return');
  await page.getByRole('button', { name: 'Close' }).last().click();
});
await step('void a card sale: status becomes voided', async () => {
  await page.getByRole('cell', { name: '#2', exact: true }).click();
  await page.getByRole('button', { name: 'Void sale' }).click();
  await page.getByRole('button', { name: 'Void and refund' }).click();
  await page.getByText('Give a reason for voiding.').waitFor(T);
  await page.getByLabel('Reason').fill('Wrong items rung up');
  await page.getByRole('button', { name: 'Void and refund' }).click();
  await page.getByText('Sale #2 voided').waitFor(T);
  await page.getByRole('dialog').getByText('Voided', { exact: true }).waitFor(T);
  await page.getByRole('button', { name: 'Close' }).last().click();
});
await step('a return on a sale partly on account comes off what the customer owes, not out of the till', async () => {
  // sale #3: 2 × $4.50 = $9.00, $4.00 paid in cash, $5.00 on Tendai's account
  await page.getByRole('cell', { name: '#3', exact: true }).click();
  await page.getByRole('button', { name: 'Return items' }).click();
  await page.getByLabel('Return quantity of Mazoe Orange').first().fill('1');
  await page.getByLabel('Reason').fill('Too sweet');
  await page.getByRole('button', { name: 'Record return' }).click();
  await page.getByText(/Return recorded: US\$4\.50 came off .*account/).waitFor(T);
  await page.getByRole('dialog').getByText('Still owed on this sale').waitFor(T);
  await page.getByRole('dialog').getByText('Off the account').waitFor(T);
  if (await page.getByRole('heading', { name: 'Refund the customer' }).count()) throw new Error('offered a money refund');
  const acct = await api(`/customers/${customer.id}/account`, { token });
  if (acct.balance !== '0.5000') throw new Error(`customer balance ${acct.balance}`);
  await page.getByRole('button', { name: 'Close' }).last().click();
});

section('Closing the shift');
await step('expected cash = float + cash sales − cash refunds − cash void refunds', async () => {
  // float 50 + sale#1 10.50 + sale#2 cash 2.50 + sale#3 cash 4.00 − return refund 4.50 − void refund 2.50 = 60.00
  await nav('Cash registers');
  await page.getByTestId('expected-cash').getByText('$60.00').waitFor(T);
});
await step('cash drop and close with a count: shortfall is reported', async () => {
  await page.getByRole('button', { name: 'Cash in / out' }).click();
  await page.getByLabel('Type').selectOption('cash_drop');
  await page.getByLabel('Amount').fill('20');
  await page.getByRole('button', { name: 'Record' }).click();
  await page.getByTestId('expected-cash').getByText('$40.00').waitFor(T);
  await page.getByRole('button', { name: 'Close shift' }).click();
  await page.getByLabel('Counted cash').fill('39.50');
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  await page.getByText('$0.50 short').waitFor(T);
  await page.getByRole('heading', { name: 'Recent shifts' }).waitFor(T);
  await shot('A4-shift-closed');
});
await step('with the register closed, the till refuses cash but accepts card', async () => {
  await nav('Sell');
  await page.getByText('Front counter: closed').waitFor(T);
  await page.getByRole('button', { name: 'Add Mazoe Orange 500ml' }).click();
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Cash' }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByText(/is closed: open the shift/).waitFor(T);
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Mobile money' }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('receipt').waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
});

section('Cashier');
await step('a cashier can sell but cannot change prices or void', async () => {
  const p = await openAs(companyId, 'chipo');
  await nav('Sell');
  await p.getByRole('button', { name: 'Add Mazoe Orange 500ml' }).click();
  await p.getByLabel('Quantity of Mazoe Orange').waitFor(T);
  if (await p.getByLabel('Price of Mazoe Orange').count()) throw new Error('cashier can edit prices');
  await nav('Sales history');
  await p.getByRole('cell', { name: '#1', exact: true }).click();
  await p.getByRole('button', { name: 'Print receipt' }).waitFor(T);
  if (await p.getByRole('button', { name: 'Void sale' }).count()) throw new Error('cashier sees void');
  if (await p.getByRole('button', { name: 'Return items' }).count()) throw new Error('cashier sees return');
});
section('Receipt printer');
await step('in a browser only the print dialog is offered; the test page prints through it', async () => {
  const page = await openAs(companyId, 'owner');
  await nav('Settings');
  const card = page.getByRole('region', { name: 'Receipt printer' });
  await card.getByText(/needs the ChimpPOS desktop app/).waitFor(T);
  const opts = card.getByLabel('Connection').locator('option');
  if ((await opts.count()) !== 4) throw new Error('expected 4 connection types');
  for (const label of ['Network receipt printer (IP address)', 'USB or serial port']) {
    if (!(await card.getByLabel('Connection').locator('option', { hasText: label }).isDisabled())) throw new Error(`${label} should be disabled in a browser`);
  }
  const before = await page.evaluate(() => window.__prints ?? 0);
  await card.getByRole('button', { name: 'Print a test page' }).click();
  await page.waitForFunction((n) => (window.__prints ?? 0) === n + 1, before, T);
  await card.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Printer settings saved for this computer').waitFor(T);
});

void money;
await finish();
