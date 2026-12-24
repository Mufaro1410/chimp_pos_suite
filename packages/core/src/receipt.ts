/**
 * Receipts, credit notes and Z reports described once, as a list of lines ("blocks").
 * The same description is rendered as HTML (on screen and through the print dialog) and encoded as
 * ESC/POS bytes for thermal receipt printers, so both always print the same thing.
 */
import { d, formatQty } from './money';
import type { FiscalCounter, FiscalDayReport, FiscalDocument, Sale } from './types';
import { formatDateTime, payLabel } from './labels';

export type ReceiptBlock =
  | { t: 'text'; text: string; align?: 'left' | 'center'; bold?: boolean; big?: boolean; testId?: string }
  | { t: 'pair'; left: string; right: string; bold?: boolean; big?: boolean }
  | { t: 'rule' }
  /** a boxed notice; the first line is large */
  | { t: 'banner'; lines: string[] }
  | { t: 'qr'; data: string; alt: string };

export interface ReceiptDoc { testId: string; blocks: ReceiptBlock[] }

export interface ReceiptShop { name: string; currency: string; locale?: string; vatRegistered?: boolean }

function fmt(v: string | number, currency: string, locale?: string) {
  const n = d(v).toDecimalPlaces(2).toNumber();
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(n);
  } catch {
    return n.toFixed(2);
  }
}
const plain = (v: string | number) => d(v).toDecimalPlaces(2).toFixed(2);

const MONEY_TYPE: Record<string, string> = { Cash: 'Cash', Card: 'Card', MobileWallet: 'Mobile money', BankTransfer: 'Bank transfer', Credit: 'On account', Other: 'Other', Coupon: 'Coupon' };

const text = (s: string, o: Omit<Extract<ReceiptBlock, { t: 'text' }>, 't' | 'text'> = {}): ReceiptBlock => ({ t: 'text', text: s, ...o });
const center = (s: string, o: Omit<Extract<ReceiptBlock, { t: 'text' }>, 't' | 'text' | 'align'> = {}): ReceiptBlock => ({ t: 'text', text: s, align: 'center', ...o });
const pair = (left: string, right: string, o: { bold?: boolean; big?: boolean } = {}): ReceiptBlock => ({ t: 'pair', left, right, ...o });
const rule: ReceiptBlock = { t: 'rule' };

const SIMULATION: ReceiptBlock = { t: 'banner', lines: ['*** SIMULATION ***', 'NOT A FISCAL TAX INVOICE', 'Training receipt: not valid for VAT'] };

function fiscalHeader(f: FiscalDocument): ReceiptBlock[] {
  const b: ReceiptBlock[] = [];
  if (f.simulation) b.push(SIMULATION);
  b.push(center(f.taxpayer_name ?? '', { big: true }));
  if (f.branch_name && f.branch_name !== f.taxpayer_name) b.push(center(f.branch_name));
  if (f.branch_address) b.push(center(f.branch_address));
  b.push(center(`TIN: ${f.taxpayer_tin ?? ''}${f.vat_number ? ` · VAT No: ${f.vat_number}` : ''}`));
  b.push(rule);
  b.push(center(f.simulation ? `${f.title} (SIMULATED)` : f.title, { big: true }));
  if (f.buyer?.buyerTIN) {
    b.push(text(`Buyer: ${f.buyer.buyerRegisterName ?? ''}`));
    b.push(text(`Buyer TIN: ${f.buyer.buyerTIN}`));
  }
  b.push(pair('Invoice no.', `${f.receipt_counter}/${f.receipt_global_no}`));
  b.push(pair('Fiscal day', String(f.fiscal_day_no)));
  b.push(pair('Device ID', String(f.device_id)));
  b.push(pair('Serial no.', f.serial_no));
  b.push(pair('Date', f.receipt_date.replace('T', ' ')));
  if (f.credit_note_for) b.push(pair('Credits invoice', `${f.credit_note_for.fiscalDayNo}/${f.credit_note_for.receiptGlobalNo}`));
  if (f.notes) b.push(text(`Reason: ${f.notes}`));
  return b;
}

