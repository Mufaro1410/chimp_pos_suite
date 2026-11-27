import { d, type Decimal } from './money';
import type { TaxRate } from './types';

export interface LineTaxInfo {
  code: string;
  /** e.g. 15.5; 0 for zero-rated and exempt */
  percent: Decimal;
  exempt: boolean;
}

/** The tax category a variant falls in (its own, or the shop default). */
export function taxFor(rates: TaxRate[] | undefined, taxRateId: number | null | undefined): LineTaxInfo | null {
  const r = (rates ?? []).find((x) => (taxRateId ? x.id === taxRateId : x.is_default));
  if (!r) return null;
  return { code: r.code, percent: d(r.percent ?? 0), exempt: r.percent === null };
}

/**
 * VAT for one line worth `amount` (after discount), exactly as the server computes it:
 * inclusive pricing extracts it (4 dp); exclusive pricing adds it rounded to cents.
 */
export function lineVat(amount: Decimal, t: LineTaxInfo | null, inclusive: boolean): { tax: Decimal; total: Decimal } {
  if (!t || t.exempt || t.percent.isZero()) return { tax: d(0), total: amount };
  if (inclusive) return { tax: amount.times(t.percent).div(t.percent.plus(100)).toDecimalPlaces(4), total: amount };
  const tax = amount.times(t.percent).div(100).toDecimalPlaces(2);
  return { tax, total: amount.plus(tax) };
}

export function taxLabel(t: { code: string; percent: string | null; exempt?: boolean } | TaxRate): string {
  if (t.percent === null) return `${t.code} Exempt`;
  return `${t.code} ${d(t.percent).toFixed()}%`;
}
