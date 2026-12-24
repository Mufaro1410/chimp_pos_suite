/**
 * A4 documents: quotations and invoices, previewed on screen and printed (or saved as PDF) through
 * the print dialog. Everything a document shows is passed in, so it prints exactly as previewed.
 */
import { d, payLabel, type CompanyBasics, type Customer, type FiscalDocument, type Quote, type Sale, type SaleAccount } from '@chimppos/core';
import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Button, Modal } from './index';
import { qrDataUrl } from './Receipt';

type Money = (v: string | number | null | undefined) => string;

export interface Letterhead {
  shop: CompanyBasics | null;
  logo: string | null;
}

const day = (iso: string | null | undefined) => {
  if (!iso) return '';
  const t = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
};

/** The sale's date (this computer's time) + the customer's payment terms (30 days when not set). */
export function dueDate(sale: Sale, customer: Customer | null | undefined): string {
  const t = new Date(sale.completed_at ?? sale.created_at);
  t.setDate(t.getDate() + (customer?.payment_terms_days ?? 30));
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

function Head({ lh, title, rows }: { lh: Letterhead; title: string; rows: [string, ReactNode][] }) {
  const s = lh.shop;
  return (
    <div className="a4-head">
      <div className="a4-from">
        {lh.logo && <img src={lh.logo} alt="" className="a4-logo" />}
        <div>
          <div className="a4-shop">{s?.name}</div>
          {s?.address && <div>{s.address}</div>}
          {s?.city && <div>{s.city}</div>}
          {(s?.phone || s?.email) && <div>{[s?.phone, s?.email].filter(Boolean).join(' · ')}</div>}
          {s?.tin && <div>TIN {s.tin}{s.vat_number ? ` · VAT ${s.vat_number}` : ''}</div>}
        </div>
      </div>
      <div className="a4-title-box">
        <div className="a4-title">{title}</div>
        <table className="a4-meta"><tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
      </div>
    </div>
  );
}

function To({ label, name, customer }: { label: string; name: string | null; customer?: Customer | null }) {
  return (
    <div className="a4-to">
      <div className="a4-label">{label}</div>
      <div className="a4-to-name">{customer?.name ?? name ?? 'Walk-in customer'}</div>
      {customer?.address && <div>{customer.address}</div>}
      {(customer?.phone || customer?.email) && <div>{[customer?.phone, customer?.email].filter(Boolean).join(' · ')}</div>}
      {customer?.tax_number && <div>TIN / VAT {customer.tax_number}</div>}
    </div>
  );
}

interface Line { n: number; name: string; sku?: string | null; qty: string; unit: string; price: string; discount: string; vat: string | null; total: string }

function Lines({ lines, money, vat }: { lines: Line[]; money: Money; vat: boolean }) {
  const anyDiscount = lines.some((l) => d(l.discount).gt(0));
  return (
    <table className="a4-lines">
      <thead>
        <tr><th>#</th><th>Description</th><th className="r">Qty</th><th className="r">Unit price</th>{anyDiscount && <th className="r">Discount</th>}{vat && <th>VAT</th>}<th className="r">Amount</th></tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.n}>
            <td>{l.n}</td>
            <td>{l.name}{l.sku ? <span className="a4-sku"> · {l.sku}</span> : null}</td>
            <td className="r">{d(l.qty).toFixed()} {l.unit !== 'each' ? l.unit : ''}</td>
            <td className="r">{money(l.price)}</td>
            {anyDiscount && <td className="r">{d(l.discount).gt(0) ? `−${money(l.discount)}` : ''}</td>}
            {vat && <td>{l.vat ?? ''}</td>}
            <td className="r">{money(l.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Totals({ rows }: { rows: [string, string, boolean?][] }) {
  return (
    <table className="a4-totals"><tbody>
      {rows.map(([k, v, big]) => <tr key={k} className={big ? 'big' : undefined}><th>{k}</th><td>{v}</td></tr>)}
    </tbody></table>
  );
}

const name = (p: string, v: string) => (v && v.toLowerCase() !== 'default' && v.toLowerCase() !== 'each' ? `${p} (${v})` : p);
const vatLabel = (code: string | null, rate: string, exempt: boolean) => (exempt ? `${code ?? ''} exempt`.trim() : code ? `${code} ${d(rate).toFixed()}%` : `${d(rate).toFixed()}%`);

export function QuoteDocument({ quote: q, customer, lh, money, number }: { quote: Quote; customer?: Customer | null; lh: Letterhead; money: Money; number?: string }) {
  const vat = !!lh.shop?.vat_registered;
  const lines: Line[] = q.items.map((i) => ({
    n: i.line_no, name: name(i.product_name, i.variant_name), sku: i.sku, qty: i.quantity, unit: i.unit_code, price: i.unit_price,
    discount: i.discount_amount, vat: vat ? vatLabel(i.tax_code, i.tax_rate, i.tax_exempt) : null, total: i.line_total,
  }));
  const totals: [string, string, boolean?][] = [['Subtotal', money(q.subtotal)]];
  if (d(q.discount_total).gt(0)) totals.push(['Discounts', `−${money(q.discount_total)}`]);
  if (vat && d(q.tax_total).gt(0)) totals.push([q.tax_inclusive ? 'Includes VAT' : 'VAT', money(d(q.tax_total).toDecimalPlaces(2).toFixed())]);
  totals.push(['Total', money(q.total_amount), true]);
  return (
    <div className="a4" data-testid="quote-document">
      <Head lh={lh} title="QUOTATION" rows={[['Quote no.', number ?? `Q-${String(q.quote_number).padStart(4, '0')}`], ['Date', day(q.created_at)], ['Valid until', day(q.valid_until)]]} />
      <To label="Quotation for" name={q.customer_name} customer={customer} />
      <Lines lines={lines} money={money} vat={vat} />
      <Totals rows={totals} />
      {q.notes && <div className="a4-notes"><div className="a4-label">Notes</div>{q.notes}</div>}
      <div className="a4-foot">
        Prices are valid until {day(q.valid_until)}{vat ? (q.tax_inclusive ? ' and include VAT' : ' and exclude VAT') : ''}. Stock is not reserved until you buy.
        This quotation is not a tax invoice.
      </div>
    </div>
  );
}

export interface InvoiceInput {
  sale: Sale;
  customer?: Customer | null;
  fiscal: FiscalDocument | null;
  account?: SaleAccount | null;
  lh: Letterhead;
  money: Money;
  qrSrc?: string | null;
}

export function InvoiceDocument({ sale: s, customer, fiscal, account, lh, money, qrSrc }: InvoiceInput) {
  const vat = !!lh.shop?.vat_registered;
  const lines: Line[] = s.items.map((i, n) => ({
    n: n + 1, name: name(i.product_name, i.variant_name), sku: i.sku, qty: i.quantity, unit: i.unit_code, price: i.unit_price,
    discount: i.discount_amount, vat: vat ? vatLabel(i.tax_code ?? null, i.tax_rate, !!i.tax_exempt) : null, total: i.line_total,
  }));
  const paid = s.payments.reduce((a, p) => a.plus(d(p.amount)), d(0));
  const left = d(s.total_amount).minus(paid);
  const owed = account?.on_account ? d(account.outstanding_amount) : left.gt(0) ? left : d(0);
  const title = fiscal && !fiscal.simulation ? (fiscal.title || 'FISCAL TAX INVOICE').toUpperCase() : vat ? 'TAX INVOICE' : 'INVOICE';
  const meta: [string, ReactNode][] = [['Invoice no.', String(s.sale_number)], ['Date', day(s.completed_at ?? s.created_at)]];
  if (fiscal) meta.push(['Fiscal invoice', fiscal.invoice_no]);
  if (owed.gt(0) && s.customer_id) meta.push(['Due date', day(dueDate(s, customer))]);
  const totals: [string, string, boolean?][] = [['Subtotal', money(s.subtotal)]];
  if (d(s.discount_total).gt(0)) totals.push(['Discounts', `−${money(s.discount_total)}`]);
  if (vat && d(s.tax_total).gt(0)) totals.push([s.tax_inclusive ? 'Includes VAT' : 'VAT', money(d(s.tax_total).toDecimalPlaces(2).toFixed())]);
  totals.push(['Total', money(s.total_amount), true]);
  if (paid.gt(0)) totals.push(['Paid', money(paid.toFixed())]);
  totals.push(['Balance due', money(owed.toFixed()), true]);
  return (
    <div className="a4" data-testid="invoice-document">
      {fiscal?.simulation && <div className="a4-banner">PRACTICE MODE · NOT A VALID TAX INVOICE</div>}
      <Head lh={lh} title={title} rows={meta} />
      <To label="Bill to" name={null} customer={customer} />
      <Lines lines={lines} money={money} vat={vat} />
      <Totals rows={totals} />
      {s.payments.length > 0 && (
        <div className="a4-notes"><div className="a4-label">Payments</div>
          {s.payments.map((p) => <div key={p.id}>{payLabel(p.payment_method)}{p.currency_code && p.currency_code !== s.currency_code ? ` (${p.currency_code})` : ''}: {money(p.amount)}{p.reference ? ` · ref ${p.reference}` : ''}</div>)}
        </div>
      )}
      {owed.gt(0) && s.customer_id && <div className="a4-notes"><strong>Please pay {money(owed.toFixed())} by {day(dueDate(s, customer))}.</strong> Quote invoice no. {s.sale_number} with your payment.</div>}
      {fiscal && (
        <div className="a4-fiscal">
          {qrSrc && <img src={qrSrc} alt="ZIMRA verification code" width={110} height={110} />}
          <div>
            <div className="a4-label">Fiscal details</div>
            <div>Device {fiscal.serial_no} · Fiscal day {fiscal.fiscal_day_no} · Receipt {fiscal.receipt_counter} / {fiscal.receipt_global_no}</div>
            <div>Verification code <span className="mono">{fiscal.verification_code}</span></div>
            {fiscal.qr_link && <div className="a4-sku">Verify at {fiscal.qr_link.split('?')[0]}</div>}
          </div>
        </div>
      )}
      {s.notes && <div className="a4-notes">{s.notes}</div>}
      <div className="a4-foot">Thank you for your business.</div>
    </div>
  );
}

/** Opens the print dialog with only this A4 document (Save as PDF is one of its printers). */
export async function printA4(doc: ReactNode): Promise<void> {
  let host = document.getElementById('print-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'print-root';
    document.body.appendChild(host);
  }
  for (const old of Array.from(host.children)) (old as HTMLElement).style.display = 'none';
  const box = document.createElement('div');
  host.appendChild(box);
  const root = createRoot(box);
  flushSync(() => root.render(doc));
  // wait for images (logo, QR) so they are on the page
  await Promise.all(Array.from(box.querySelectorAll('img')).map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
  const page = document.createElement('style');
  page.textContent = '@media print { @page { size: A4; margin: 12mm; } }';
  document.head.appendChild(page);
  document.body.classList.add('printing', 'printing-a4');
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    document.body.classList.remove('printing', 'printing-a4');
    page.remove();
    root.unmount();
    box.remove();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1500);
}

/** On-screen preview with a Print / Save as PDF button. */
export function A4Preview({ title, doc, onClose, extra }: { title: string; doc: ReactNode; onClose: () => void; extra?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} wide
      footer={<>{extra}<Button onClick={onClose}>Close</Button>
        <Button variant="primary" loading={busy} data-testid="print-a4" onClick={() => { setBusy(true); void printA4(doc).finally(() => setBusy(false)); }}>Print / Save as PDF</Button></>}>
      <div className="a4-screen">{doc}</div>
      <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>To save a PDF, choose “Save as PDF” (or “Microsoft Print to PDF”) as the printer.</p>
    </Modal>
  );
}

export async function invoiceQr(fiscal: FiscalDocument | null): Promise<string | null> {
  return fiscal?.qr_link ? qrDataUrl(fiscal.qr_link).catch(() => null) : null;
}
