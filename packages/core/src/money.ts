import Decimal from 'decimal.js';

export type { Decimal };
import type { Dec } from './types';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

export type Numeric = string | number | Decimal | null | undefined;

/** Parse anything numeric-ish into an exact Decimal (empty/invalid -> 0). */
export function d(value: Numeric): Decimal {
  if (value === null || value === undefined || value === '') return new Decimal(0);
  try {
    return new Decimal(value);
  } catch {
    return new Decimal(0);
  }
}

/**
 * A money amount in whole cents, half away from zero (4.725 -> 4.73), exactly as the server rounds
 * sale lines. Use it for quantity x price so weighed goods never leave fractions of a cent.
 */
export function cents(value: Numeric): Decimal {
  return d(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function sum(values: Numeric[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(d(v)), new Decimal(0));
}

/** True for a plain non-negative decimal string with at most `maxDp` decimals ("12", "12.5", "0.0001"). */
export function isDecimalString(value: string, maxDp = 4): boolean {
  if (!/^\d+(\.\d+)?$/.test(value.trim())) return false;
  const frac = value.trim().split('.')[1];
  return (frac?.length ?? 0) <= maxDp;
}

/** Wire format for the API: plain decimal text, no exponent, trailing zeros removed ("2.5"). */
export function toWire(value: Numeric): Dec {
  return d(value).toFixed();
}

export function formatMoney(value: Numeric, currency = 'USD', locale?: string): string {
  const amount = d(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/** Quantities: up to 4 decimals, trailing zeros trimmed ("3", "2.5"). */
export function formatQty(value: Numeric): string {
  return d(value).toDecimalPlaces(4).toFixed();
}

export function isNegative(value: Numeric): boolean {
  return d(value).isNegative() && !d(value).isZero();
}

/** A price in the shop's own currency, in another currency at `rate`, to the cent (as the server converts). */
export function convertPrice(price: Numeric, rate: Numeric): string {
  return d(rate).eq(1) ? d(price).toFixed() : cents(d(price).times(d(rate))).toFixed(2);
}

/** "1 USD = 26.75 ZWG" */
export function rateText(base: string, code: string, rate: Numeric): string {
  return `1 ${base} = ${d(rate).toFixed()} ${code}`;
}
