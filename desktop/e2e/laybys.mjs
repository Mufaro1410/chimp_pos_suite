// Lay-by: open one at the till (customer + deposit, change, slip), take payments on the Lay-bys page,
// hand the goods over (a sale with its receipt), cancel another with a full refund, and see the
// lay-by cash in the till's expected cash. Settings → Lay-by holds the shop's rules.
//   node e2e/laybys.mjs   (backend running; `npx vite build` done)
import { T, api, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Lay-by Shop');
const S = sfx.toUpperCase();
const ts = await api('/tax/settings', { token });
await api('/tax/settings', { method: 'PUT', token, body: { expected_version: ts.version, vat_registered: true, tin: '2000123456', vat_number: '220012345', prices_include_tax: true } });
const loc = (await api('/locations', { token }))[0].id;
await api('/fiscal/devices/simulation', { method: 'POST', token, body: { location_id: loc } });
const each = (await api('/units', { token })).find((u) => u.code === 'each');
async function product(name, price, stock) {
  const p = await api('/products', { method: 'POST', token, body: { name, variant: { name: 'Each', sku: `${name.slice(0, 3).toUpperCase()}-${S}`, unit_id: each.id, selling_price: price } } });
  const v = (await api(`/products/${p.id ?? p.product.id}/variants`, { token }))[0];
  await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: v.id, movement_type: 'adjustment_in', quantity_delta: stock, idempotency_key: crypto.randomUUID() } });
  return v;
}
const sofa = await product('Corner sofa', '450.00', '3');
const lamp = await product('Floor lamp', '25.00', '10');
await api('/customers', { method: 'POST', token, body: { name: 'Rudo Moyo', phone: '0772 000 111' } });
const till = await api('/cash-registers', { method: 'POST', token, body: { location_id: loc, code: 'T1', name: 'Front counter' } });
await api(`/cash-registers/${till.id}/sessions`, { method: 'POST', token, body: { opening_float: '50.00' } });
const onHand = async (v) => {
  const rows = await api(`/inventory/stock?location_id=${loc}&limit=200`, { token });
  return Number((rows.items ?? rows).find((r) => r.variant_id === v.id)?.quantity_on_hand ?? 0);
};

await startBrowser();
const page = await openAs(companyId, 'owner');
await page.evaluate(([c, id]) => localStorage.setItem(`chimppos.till.${c}`, String(id)), [companyId, till.id]);
await page.reload();
await page.locator('aside').waitFor(T);

section('The shop’s rules');
await step('Settings → Lay-by: 10% deposit, 90 days to pay', async () => {
  await nav('Settings');
  const card = page.getByLabel('Lay-by rules');
  if ((await card.getByLabel('Minimum deposit (%)').inputValue()) !== '10') throw new Error('deposit is not 10%');
  if ((await card.getByLabel('Days to pay').inputValue()) !== '90') throw new Error('term is not 90 days');
});

