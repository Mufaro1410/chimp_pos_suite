// Quotes and invoices: make a quote, print it on A4, change it, turn it into a sale at the till
// (keeping the quoted prices), sell part on account, print the A4 tax invoice with its due date, and
// see an unpaid invoice once it is overdue.
//   node e2e/quotes.mjs   (backend running; `npm run build` done)
import { execFileSync } from 'node:child_process';
import { T, api, ctx, finish, newShop, nav, openAs, section, sfx, shot, startBrowser, step } from './harness.mjs';

const { companyId, token } = await newShop('Quote Shop');
const S = sfx.toUpperCase();
const ts = await api('/tax/settings', { token });
await api('/tax/settings', { method: 'PUT', token, body: { expected_version: ts.version, vat_registered: true, tin: '2000123456', vat_number: '220012345', prices_include_tax: true } });
const shopRec = await api('/shop', { token });
await api('/shop', { method: 'PUT', token, body: { expected_version: shopRec.version, name: shopRec.name, business_type: shopRec.business_type, description: shopRec.description, country_code: shopRec.country_code, timezone: shopRec.timezone, locale: shopRec.locale, default_currency: shopRec.default_currency, address: '14 Herbert Chitepo St', city: 'Mutare', phone: '+263 78 868 4877', email: 'sales@example.com' } });
const loc = (await api('/locations', { token }))[0].id;
// ZIMRA practice mode, as the trial shops have: the invoice carries the fiscal details
await api('/fiscal/devices/simulation', { method: 'POST', token, body: { location_id: loc } });
const each = (await api('/units', { token })).find((u) => u.code === 'each');
async function product(name, price) {
  const p = await api('/products', { method: 'POST', token, body: { name, variant: { name: 'Each', sku: `${name.slice(0, 3).toUpperCase()}-${S}`, unit_id: each.id, selling_price: price } } });
  const v = (await api(`/products/${p.id ?? p.product.id}/variants`, { token }))[0];
  await api('/inventory/adjustments', { method: 'POST', token, body: { location_id: loc, variant_id: v.id, movement_type: 'adjustment_in', quantity_delta: '100', idempotency_key: crypto.randomUUID() } });
  return v;
}
await product('Cement 50kg', '11.55');
await product('Roof paint 5L', '20.00');
let cust = await api('/customers', { method: 'POST', token, body: { name: 'Moyo Builders', tax_number: '2000999888', address: '12 Main St, Mutare', phone: '0772 123 456' } });
cust = await api(`/customers/${cust.id}/credit-policy`, { method: 'PATCH', token, body: { expected_version: cust.version, credit_enabled: true, credit_limit: '5000', payment_terms_days: 14 } });

await startBrowser();
const page = await openAs(companyId, 'owner');

section('Quotes');
await step('a new quote: customer, items, a discount, valid-until date', async () => {
  await nav('Quotes');
  await page.getByRole('heading', { name: 'Quotes' }).waitFor(T);
  await page.getByText('No open quotes').waitFor(T);
  await page.getByRole('button', { name: 'New quote' }).click();
  const dlg = page.getByRole('dialog', { name: 'New quote' });
  await dlg.getByRole('button', { name: 'Choose customer' }).click();
  await page.getByRole('dialog', { name: 'Choose customer' }).getByRole('cell', { name: 'Moyo Builders' }).click();
  await dlg.getByTestId('quote-customer').getByText('Moyo Builders').waitFor(T);
  await dlg.getByLabel('Add items').fill('Cement');
  await dlg.getByRole('cell', { name: /Cement 50kg/ }).click();
  await dlg.getByLabel('Quantity of Cement 50kg').fill('10');
  await dlg.getByLabel('Add items').fill('Roof');
  await dlg.getByRole('cell', { name: /Roof paint 5L/ }).click();
  await dlg.getByLabel('Quantity of Roof paint 5L').fill('2');
  await dlg.getByLabel('Discount on Roof paint 5L').fill('4');
  await dlg.getByTestId('quote-editor-total').getByText('151.50').waitFor(T);
  await dlg.getByLabel('Notes on the quote').fill('Delivery on Friday. 50% deposit to confirm.');
  await shot('Q1-new-quote');
  await dlg.getByRole('button', { name: 'Create quote' }).click();
  const view = page.getByRole('dialog', { name: 'Quote Q-0001' });
  await view.getByTestId('quote-total').getByText('151.50').waitFor(T);
  await view.getByText('Includes VAT').waitFor(T);
});
await step('Print / PDF shows an A4 quotation with the shop, the customer and VAT', async () => {
  const view = page.getByRole('dialog', { name: 'Quote Q-0001' });
  await view.getByRole('button', { name: 'Print / PDF' }).click();
  const doc = page.getByTestId('quote-document');
  await doc.getByText('QUOTATION', { exact: true }).waitFor(T);
  for (const t of [`Quote Shop ${sfx}`, '14 Herbert Chitepo St', 'TIN 2000123456 · VAT 220012345', 'Moyo Builders', 'TIN / VAT 2000999888', 'Q-0001', /Delivery on Friday\. 50% deposit to confirm\./, /This quotation is not a tax invoice/]) await doc.getByText(t, { exact: typeof t === 'string' }).first().waitFor(T);
  await doc.getByRole('row', { name: /Roof paint 5L .*−US\$4\.00 .*US\$36\.00/ }).waitFor(T);
  await doc.screenshot({ path: new URL('./screens/Q2-quote-a4.png', import.meta.url).pathname });
  await page.getByTestId('print-a4').click();
  await page.waitForFunction(() => window.__prints === 1, null, T);
  await page.getByRole('dialog', { name: 'Q-0001' }).locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
});
await step('editing an open quote: a special price on cement', async () => {
  const view = page.getByRole('dialog', { name: 'Quote Q-0001' });
  await view.getByRole('button', { name: 'Edit' }).click();
  const dlg = page.getByRole('dialog', { name: 'Edit Q-0001' });
  await dlg.getByLabel('Quantity of Cement 50kg').fill('20');
  await dlg.getByLabel('Price of Cement 50kg').fill('11.00');
  await dlg.getByLabel('Discount on Roof paint 5L').fill('');
  await dlg.getByText('Usual price US$11.55').waitFor(T);
  await dlg.getByRole('button', { name: 'Save quote' }).click();
  await view.getByTestId('quote-total').getByText('260.00').waitFor(T);
  await view.getByRole('cell', { name: 'US$11.55' }).waitFor(T); // price today, next to the quoted 11.00
});

