// Products in bulk and customers at the till: the import (template, preview, errors, apply), the export,
// the cost history an import leaves, and cashiers adding a customer when the shop allows it.
//   node e2e/catalog.mjs   (backend running; `npm run build` done)
import { readFileSync } from 'node:fs';
import { T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step, PW } from './harness.mjs';

const { companyId, token } = await newShop('Catalog Shop');
const roles = await api('/roles', { token });
await api('/users', { method: 'POST', token, body: { name: 'Chipo Cashier', username: 'chipo', initial_password: PW, role_ids: [roles.find((r) => r.role_key === 'cashier').id] } });
const S = sfx.toUpperCase();
const csv = (rows) => ({ name: 'products.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.map((r) => r.join(',')).join('\n')) });
const HEAD = ['Product', 'Variant', 'SKU', 'Barcode', 'Category', 'Unit', 'Price', 'Cost', 'VAT', 'Reorder level', 'Opening stock'];

await startBrowser();
let page = await openAs(companyId, 'owner');

section('Import');
await step('the import explains the layout and gives a template', async () => {
  await nav('Products');
  await page.getByRole('button', { name: 'Import' }).click();
  const dlg = page.getByRole('dialog', { name: 'Import products' });
  await dlg.getByText(/Only Product and Price are needed/).waitFor(T);
  const [dl] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('button', { name: 'Download template (Excel)' }).click()]);
  if (dl.suggestedFilename() !== 'chimppos-products-template.xlsx') throw new Error(dl.suggestedFilename());
  const bytes = readFileSync(await dl.path());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes.length < 1000) throw new Error('the template is not an Excel file');
  await shot('P1-import-start');
});
await step('a file with mistakes is shown row by row and cannot be imported', async () => {
  const dlg = page.getByRole('dialog', { name: 'Import products' });
  await dlg.getByLabel('Spreadsheet').setInputFiles(csv([HEAD,
    ['Cement 50kg', '', `CEM-${S}`, `600${sfx}1`, 'Building', 'each', '12.50', '9.80', 'A', '20', '100'],
    ['Nails 3in', '', `NL-${S}`, '', 'Building', 'kg', 'abc', '', '', '', '']]));
  await dlg.getByText('Price “abc” is not a number.').waitFor(T);
  await dlg.getByRole('status', { name: 'Import summary' }).getByText('1 with an error').waitFor(T);
  if (!(await dlg.getByRole('button', { name: 'Fix the errors first' }).isDisabled())) throw new Error('import allowed with errors');
  await shot('P2-import-errors');
});
await step('the corrected file previews new items, variants and stock, then imports', async () => {
  const dlg = page.getByRole('dialog', { name: 'Import products' });
  await dlg.getByLabel('Spreadsheet').setInputFiles(csv([HEAD,
    ['Cement 50kg', '', `CEM-${S}`, `600${sfx}1`, 'Building', 'each', '12.50', '9.80', 'A', '20', '100'],
    ['Nails 3in', '', `NL-${S}`, '', 'Building', 'kg', '4.20', '3.10', '', '', '25.5'],
    ['Golf shirt', 'Navy M', `GS-M-${S}`, '', 'Shirts', 'each', '15', '8', '', '', '6'],
    ['Golf shirt', 'Navy L', `GS-L-${S}`, '', 'Shirts', 'each', '15', '8', '', '', '4'],
    ['', '', '', '', '', '', '', '', '', '', '']]));
  const sum = dlg.getByRole('status', { name: 'Import summary' });
  await sum.getByText('3 new products').waitFor(T);
  await sum.getByText('1 new variant', { exact: true }).waitFor(T);
  await dlg.getByText('New categories: Building, Shirts').waitFor(T);
  await dlg.getByText(/100 in stock at/).waitFor(T);
  await shot('P3-import-preview');
  await dlg.getByRole('button', { name: 'Import 4 items' }).click();
  await page.getByText('Imported: 3 new products, 1 new variant').waitFor(T);
  await page.getByRole('cell', { name: 'Golf shirt' }).waitFor(T);
  const stock = await api(`/inventory/stock?search=CEM-${S}`, { token });
  const rows = Array.isArray(stock) ? stock : stock.items;
  if (Number(rows[0]?.quantity_on_hand) !== 100) throw new Error(`cement stock ${rows[0]?.quantity_on_hand}`);
});
await step('importing a price change updates the item and keeps a cost history', async () => {
  await page.getByRole('button', { name: 'Import' }).click();
  const dlg = page.getByRole('dialog', { name: 'Import products' });
  await dlg.getByLabel('Spreadsheet').setInputFiles(csv([['SKU', 'Price', 'Cost'], [`CEM-${S}`, '13.00', '10.20']]));
  await dlg.getByText('price 12.50 → 13.00 · cost 9.80 → 10.20').waitFor(T);
  await dlg.getByRole('button', { name: 'Import 1 item' }).click();
  await page.getByText('Imported: 1 updated').waitFor(T);
  await page.getByRole('cell', { name: 'Cement 50kg' }).click();
  await page.locator('summary', { hasText: 'Cost history' }).click();
  const t = page.getByRole('table', { name: 'Cost history' });
  await t.getByRole('cell', { name: 'Product import' }).nth(1).waitFor(T); // when it was added, and the change
  await t.getByRole('cell', { name: /9\.80\s*→\s*US\$10\.20/ }).waitFor(T);
  await shot('P4-cost-history');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).first().click();
});

