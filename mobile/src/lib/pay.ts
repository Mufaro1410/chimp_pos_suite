/** Taking payment on the phone: one payment per sale (cash, card, mobile money or other). */
import { ApiError, NetworkError, d, errorMessage, isDecimalString, type Decimal, type PaymentMethod, type SalePaymentInput } from '@chimppos/core';

export const METHODS: PaymentMethod[] = ['cash', 'card', 'mobile_money', 'other'];

/** a payment method, or the whole amount on the customer's account */
export type PayMethod = PaymentMethod | 'account';

export interface PayInput {
  method: PayMethod;
  total: string;
  /** cash handed over ('' = exact) */
  tendered: string;
  reference: string;
  /** an open shift on the chosen register; cash needs one */
  cashOpen: boolean;
}

export function change(p: Pick<PayInput, 'method' | 'total' | 'tendered'>): Decimal {
  if (p.method !== 'cash' || !isDecimalString(p.tendered, 4)) return d(0);
  const c = d(p.tendered).minus(d(p.total));
  return c.gt(0) ? c : d(0);
}

/** Why the payment cannot go through yet, or null. */
export function payProblem(p: PayInput): string | null {
  if (!(d(p.total).gt(0))) return 'The total must be above zero.';
  if (p.method === 'cash') {
    if (!p.cashOpen) return 'No shift is open on this phone’s register. Open it in Settings, or take card or mobile money.';
    if (p.tendered && (!isDecimalString(p.tendered, 4) || d(p.tendered).lt(d(p.total)))) return 'Cash given must be at least the total.';
  }
  return null;
}

/** The payment to send; none for a sale put on the customer's account. */
export function payment(p: PayInput): SalePaymentInput | null {
  if (p.method === 'account') return null;
  return {
    payment_method: p.method,
    amount: d(p.total).toFixed(),
    tendered_amount: p.method === 'cash' && p.tendered ? d(p.tendered).toFixed() : d(p.total).toFixed(),
    reference: p.method === 'cash' ? null : p.reference.trim() || null,
  };
}

/**
 * Quick "cash given" amounts: the next few round figures at or above the total
 * (e.g. 7.30 → 7.30, 8, 10, 20, 50).
 */
export function cashSuggestions(total: string): string[] {
  const t = d(total);
  if (!t.gt(0)) return [];
  const out = [t.toFixed(2)];
  for (const step of [1, 5, 10, 20, 50, 100, 500, 1000]) {
    const up = t.div(step).ceil().times(step);
    const s = up.toFixed(2);
    if (up.gt(t) && !out.includes(s)) out.push(s);
    if (out.length >= 5) break;
  }
  return out;
}

export function checkoutMessage(e: unknown): string {
  if (e instanceof NetworkError) return 'The connection dropped. Press “Complete sale” again: it is safe, the sale cannot be charged twice.';
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'INVALID_PAYMENT': return 'The payment does not match the total, or the customer’s credit limit would be exceeded.';
      case 'CREDIT_CURRENCY': return 'Sales on account are in the shop’s own currency only.';
      case 'DISCOUNT_PERMISSION_REQUIRED': return 'Your role cannot lower prices or give discounts.';
      case 'INVALID_PRICE': return 'A price is higher than the product’s list price.';
      case 'DECIMAL_QUANTITY_NOT_ALLOWED': return 'One of the products is sold in whole units only.';
      case 'VERSION_CONFLICT': return 'This sale was changed somewhere else. Go back and try again.';
      case 'EXCHANGE_RATE_CHANGED': return 'The exchange rate has just changed. The cart has been re-priced: check the total and take payment again.';
      case 'CASH_REGISTER_REQUIRED':
      case 'CASH_SESSION_NOT_OPEN':
      case 'SESSION_NOT_OPEN':
        return 'The register’s shift is not open. Open it in Settings, or take card or mobile money.';
    }
  }
  return errorMessage(e);
}
