// Two currencies: a USD shop that also sells in ZiG (ZWG). Rates, the till's currency switch,
// re-pricing when the rate changes, ZiG cash in the till and the cash-up, receipts, history, reports.
//   node e2e/currency.mjs   (backend running; `npm run build` done)
import { T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Currency Shop');
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const loc = (await api('/locations', { token }))[0].id;
const p = await api('/products', { method: 'POST', token, body: { name: 'Cooking Oil', variant: { name: '2L', sku: `OIL-${sfx}`, unit_id: each.id, selling_price: '4.50', cost_price: '3.60' } } });
const vid = (await api(`/products/${p.id ?? p.product.id}/variants`, { token }))[0].id;
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: vid, movement_type: 'adjustment_in', quantity_delta: '50', idempotency_key: crypto.randomUUID() } });
const reg = await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'T1', name: 'Till 1' } });

await startBrowser();
const page = await openAs(companyId, 'owner');
const cartTotal = () => page.getByTestId('cart-total');

section('Settings → Currencies');
await step('add ZiG and set the day’s rate', async () => {
  await nav('Settings');
  const card = page.getByRole('region', { name: 'Currencies' });
  await card.getByText('Only USD is accepted.').waitFor(T);
  await card.getByRole('button', { name: 'Accept another currency' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Currency code').fill('ZWG');
  await dlg.getByRole('button', { name: 'Add' }).click();
  await page.getByText('ZWG added').waitFor(T);
  await card.getByText('No rate yet').waitFor(T);
  await card.getByRole('button', { name: 'Set rate' }).click();
  await page.getByRole('dialog').getByLabel('ZWG per 1 USD').fill('abc');
  await page.getByRole('dialog').getByRole('button', { name: 'Set rate' }).click();
  await page.getByRole('dialog').getByText(/Enter the rate as a positive number/).waitFor(T);
  await page.getByRole('dialog').getByLabel('ZWG per 1 USD').fill('26.75');
  await page.getByRole('dialog').getByLabel('Source or note').fill('RBZ interbank');
  await page.getByRole('dialog').getByRole('button', { name: 'Set rate' }).click();
  await card.getByTestId('rate-ZWG').getByText('1 USD = 26.75 ZWG').waitFor(T);
  await shot('C1-currencies');
});

section('Till with two currencies');
await step('open the till with a USD and a ZiG float', async () => {
  await nav('Cash registers');
  await page.getByRole('button', { name: 'Use this register on this computer' }).click();
  await page.getByRole('button', { name: 'Open shift' }).click();
  await page.getByLabel('Opening float (USD)', { exact: true }).fill('20');
  await page.getByLabel('Opening float (ZWG)', { exact: true }).fill('500');
  await page.getByRole('button', { name: 'Open shift' }).last().click();
  await page.getByTestId('expected-cash').getByText('$20.00').waitFor(T);
  await page.getByTestId('expected-cash-ZWG').getByText('ZWG 500.00').waitFor(T);
});
await step('switch the sale to ZiG: prices convert at the rate (4.50 × 26.75 = 120.38)', async () => {
  await nav('Sell');
  await page.getByRole('group', { name: 'Sale currency' }).getByRole('button', { name: 'ZWG' }).click();
  await page.getByRole('button', { name: 'Add Cooking Oil 2L' }).getByText('ZWG 120.38').waitFor(T);
  await page.getByRole('button', { name: 'Add Cooking Oil 2L' }).click();
  await page.getByRole('button', { name: 'Add Cooking Oil 2L' }).click();
  await cartTotal().getByText('ZWG 240.76').waitFor(T);
  await page.getByTestId('sale-rate').getByText('1 USD = 26.75 ZWG').waitFor(T);
  await shot('C2-till-zig');
});
await step('switching back to USD re-prices the cart', async () => {
  await page.getByRole('group', { name: 'Sale currency' }).getByRole('button', { name: 'USD' }).click();
  await cartTotal().getByText('$9.00').waitFor(T);
  await page.getByRole('group', { name: 'Sale currency' }).getByRole('button', { name: 'ZWG' }).click();
  await cartTotal().getByText('ZWG 240.76').waitFor(T);
});
await step('pay in ZiG cash with change; the receipt shows the rate', async () => {
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('dialog').getByText('Take payment: ZWG 240.76').waitFor(T);
  await page.getByLabel('Cash given').fill('300');
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('change-due').getByText('ZWG 59.24').waitFor(T);
  const r = page.getByTestId('receipt');
  await r.getByText('1 USD = 26.75 ZWG').waitFor(T);
  await r.getByText('ZWG 240.76').first().waitFor(T);
  await shot('C3-receipt-zig');
  await page.getByRole('button', { name: 'New sale' }).click();
});
await step('a sale in USD on the same till', async () => {
  await page.getByRole('button', { name: 'Add Cooking Oil 2L' }).click();
  await cartTotal().getByText('$4.50').waitFor(T);
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByLabel('Cash given').fill('5');
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('change-due').getByText('$0.50').waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
});

section('The rate changes');
await step('a new rate set while a ZiG sale is open: checkout refuses, the cart re-prices, the retry goes through', async () => {
  await page.getByRole('group', { name: 'Sale currency' }).getByRole('button', { name: 'ZWG' }).click();
  await page.getByRole('button', { name: 'Add Cooking Oil 2L' }).click();
  await cartTotal().getByText('ZWG 120.38').waitFor(T);
  await api('/currencies/ZWG/rates', { method: 'POST', token, body: { rate: '27' } });
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('button', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByText(/The exchange rate has just changed/).waitFor(T);
  await cartTotal().getByText('ZWG 121.50').waitFor(T);
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('receipt').getByText('1 USD = 27 ZWG').waitFor(T);
  await page.getByRole('button', { name: 'New sale' }).click();
});

section('Cash-up per currency');
await step('the till shows a separate ZiG drawer; closing asks for both counts', async () => {
  await nav('Cash registers');
  // USD: 20 + 4.50 ; ZiG: 500 + 240.76
  await page.getByTestId('expected-cash').getByText('$24.50').waitFor(T);
  await page.getByTestId('expected-cash-ZWG').getByText('ZWG 740.76').waitFor(T);
  await page.getByRole('button', { name: 'Close shift' }).click();
  await page.getByLabel('Counted cash (USD)', { exact: true }).fill('24.50');
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  await page.getByText('Enter the ZWG cash you counted too.').waitFor(T);
  await page.getByLabel('Counted cash (ZWG)', { exact: true }).fill('740');
  await page.getByRole('button', { name: 'Close shift' }).last().click();
  await page.getByTestId('closed-ZWG').getByText('ZWG 0.76 short').waitFor(T);
  await shot('C4-cashup');
});

section('History and reports');
await step('sales history shows each sale in its own currency, with its rate', async () => {
  await nav('Sales history');
  await page.getByRole('cell', { name: 'ZWG 240.76' }).waitFor(T);
  await page.getByRole('cell', { name: '$4.50' }).waitFor(T);
  await page.getByRole('cell', { name: '#1', exact: true }).click();
  await page.getByTestId('sale-rate').getByText('1 USD = 26.75 ZWG').waitFor(T);
  await page.getByRole('button', { name: 'Close' }).last().click();
});
await step('reports convert to USD; payments are split by currency', async () => {
  await nav('Reports');
  await page.getByRole('button', { name: 'Today' }).click();
  const t = page.getByRole('table', { name: 'By payment method' });
  await t.getByRole('cell', { name: 'ZWG', exact: true }).first().waitFor(T);
  await t.getByRole('cell', { name: 'ZWG 240.76' }).waitFor(T);
  await t.getByRole('cell', { name: 'USD', exact: true }).waitFor(T);
  await nav('Dashboard');
  await page.getByText(/includes ZWG\s362\.26/).waitFor(T);
});

void ctx;
await finish();