function taxTable(rows: { code: string; percent: string | null; net: string; tax: string; gross: string }[], money: (v: string) => string): ReceiptBlock[] {
  if (!rows.length) return [];
  return [
    rule,
    pair('Tax', 'Net · VAT · Amount'),
    ...rows.map((t) => pair(`${t.code} ${t.percent === null ? 'Exempt' : `${t.percent}%`}`, `${plain(t.net)} · ${plain(t.tax)} · ${plain(t.gross)}`)),
    pair('Total VAT', money(rows.reduce((a, r) => a.plus(d(r.tax)), d(0)).toFixed())),
  ];
}

function fiscalFooter(f: FiscalDocument): ReceiptBlock[] {
  const host = (() => { try { return new URL(f.qr_link).host; } catch { return ''; } })();
  const b: ReceiptBlock[] = [
    rule,
    center('Verification code'),
    center(f.verification_code, { big: true, testId: 'verification-code' }),
    { t: 'qr', data: f.qr_link, alt: 'Receipt QR code' },
    center(f.simulation ? `Simulated: check at ${host}` : `Verify at ${host}`),
  ];
  if (f.simulation) b.push(SIMULATION);
  return b;
}

/** VAT summary from the sale lines (VAT-registered shop without a fiscal device). */
function saleTaxRows(sale: Sale) {
  const by = new Map<string, { code: string; percent: string | null; net: ReturnType<typeof d>; tax: ReturnType<typeof d>; gross: ReturnType<typeof d> }>();
  for (const i of sale.items) {
    if (!i.tax_code) continue;
    const r = by.get(i.tax_code) ?? { code: i.tax_code, percent: i.tax_exempt ? null : d(i.tax_rate).toFixed(), net: d(0), tax: d(0), gross: d(0) };
    r.tax = r.tax.plus(d(i.tax_amount));
    r.gross = r.gross.plus(d(i.line_total));
    r.net = r.gross.minus(r.tax);
    by.set(i.tax_code, r);
  }
  return [...by.values()].map((r) => ({ code: r.code, percent: r.percent, net: r.net.toFixed(2), tax: r.tax.toDecimalPlaces(2).toFixed(2), gross: r.gross.toFixed(2) }));
}

export interface SaleReceiptInput {
  sale: Sale;
  shop: ReceiptShop;
  customerName?: string | null;
  cashier?: string | null;
  fiscal?: FiscalDocument | null;
}

export function saleReceipt({ sale, shop, customerName, cashier, fiscal }: SaleReceiptInput): ReceiptDoc {
  // amounts are in the sale's own currency; shop.currency is the shop's currency
  const currency = sale.currency_code || shop.currency;
  const money = (v: string | number) => fmt(v, currency, shop.locale);
  const foreign = !!sale.currency_code && sale.currency_code !== shop.currency && !!sale.exchange_rate;
  const paid = sale.payments.reduce((a, p) => a.plus(d(p.amount)), d(0));
  const change = sale.payments.reduce((a, p) => a.plus(d(p.change_given)), d(0));
  const balance = d(sale.total_amount).minus(paid);
  const b: ReceiptBlock[] = fiscal
    ? [...fiscalHeader(fiscal), pair('Sale', `#${sale.sale_number}`)]
    : [center(shop.name, { big: true }), center(`Receipt #${sale.sale_number}`), center(formatDateTime(sale.completed_at ?? sale.created_at))];
  if (foreign) b.push(pair('Rate', `1 ${shop.currency} = ${d(sale.exchange_rate).toFixed()} ${sale.currency_code}`));
  if (cashier) b.push(center(`Served by ${cashier}`));
  if (customerName && !fiscal?.buyer?.buyerTIN) b.push(center(`Customer: ${customerName}`));
  if (sale.status === 'cancelled') b.push(center('*** VOIDED ***', { big: true }));
  b.push(rule);
  for (const i of sale.items) {
    b.push(text(`${i.product_name}${i.variant_name && i.variant_name !== 'Default' ? ` ${i.variant_name}` : ''}${i.tax_code ? ` (${i.tax_code})` : ''}`));
    b.push(pair(`${formatQty(i.quantity)} × ${money(i.unit_price)}`, money(i.line_subtotal)));
    if (d(i.discount_amount).gt(0)) b.push(pair('  discount', `-${money(i.discount_amount)}`));
  }
  b.push(rule);
  const vat = d(sale.tax_total).gt(0);
  if (!sale.tax_inclusive && vat) b.push(pair('Subtotal (excl. VAT)', money(d(sale.subtotal).minus(d(sale.discount_total)).toFixed())));
  if (sale.tax_inclusive && d(sale.discount_total).gt(0)) b.push(pair('Discounts', `-${money(sale.discount_total)}`));
  if (!sale.tax_inclusive && vat) b.push(pair('VAT', money(sale.tax_total)));
  b.push(pair('TOTAL', money(sale.total_amount), { big: true }));
  if (sale.tax_inclusive && vat) b.push(pair('includes VAT', money(d(sale.tax_total).toDecimalPlaces(2).toFixed())));
  b.push(rule);
  for (const p of sale.payments) {
    b.push(pair(`${payLabel(p.payment_method)}${d(p.tendered_amount).gt(d(p.amount)) ? ` (tendered ${money(p.tendered_amount)})` : ''}`, money(p.amount)));
  }
  if (change.gt(0)) b.push(pair('Change', money(change.toFixed())));
  if (balance.gt(0)) b.push(pair('On account', money(balance.toFixed()), { big: true }));
  b.push(...taxTable(fiscal ? fiscal.taxes : saleTaxRows(sale), money));
  if (fiscal) b.push(...fiscalFooter(fiscal));
  else b.push(rule, center('Thank you!'));
  return { testId: 'receipt', blocks: b };
}

