/** Returns, refunds and voids on the phone, as plain functions (tested apart from the screens). */
import { d, formatQty, isDecimalString, type ItemCondition, type Sale, type SaleRefund, type SaleReturn } from '@chimppos/core';

export const CONDITIONS: { id: ItemCondition; title: string }[] = [
  { id: 'resellable', title: 'Back on the shelf' },
  { id: 'damaged', title: 'Damaged' },
  { id: 'unsellable', title: 'Cannot be sold' },
];

/** How much of each sale line has already come back. */
export function returnedBy(returns: SaleReturn[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const r of returns) for (const i of r.items) out[i.sale_item_id] = d(out[i.sale_item_id] ?? 0).plus(d(i.quantity)).toFixed();
  return out;
}

export const leftToReturn = (sale: Sale, returned: Record<number, string>, itemId: number) => {
  const i = sale.items.find((x) => x.id === itemId);
  return i ? d(i.quantity).minus(d(returned[itemId] ?? 0)) : d(0);
};

/** Why the return cannot be recorded yet, or null. */
export function returnProblem(sale: Sale, returned: Record<number, string>, qty: Record<number, string>, reason: string): string | null {
  let any = false;
  for (const i of sale.items) {
    const v = (qty[i.id] ?? '').trim();
    if (!v) continue;
    if (!isDecimalString(v, 4) || d(v).lt(0)) return `Enter a valid quantity for ${i.product_name}.`;
    const left = leftToReturn(sale, returned, i.id);
    if (d(v).gt(left)) return `Only ${formatQty(left.toFixed())} of ${i.product_name} can still be returned.`;
    if (d(v).gt(0)) any = true;
  }
  if (!any) return 'Enter how many of at least one item came back.';
  if (!reason.trim()) return 'Give a reason for the return.';
  return null;
}

/** What is still owed back for a return, after refunds already paid. */
export function refundDue(ret: SaleReturn, refunds: SaleRefund[]): string {
  const value = ret.items.reduce((a, i) => a.plus(d(i.refundable_amount)), d(0));
  const paid = refunds.filter((r) => r.return_id === ret.id).reduce((a, r) => a.plus(d(r.amount)), d(0));
  const due = value.minus(paid);
  return (due.gt(0) ? due : d(0)).toDecimalPlaces(2).toFixed(2);
}

/** A sale can be voided whole while nothing came back, and when it was paid in full (not on account). */
export function canVoid(sale: Sale, hasReturns: boolean, voided: boolean): { ok: boolean; why?: string } {
  if (sale.status !== 'completed' || voided) return { ok: false, why: 'Only completed sales can be voided.' };
  if (hasReturns) return { ok: false, why: 'Items from this sale were already returned: use Return items for the rest.' };
  const paid = sale.payments.reduce((a, p) => a.plus(d(p.amount)), d(0));
  if (paid.lt(d(sale.total_amount))) return { ok: false, why: 'Part of this sale is on the customer’s account: void it on the desktop app.' };
  return { ok: true };
}