section('Export');
await step('the export downloads every item as Excel', async () => {
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export' }).click()]);
  if (!/^products-\d{4}-\d{2}-\d{2}\.xlsx$/.test(dl.suggestedFilename())) throw new Error(dl.suggestedFilename());
  await page.getByText('4 items exported').waitFor(T);
});

section('Customers at the till');
async function asCashier() {
  page = await openAs(companyId, 'chipo');
  if (await page.getByRole('heading', { name: 'Choose a new password' }).count()) {
    await page.getByLabel('Temporary password').fill(PW);
    await page.getByLabel('New password', { exact: true }).fill(`${PW}-c`);
    await page.getByLabel('Confirm new password').fill(`${PW}-c`);
    await page.getByRole('button', { name: 'Change password' }).click();
  }
  await nav('Sell');
  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  return page.getByRole('dialog', { name: 'Choose customer' });
}
await step('while the shop has it off, a cashier only chooses existing customers', async () => {
  const dlg = await asCashier();
  await dlg.getByText('Ask a manager to add the customer.').waitFor(T);
  if (await dlg.getByRole('button', { name: 'New customer' }).count()) throw new Error('cashier can add customers while it is off');
  await page.keyboard.press('Escape');
});
await step('the owner switches it on in Settings', async () => {
  page = await openAs(companyId, 'owner');
  await nav('Settings');
  await page.getByLabel('Cashiers can add a customer at the till').check();
  await page.getByText('Cashiers can now add customers at the till').waitFor(T);
  await shot('P5-till-customers-setting');
});
await step('the cashier adds a customer at the till and the sale carries their name', async () => {
  const dlg = await asCashier();
  await dlg.getByLabel('Find a customer').fill('Rudo Moyo');
  await page.waitForTimeout(700); // the search box waits for typing to stop
  await dlg.getByRole('button', { name: 'New customer' }).click();
  const add = page.getByRole('dialog', { name: 'New customer' });
  if ((await add.getByLabel('Name').inputValue()) !== 'Rudo Moyo') throw new Error('the search text should become the name');
  await add.getByLabel('TIN').fill('12345');
  await add.getByRole('button', { name: 'Add and choose' }).click();
  await add.getByText('A TIN has 10 digits.').waitFor(T);
  await add.getByLabel('TIN').fill('2000123456');
  await add.getByLabel('Phone').fill('0772 111 222');
  await shot('P6-till-new-customer');
  await add.getByRole('button', { name: 'Add and choose' }).click();
  await page.getByRole('button', { name: 'Change' }).waitFor(T);
  await page.getByText('Rudo Moyo').first().waitFor(T);
  const c = await api('/customers?search=Rudo', { token });
  const list = Array.isArray(c) ? c : c.items;
  if (list[0]?.tax_number !== '2000123456' || list[0]?.notes !== 'Added at the till') throw new Error(JSON.stringify(list[0]));
});

void ctx;
await finish();