export interface OfflinePayment { method: string; amount: string; tendered: string; change: string; reference?: string | null }

export interface OfflineReceiptInput {
  shop: ReceiptShop;
  /** the phone's own number, e.g. "P3-0007": the server gives the sale its real number on sync */
  number: string;
  at: string;
  cashier?: string | null;
  lines: { name: string; quantity: string; unitPrice: string; total: string }[];
  total: string;
  /** VAT in the total (inclusive pricing) or added to it */
  vat?: { inclusive: boolean; amount: string } | null;
  /** one payment (the phone) … */
  payment?: OfflinePayment;
  /** … or several (the desktop's split payments) */
  payments?: OfflinePayment[];
  /** the customer, and what goes on their account (sold offline on account) */
  customer?: string | null;
  onAccount?: string | null;
}

/**
 * The receipt for a sale made without a connection. It says so plainly: the server records the sale
 * (and issues any fiscal tax invoice) when the till is back online.
 */
export function offlineReceipt(r: OfflineReceiptInput): ReceiptDoc {
  const money = (v: string | number) => fmt(v, r.shop.currency, r.shop.locale);
  const b: ReceiptBlock[] = [
    center(r.shop.name, { big: true }),
    { t: 'banner', lines: ['RECORDED OFFLINE', 'Not a tax invoice', 'Ask for the tax invoice later if you need one'] },
    center(`Receipt ${r.number}`, { testId: 'offline-number' }),
    center(formatDateTime(r.at)),
  ];
  if (r.cashier) b.push(center(`Served by ${r.cashier}`));
  if (r.customer) b.push(center(`Customer: ${r.customer}`));
  b.push(rule);
  for (const l of r.lines) {
    b.push(text(l.name));
    b.push(pair(`${formatQty(l.quantity)} × ${money(l.unitPrice)}`, money(l.total)));
  }
  b.push(rule);
  const vat = r.vat && d(r.vat.amount).gt(0) ? r.vat : null;
  if (vat && !vat.inclusive) b.push(pair('VAT', money(vat.amount)));
  b.push(pair('TOTAL', money(r.total), { big: true }));
  if (vat && vat.inclusive) b.push(pair('includes VAT', money(d(vat.amount).toDecimalPlaces(2).toFixed())));
  b.push(rule);
  const pays = r.payments ?? (r.payment ? [r.payment] : []);
  for (const p of pays) {
    b.push(pair(`${payLabel(p.method)}${d(p.tendered).gt(d(p.amount)) ? ` (tendered ${money(p.tendered)})` : ''}`, money(p.amount)));
    if (p.reference) b.push(pair('Reference', p.reference));
  }
  const change = pays.reduce((a, p) => a.plus(d(p.change)), d(0));
  if (change.gt(0)) b.push(pair('Change', money(change.toFixed(2))));
  if (r.onAccount && d(r.onAccount).gt(0)) b.push(pair('To customer account', money(r.onAccount)));
  b.push(rule, center('Thank you!'));
  return { testId: 'receipt', blocks: b };
}

