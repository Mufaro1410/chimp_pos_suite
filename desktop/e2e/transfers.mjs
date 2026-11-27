// Stock transfers: send storeroom → shop floor, receive with a shortfall, one-step moves, cancelling,
// and who may do what.
//   node e2e/transfers.mjs   (backend running; `npm run build` done)
import { T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step, PW } from './harness.mjs';

const { companyId, token } = await newShop('Transfer Shop');
const units = await api('/units', { token });
const each = units.find((u) => !u.allows_decimal) ?? units[0];
const shopLoc = (await api('/locations', { token }))[0];
const store = await api('/locations', { method: 'POST', token, body: { name: 'Storeroom', code: 'STORE', location_type: 'warehouse' } });
const p = await api('/products', { method: 'POST', token, body: { name: 'Cooking Oil', variant: { name: '2L', sku: `OIL-${sfx}`, unit_id: each.id, selling_price: '4.50' } } });
const oil = (await api(`/products/${p.id ?? p.product.id}/variants`, { token }))[0].id;
await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: store.id, variant_id: oil, movement_type: 'adjustment_in', quantity_delta: '20', idempotency_key: crypto.randomUUID() } });
const stockAt = async (loc) => {
  const r = await api(`/inventory/stock?location_id=${loc}&variant_id=${oil}`, { token });
  const rows = Array.isArray(r) ? r : r.items;
  return rows[0] ? Number(rows[0].quantity_on_hand) : 0;
};

await startBrowser();
const page = await openAs(companyId, 'owner');

async function openTransfers() {
  await nav('Stock & movements');
  await page.getByRole('tab', { name: 'Transfers' }).click();
}
async function newTransfer(qty) {
  await page.getByRole('button', { name: 'New transfer' }).click();
  const dlg = page.getByRole('dialog', { name: 'New stock transfer' });
  await dlg.getByLabel('From').selectOption({ label: 'Storeroom' });
  await dlg.getByLabel('To').selectOption({ label: shopLoc.name });
  await dlg.getByRole('button', { name: 'Add product' }).click();
  await page.getByRole('dialog', { name: 'Add product' }).getByRole('cell', { name: /Cooking Oil/ }).click();
  await dlg.getByLabel('Quantity of Cooking Oil 2L').fill(qty);
  return dlg;
}

section('Sending stock');
await step('a transfer cannot take more than the source holds', async () => {
  await openTransfers();
  await page.getByText('No transfers yet').waitFor(T);
  const dlg = await newTransfer('25');
  await dlg.getByRole('cell', { name: /20 / }).waitFor(T); // available at source
  await dlg.getByRole('button', { name: 'Send stock' }).click();
  await dlg.getByText(/Only 20 .* of Cooking Oil 2L at the source/).waitFor(T);
  await dlg.getByLabel('Quantity of Cooking Oil 2L').fill('8');
  await dlg.getByLabel('Notes').fill('Weekly restock');
  await shot('T1-new-transfer');
  await dlg.getByRole('button', { name: 'Send stock' }).click();
  await page.getByText('Transfer #1 sent').waitFor(T);
  await page.getByRole('dialog', { name: 'Transfer #1' }).getByText('In transit').waitFor(T);
  if ((await stockAt(store.id)) !== 12 || (await stockAt(shopLoc.id)) !== 0) throw new Error('stock should be 12 in the storeroom and 0 in the shop while in transit');
});

section('Receiving');
await step('receiving with a shortfall needs a note; the shortfall is shown', async () => {
  const det = page.getByRole('dialog', { name: 'Transfer #1' });
  await det.getByRole('button', { name: `Receive at ${shopLoc.name}` }).click();
  const r = page.getByRole('dialog', { name: 'Receive transfer #1' });
  await r.getByLabel('Arrived of Cooking Oil').fill('7');
  await r.getByRole('button', { name: 'Receive' }).click();
  await r.getByText('Something is short: say what happened in the notes.').waitFor(T);
  await r.getByLabel('What happened to the missing stock?').fill('One bottle broke in the van');
  await r.getByRole('button', { name: 'Receive' }).click();
  await page.getByText('Transfer #1 received').waitFor(T);
  await det.getByText('1 short').first().waitFor(T);
  await det.getByText('One bottle broke in the van').waitFor(T);
  await shot('T2-received');
  await det.getByRole('button', { name: 'Close' }).last().click();
  if ((await stockAt(shopLoc.id)) !== 7) throw new Error('the shop should have 7');
});