section('Opening a lay-by at the till');
await step('cart → Lay-by: the customer is chosen, the minimum deposit is shown', async () => {
  await nav('Sell');
  await page.getByText('Front counter: open').waitFor(T);
  await page.getByRole('button', { name: 'Add Corner sofa' }).click();
  await page.getByRole('button', { name: 'Add Floor lamp' }).click();
  await page.getByTestId('cart-total').getByText('475.00').waitFor(T);
  await page.getByRole('button', { name: 'Lay-by', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Lay-by' });
  await dlg.getByTestId('layby-customer').getByText('None chosen').waitFor(T);
  await dlg.getByText('Minimum deposit (10%)').waitFor(T);
  await dlg.getByText('$47.50').waitFor(T);
  await dlg.getByRole('button', { name: 'Choose customer' }).click();
  await page.getByRole('dialog', { name: 'Choose customer' }).getByRole('cell', { name: 'Rudo Moyo' }).click();
  await page.getByRole('dialog', { name: 'Lay-by' }).getByTestId('layby-customer').getByText('Rudo Moyo · 0772 000 111').waitFor(T);
});
await step('a deposit under the minimum is refused; $100 cash from $120 opens it', async () => {
  const dlg = page.getByRole('dialog', { name: 'Lay-by' });
  await dlg.getByLabel('Deposit').fill('20');
  await dlg.getByRole('button', { name: 'Open lay-by' }).click();
  await dlg.getByText(/The deposit must be at least .*47\.50/).waitFor(T);
  await dlg.getByLabel('Deposit').fill('100');
  await dlg.getByLabel('Cash given').fill('120');
  await dlg.getByText('Still to pay after the deposit:').waitFor(T);
  await shot('L1-new-layby');
  await dlg.getByRole('button', { name: 'Open lay-by' }).click();
  const slip = page.getByRole('dialog', { name: 'Lay-by LB-0001' });
  await slip.getByTestId('change-due').getByText('$20.00').waitFor(T);
  await slip.getByTestId('layby-number').getByText('LAY-BY #1').waitFor(T);
  await slip.getByText('STILL TO PAY').waitFor(T);
  await slip.getByText('$375.00').waitFor(T);
  await shot('L2-slip');
  await slip.getByRole('button', { name: 'Print slip' }).click();
  await page.waitForFunction(() => window.__prints === 1, null, T);
  await slip.getByRole('button', { name: 'Done' }).click();
  await page.getByTestId('cart-total').getByText('$0.00').waitFor(T);
  if (await onHand(sofa) !== 2 || await onHand(lamp) !== 9) throw new Error('the goods did not leave stock');
});

section('Paying it off and handing over');
await step('Lay-bys: the list and the totals', async () => {
  await nav('Lay-bys');
  await page.getByTestId('layby-totals').getByText('$375.00').waitFor(T);
  await page.getByRole('row', { name: /LB-0001 .*Rudo Moyo.*\$475\.00 .*\$100\.00 .*\$375\.00 .*Open/ }).click();
  await page.getByTestId('layby-view').waitFor(T);
  await shot('L3-layby-view');
});
await step('$175 by mobile money, then the last $200 in cash', async () => {
  let view = page.getByRole('dialog', { name: 'Lay-by LB-0001' });
  await view.getByRole('button', { name: 'Take a payment' }).click();
  let dlg = page.getByRole('dialog', { name: 'Payment on LB-0001' });
  await dlg.getByRole('button', { name: 'Mobile money' }).click();
  await dlg.getByLabel('Amount').fill('400');
  await dlg.getByRole('button', { name: 'Take payment' }).click();
  await dlg.getByText(/more than the 375\.00 still owed/).waitFor(T);
  await dlg.getByLabel('Amount').fill('175');
  await dlg.getByLabel('Reference').fill('EcoCash 7781');
  await dlg.getByRole('button', { name: 'Take payment' }).click();
  let slip = page.getByRole('dialog', { name: 'Lay-by LB-0001' });
  await slip.getByText('Paid today · Mobile money').waitFor(T);
  await slip.getByText('$200.00').first().waitFor(T);
  await slip.getByRole('button', { name: 'Done' }).click();
  view = page.getByRole('dialog', { name: 'Lay-by LB-0001' });
  await view.getByRole('button', { name: 'Take a payment' }).click();
  dlg = page.getByRole('dialog', { name: 'Payment on LB-0001' });
  if ((await dlg.getByLabel('Amount').inputValue()) !== '200.00') throw new Error('the amount does not default to what is owed');
  await dlg.getByRole('button', { name: 'Cash' }).click();
  await dlg.getByRole('button', { name: 'Take payment' }).click();
  slip = page.getByRole('dialog', { name: 'Lay-by LB-0001' });
  await slip.getByText('STILL TO PAY').waitFor(T);
  await slip.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('dialog', { name: 'Lay-by LB-0001' }).getByText('Paid: ready to collect').waitFor(T);
});
await step('hand over: the lay-by becomes a sale with its receipt', async () => {
  const view = page.getByRole('dialog', { name: 'Lay-by LB-0001' });
  await view.getByRole('button', { name: 'Hand over the goods' }).click();
  await view.getByRole('button', { name: 'Hand over and print receipt' }).click();
  const done = page.getByRole('dialog', { name: /^Sale #\d+ complete$/ });
  await done.getByTestId('receipt').waitFor(T);
  await done.getByText('Lay-by').first().waitFor(T);
  await shot('L4-collected');
  await done.getByRole('button', { name: 'New sale' }).click();
  await page.getByRole('tab', { name: 'Collected' }).click();
  await page.getByRole('row', { name: /LB-0001 .*Rudo Moyo.*Collected · sale #\d+/ }).waitFor(T);
  if (await onHand(sofa) !== 2 || await onHand(lamp) !== 9) throw new Error('stock moved again at hand-over');
});

section('Cancelling');
await step('a second lay-by (2 lamps, $10 card deposit) is cancelled with a $10 cash refund', async () => {
  await nav('Sell');
  await page.getByRole('button', { name: 'Add Floor lamp' }).click();
  await page.getByRole('button', { name: 'Add Floor lamp' }).click();
  await page.getByRole('button', { name: 'Lay-by', exact: true }).click();
  let dlg = page.getByRole('dialog', { name: 'Lay-by' });
  await dlg.getByRole('button', { name: 'Choose customer' }).click();
  await page.getByRole('dialog', { name: 'Choose customer' }).getByRole('cell', { name: 'Rudo Moyo' }).click();
  dlg = page.getByRole('dialog', { name: 'Lay-by' });
  await dlg.getByRole('button', { name: 'Card' }).click();
  await dlg.getByLabel('Deposit').fill('10');
  await dlg.getByLabel('No time limit').check();
  await dlg.getByRole('button', { name: 'Open lay-by' }).click();
  await page.getByRole('dialog', { name: 'Lay-by LB-0002' }).getByRole('button', { name: 'Done' }).click();
  if (await onHand(lamp) !== 7) throw new Error('lamps did not leave stock');
  await nav('Lay-bys');
  await page.getByRole('row', { name: /LB-0002 .*No limit/ }).click();
  const view = page.getByRole('dialog', { name: 'Lay-by LB-0002' });
  await view.getByRole('button', { name: 'Cancel and refund…' }).click();
  const c = page.getByRole('dialog', { name: 'Cancel LB-0002' });
  await c.getByRole('button', { name: 'Cash' }).click();
  await c.getByRole('button', { name: /Cancel and refund .*10\.00/ }).click();
  await c.getByText('Say why the lay-by is cancelled.').waitFor(T);
  await c.getByLabel('Reason').fill('Customer changed her mind');
  await c.getByRole('button', { name: /Cancel and refund .*10\.00/ }).click();
  const slip = page.getByRole('dialog', { name: 'Lay-by LB-0002' });
  await slip.getByTestId('layby-number').getByText('LAY-BY #2 CANCELLED').waitFor(T);
  await slip.getByText('Everything paid was refunded').waitFor(T);
  await slip.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('dialog', { name: 'Lay-by LB-0002' }).getByText(/Cancelled .*Customer changed her mind/).waitFor(T);
  await page.keyboard.press('Escape');
  if (await onHand(lamp) !== 9) throw new Error('lamps did not go back on stock');
});

section('The till’s cash');
await step('expected cash: 50 float + 100 + 200 lay-by cash − 10 refunded = 340', async () => {
  await nav('Cash registers');
  const box = page.getByLabel('Expected cash');
  await box.getByText('Lay-by payments').waitFor(T);
  await box.getByText('$300.00').waitFor(T);
  await box.getByText('Lay-by refunds').waitFor(T);
  await page.getByTestId('expected-cash').getByText('$340.00').waitFor(T);
  await shot('L5-cash');
});

await finish();