/** A fiscal credit note (return or void), from the fiscal document alone. */
export function creditNote(doc: FiscalDocument, shop: ReceiptShop): ReceiptDoc {
  const money = (v: string | number) => fmt(v, doc.currency || shop.currency, shop.locale);
  const b: ReceiptBlock[] = [...fiscalHeader(doc), rule];
  for (const l of doc.lines) {
    b.push(text(`${l.name} (${l.tax_code})`));
    b.push(pair(`${formatQty(l.quantity)} × ${plain(l.price)}`, plain(l.total)));
  }
  b.push(rule, pair('TOTAL', money(doc.total), { big: true }));
  for (const p of doc.payments) b.push(pair(MONEY_TYPE[p.money_type] ?? p.money_type, plain(p.amount)));
  b.push(...taxTable(doc.taxes, money), ...fiscalFooter(doc));
  return { testId: 'credit-note', blocks: b };
}

const COUNTER: Record<string, string> = {
  SaleByTax: 'Sales by tax', SaleTaxByTax: 'VAT on sales', CreditNoteByTax: 'Credit notes by tax', CreditNoteTaxByTax: 'VAT on credit notes',
  DebitNoteByTax: 'Debit notes by tax', DebitNoteTaxByTax: 'VAT on debit notes', BalanceByMoneyType: 'Balance by payment type',
};

function counterLabel(c: FiscalCounter) {
  if (c.fiscalCounterMoneyType) return MONEY_TYPE[c.fiscalCounterMoneyType] ?? c.fiscalCounterMoneyType;
  return c.fiscalCounterTaxPercent === undefined || c.fiscalCounterTaxPercent === null ? 'Exempt' : `${d(c.fiscalCounterTaxPercent).toFixed()}%`;
}

/** Z report (closed day) or X report (day still open). */
export function zReport(r: FiscalDayReport): ReceiptDoc {
  const b: ReceiptBlock[] = [];
  if (r.simulation) b.push({ t: 'banner', lines: ['*** SIMULATION ***', 'NOT A FISCAL REPORT'] });
  b.push(center(r.taxpayer_name ?? '', { big: true }));
  if (r.branch_address) b.push(center(r.branch_address));
  b.push(center(`TIN: ${r.taxpayer_tin ?? ''}${r.vat_number ? ` · VAT No: ${r.vat_number}` : ''}`));
  b.push(rule, center(r.status === 'closed' ? 'Z REPORT' : 'X REPORT (day still open)', { big: true }));
  b.push(pair('Fiscal day', String(r.fiscal_day_no)), pair('Device ID', String(r.device_id)), pair('Serial no.', r.serial_no));
  b.push(pair('Opened', formatDateTime(r.opened_at)));
  if (r.closed_at) b.push(pair('Closed', formatDateTime(r.closed_at)));
  b.push(rule);
  for (const x of r.documents) {
    b.push(pair(`${x.receipt_type === 'CREDITNOTE' ? 'Credit notes' : x.receipt_type === 'DEBITNOTE' ? 'Debit notes' : 'Invoices'} (${x.status})`, `${x.count} · ${d(x.total).toFixed(2)}`));
  }
  const groups = new Map<string, FiscalCounter[]>();
  for (const c of r.counters) groups.set(c.fiscalCounterType, [...(groups.get(c.fiscalCounterType) ?? []), c]);
  for (const [type, cs] of groups) {
    b.push(rule, text(COUNTER[type] ?? type, { bold: true }));
    for (const c of cs) b.push(pair(`${counterLabel(c)} ${c.fiscalCounterCurrency}`, d(c.fiscalCounterValue).toFixed(2)));
  }
  if (!r.counters.length) b.push(center('No sales this day.'));
  if (r.close_hash) b.push(rule, text('Day signature hash:'), text(r.close_hash));
  return { testId: 'z-report', blocks: b };
}
