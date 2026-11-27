export { PAYMENT_LABEL, payLabel } from '@chimppos/core';

export const SALE_STATUS: Record<string, { label: string; tone: 'neutral' | 'success' | 'danger' | 'warn' | 'info' }> = {
  draft: { label: 'Draft', tone: 'warn' },
  completed: { label: 'Completed', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

export const CASH_MOVEMENT_LABEL: Record<string, string> = {
  cash_in: 'Cash in', cash_out: 'Cash out', paid_out: 'Paid out', cash_drop: 'Cash drop (to safe/bank)',
};

export const PO_STATUS: Record<string, { label: string; tone: 'neutral' | 'success' | 'danger' | 'warn' | 'info' }> = {
  draft: { label: 'Draft', tone: 'warn' },
  ordered: { label: 'Ordered', tone: 'info' },
  partially_received: { label: 'Partly received', tone: 'info' },
  received: { label: 'Received', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

export const STATEMENT_LABEL: Record<string, string> = {
  sale: 'Sale', sale_payment: 'Paid at till', account_receipt: 'Payment received', credit_note: 'Credit note',
  sale_return: 'Return', sale_refund: 'Refund', supplier_invoice: 'Invoice', supplier_payment: 'Payment made',
  payment_reversal: 'Payment reversed', credit_note_reversal: 'Credit note reversed',
};

/** Today's date (local) as YYYY-MM-DD. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function monthStart(): string {
  return `${today().slice(0, 8)}01`;
}

/** First and last day of last month, e.g. ['2026-10-01', '2026-10-31']. */
export function lastMonth(): [string, string] {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const last = new Date(now.getFullYear(), now.getMonth(), 0);
  const f = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  return [f(first), f(last)];
}
