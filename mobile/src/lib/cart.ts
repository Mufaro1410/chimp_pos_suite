/**
 * The till's cart, as plain functions so the logic is tested apart from the screens.
 * Amounts follow the server exactly: whole-cent lines, prices converted from the shop's own currency.
 */
import { cents, convertPrice, d, isDecimalString, lineVat, taxFor, uuid, type Decimal, type Product, type SaleLineInput, type TaxRate, type Variant } from '@chimppos/core';

export interface Line {
  key: string;
  variantId: number;
  name: string;
  variantName: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  allowsDecimal: boolean;
  /** list price in the shop's own currency */
  basePrice: string;
  /** charged price in the sale's currency */
  unitPrice: string;
  qty: string;
  taxRateId: number | null;
}

export interface Pick {
  p: Product;
  v: Variant;
}

/** Active products flattened to sellable variants. */
export function sellable(products: Product[]): Pick[] {
  return products.filter((p) => p.is_active).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ p, v })));
}

/**
 * What a scanned or typed code adds: the one variant whose barcode or SKU matches exactly, or the only
 * result. Null when nothing (or more than one thing) matches, so the person chooses.
 */
export function matchCode(picks: Pick[], code: string): Pick | null {
  const term = code.trim();
  if (!term) return null;
  const exact = picks.filter(({ v }) => v.barcode === term || v.sku?.toLowerCase() === term.toLowerCase());
  if (exact.length === 1) return exact[0]!;
  if (exact.length === 0 && picks.length === 1) return picks[0]!;
  return null;
}

/** Adds one of a variant at `rate` (units of the sale currency per 1 of the shop's), merging with a line already in the cart. */
export function addLine(lines: Line[], { p, v }: Pick, rate: string, allowsDecimal: boolean): Line[] {
  const price = convertPrice(v.selling_price, rate);
  const i = lines.findIndex((l) => l.variantId === v.id && d(l.unitPrice).eq(d(price)));
  if (i >= 0) return lines.map((l, j) => (j === i ? { ...l, qty: d(l.qty).plus(1).toFixed() } : l));
  return [
    ...lines,
    {
      key: uuid(), variantId: v.id, name: p.name, variantName: v.name, sku: v.sku, barcode: v.barcode,
      unit: v.unit_symbol || v.unit_code, allowsDecimal, basePrice: d(v.selling_price).toFixed(),
      unitPrice: price, qty: '1', taxRateId: v.tax_rate_id ?? null,
    },
  ];
}

/** Every line priced again from its own-currency price at `rate` (after a currency switch or a new rate). */
export function reprice(lines: Line[], rate: string): Line[] {
  return lines.map((l) => ({ ...l, unitPrice: convertPrice(l.basePrice, rate) }));
}

export function setQty(lines: Line[], key: string, qty: string): Line[] {
  return lines.map((l) => (l.key === key ? { ...l, qty } : l));
}

/** +1 / −1; going below one removes the line. */
export function step(lines: Line[], key: string, by: 1 | -1): Line[] {
  const l = lines.find((x) => x.key === key);
  if (!l) return lines;
  if (by === -1 && validQty(l) && d(l.qty).lte(1)) return lines.filter((x) => x.key !== key);
  const base = validQty(l) ? d(l.qty) : d(0);
  return setQty(lines, key, base.plus(by).toFixed());
}

export const validQty = (l: Line) => isDecimalString(l.qty, l.allowsDecimal ? 4 : 0) && d(l.qty).gt(0);

/** Line amount in whole cents, as the server works it out (0.75 kg × 1.10 = 0.83). */
export const lineTotal = (l: Line): Decimal => cents(d(l.qty).times(d(l.unitPrice)));

export interface Totals {
  net: Decimal;
  tax: Decimal;
  total: Decimal;
  valid: boolean;
  count: number;
}

export function totals(lines: Line[], tax: { vatRegistered: boolean; inclusive: boolean; rates: TaxRate[] | undefined }): Totals {
  let net = d(0), vat = d(0), total = d(0), count = d(0);
  let valid = lines.length > 0;
  for (const l of lines) {
    if (!validQty(l)) {
      valid = false;
      continue;
    }
    const amount = lineTotal(l);
    const r = tax.vatRegistered ? lineVat(amount, taxFor(tax.rates, l.taxRateId), tax.inclusive) : { tax: d(0), total: amount };
    net = net.plus(amount);
    vat = vat.plus(r.tax);
    total = total.plus(r.total);
    count = count.plus(d(l.qty));
  }
  return { net, tax: vat, total, valid, count: count.toNumber() };
}

export function saleItems(lines: Line[]): SaleLineInput[] {
  return lines.map((l) => ({ variant_id: l.variantId, quantity: d(l.qty).toFixed(), unit_price: d(l.unitPrice).toFixed(), discount_amount: null }));
}