section('One-step move and cancelling');
await step('“moved already” sends and receives at once', async () => {
  const dlg = await newTransfer('2');
  await dlg.getByLabel(/Moved already/).check();
  await dlg.getByRole('button', { name: 'Move stock' }).click();
  await page.getByText('Transfer #2 moved').waitFor(T);
  await page.getByRole('dialog', { name: 'Transfer #2' }).getByText('Received').first().waitFor(T);
  await page.getByRole('dialog', { name: 'Transfer #2' }).getByRole('button', { name: 'Close' }).last().click();
  if ((await stockAt(store.id)) !== 10 || (await stockAt(shopLoc.id)) !== 9) throw new Error('expected storeroom 10, shop 9');
});
await step('cancelling a transfer in transit puts the stock back', async () => {
  const dlg = await newTransfer('4');
  await dlg.getByRole('button', { name: 'Send stock' }).click();
  await page.getByText('Transfer #3 sent').waitFor(T);
  if ((await stockAt(store.id)) !== 6) throw new Error('storeroom should be 6 while #3 is in transit');
  const det = page.getByRole('dialog', { name: 'Transfer #3' });
  await det.getByRole('button', { name: 'Cancel transfer' }).click();
  const c = page.getByRole('dialog', { name: 'Cancel transfer #3?' });
  await c.getByLabel('Reason').fill('Van broke down');
  await c.getByRole('button', { name: 'Cancel transfer' }).click();
  await page.getByText('Transfer #3 cancelled').waitFor(T);
  await det.getByText(/the stock went back to Storeroom/).waitFor(T);
  await det.getByRole('button', { name: 'Close' }).last().click();
  if ((await stockAt(store.id)) !== 10) throw new Error('storeroom should be back to 10');
});
await step('the list filters by status', async () => {
  const t = page.getByRole('table', { name: 'Stock transfers' });
  await t.getByRole('cell', { name: '#3' }).waitFor(T);
  await page.getByLabel('Show').selectOption('in_transit');
  await page.getByText('No transfers yet').waitFor(T);
  await page.getByLabel('Show').selectOption('cancelled');
  await t.getByRole('cell', { name: '#3' }).waitFor(T);
  if (await t.getByRole('cell', { name: '#1' }).count()) throw new Error('#1 is not cancelled');
});

section('Stock counts');
await step('a count posted from the phone shows on the Counts tab with its differences', async () => {
  const before = await stockAt(store.id);
  await api('/inventory/counts', { method: 'POST', token, body: { location_id: store.id, notes: 'Shelf A', idempotency_key: crypto.randomUUID(), items: [{ variant_id: oil, counted_quantity: String(before - 1), system_quantity: String(before) }] } });
  await page.getByRole('tab', { name: 'Counts' }).click();
  const t = page.getByRole('table', { name: 'Stock counts' });
  await t.getByRole('cell', { name: '#1' }).click();
  const dlg = page.getByRole('dialog', { name: 'Stock count #1' });
  await dlg.getByText('Shelf A').waitFor(T);
  await dlg.getByRole('table', { name: 'Counted products' }).getByText('-1').waitFor(T);
  await shot('T5-count');
  await dlg.getByRole('button', { name: 'Close' }).last().click();
  if ((await stockAt(store.id)) !== before - 1) throw new Error('stock not corrected');
});

section('Permissions');
await step('a cashier sees transfers but cannot send stock', async () => {
  const roles = await api('/roles', { token });
  await api('/users', { method: 'POST', token, body: { name: 'Chipo Cashier', username: 'chipo', initial_password: PW, role_ids: [roles.find((r) => r.role_key === 'cashier').id] } });
  const p2 = await openAs(companyId, 'chipo');
  if (await p2.getByRole('link', { name: 'Stock & movements' }).count()) {
    await p2.getByRole('link', { name: 'Stock & movements' }).click();
    await p2.getByRole('tab', { name: 'Transfers' }).click();
    if (await p2.getByRole('button', { name: 'New transfer' }).count()) throw new Error('cashier can send');
  }
});

void ctx;
await finish();