section('Turning a quote into a sale');
await step('keep the quoted prices: a draft sale opens at the till for Moyo Builders', async () => {
  const view = page.getByRole('dialog', { name: 'Quote Q-0001' });
  await view.getByRole('button', { name: 'Turn into a sale' }).click();
  const dlg = page.getByRole('dialog', { name: 'Turn Q-0001 into a sale' });
  await dlg.getByText('1 price is below today’s price: that counts as a discount.').waitFor(T);
  await dlg.getByRole('button', { name: 'Use today’s prices' }).click();
  await dlg.getByRole('button', { name: 'Make the sale (US$271.00)' }).waitFor(T);
  await dlg.getByRole('button', { name: 'Keep the quoted prices' }).click();
  await shot('Q3-convert');
  await dlg.getByRole('button', { name: 'Make the sale (US$260.00)' }).click();
  await page.getByRole('heading', { name: 'Sell' }).waitFor(T);
  await page.getByText(/^Draft #\d+$/).waitFor(T);
  await page.getByText('Moyo Builders').first().waitFor(T);
  await page.getByRole('button', { name: /^Charge US\$260\.00/ }).waitFor(T);
  await shot('Q4-till');
});
await step('sold with $60 by card and $200 on account; the quote shows the sale', async () => {
  await page.getByRole('button', { name: /^Charge/ }).click();
  await page.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: 'Card' }).click();
  await page.getByLabel('Amount').fill('60');
  await page.getByText('To customer account').waitFor(T);
  await page.getByRole('button', { name: 'Complete sale' }).click();
  await page.getByTestId('receipt').waitFor(T);
});
await step('Print invoice after the sale: an A4 tax invoice with the fiscal-free total, paid, balance and due date', async () => {
  await page.getByRole('button', { name: 'Print invoice' }).click();
  const doc = page.getByTestId('invoice-document');
  await doc.getByText('TAX INVOICE', { exact: true }).waitFor(T);
  const due = new Date(); due.setDate(due.getDate() + 14);
  const dueText = due.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  for (const t of ['PRACTICE MODE · NOT A VALID TAX INVOICE', 'Fiscal details', 'Fiscal invoice', 'Bill to', 'Moyo Builders', '12 Main St, Mutare', 'TIN / VAT 2000999888', 'Due date', dueText, /Please pay US\$200\.00 by/]) await doc.getByText(t, { exact: typeof t === 'string' }).first().waitFor(T);
  await doc.getByRole('row', { name: /Balance due US\$200\.00/ }).waitFor(T);
  await doc.getByRole('row', { name: /Paid US\$60\.00/ }).waitFor(T);
  await doc.getByRole('img', { name: 'ZIMRA verification code' }).waitFor(T);
  await doc.screenshot({ path: new URL('./screens/Q5-invoice-a4.png', import.meta.url).pathname });
  await page.getByTestId('print-a4').click();
  await page.waitForFunction(() => window.__prints === 2, null, T);
  await page.getByRole('dialog', { name: /^Invoice for sale/ }).locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'New sale' }).click();
  await nav('Quotes');
  await page.getByRole('tab', { name: 'Accepted' }).click();
  await page.getByRole('row', { name: /Q-0001 .*Moyo Builders.*Sold · #\d+/ }).waitFor(T);
});

section('Due dates and overdue invoices');
await step('the customer’s unpaid sale shows its due date and an invoice button', async () => {
  await nav('Customers');
  await page.getByRole('cell', { name: 'Moyo Builders' }).click();
  const due = new Date(); due.setDate(due.getDate() + 14);
  await page.getByRole('row', { name: new RegExp(`US\\$200\\.00 ${due.toLocaleDateString(undefined, { dateStyle: 'medium' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).waitFor(T);
  await page.keyboard.press('Escape');
});
await step('20 days later it is overdue: on the Customers page and the Dashboard', async () => {
  const db = process.env.DATABASE_URL;
  if (!db) throw new Error('set DATABASE_URL to back-date the sale');
  const sale = (await api('/sales?status=completed', { token }))[0];
  execFileSync('psql', [db, '-qAtc', `BEGIN; ALTER TABLE sales DISABLE TRIGGER USER; UPDATE sales SET completed_at = completed_at - interval '20 days', created_at = created_at - interval '20 days' WHERE id = ${sale.id}; ALTER TABLE sales ENABLE TRIGGER USER; COMMIT;`]);
  await page.reload();
  await nav('Customers');
  const card = page.getByRole('region', { name: 'Overdue invoices' });
  await card.getByText('1 overdue · US$200.00').waitFor(T);
  await card.getByRole('row', { name: /Moyo Builders .*6 days .*US\$200\.00/ }).waitFor(T);
  await shot('Q6-overdue');
  await nav('Dashboard');
  await page.getByTestId('overdue-link').getByText('1 unpaid past the due date').waitFor(T);
});

await finish();
