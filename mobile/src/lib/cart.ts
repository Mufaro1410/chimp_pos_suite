/**
 * The till's cart, as plain functions so the logic is tested apart from the screens.
 * Amounts follow the server exactly: whole-cent lines, prices converted from the shop's own currency.
 */
import { cents, convertPrice, d, isDecimalString, lineVat, taxFor, uuid, type Decimal, type Product, type Sale, type SaleLineInput, type TaxRate, type Variant } from '@chimppos/core';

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
  /** list price in the sale's currency (the most that may be charged) */
  listPrice: string;
  /** charged price in the sale's currency (lowered with sales.discount) */
  unitPrice: string;
  qty: string;
  /** money off the line, in the sale's currency ('' = none) */
  discount: string;
  taxRateId: number | null;
  /** a resumed sale's lines keep the VAT category they were sold under */
  taxCode?: string | null;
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
  const i = lines.findIndex((l) => l.variantId === v.id && d(l.unitPrice).eq(d(price)) && !l.discount);
  if (i >= 0) return lines.map((l, j) => (j === i ? { ...l, qty: d(l.qty).plus(1).toFixed() } : l));
  return [
    ...lines,
    {
      key: uuid(), variantId: v.id, name: p.name, variantName: v.name, sku: v.sku, barcode: v.barcode,
      unit: v.unit_symbol || v.unit_code, allowsDecimal, basePrice: d(v.selling_price).toFixed(),
      listPrice: price, unitPrice: price, qty: '1', discount: '', taxRateId: v.tax_rate_id ?? null,
    },
  ];
}

/** Every line priced again from its own-currency price at `rate` (after a currency switch or a new rate); price changes and discounts are cleared. */
export function reprice(lines: Line[], rate: string): Line[] {
  return lines.map((l) => {
    const price = convertPrice(l.basePrice, rate);
    return { ...l, listPrice: price, unitPrice: price, discount: '' };
  });
}

/** Changes a line's price and/or discount. */
export function edit(lines: Line[], key: string, patch: Partial<Pick2<Line, 'unitPrice' | 'discount' | 'qty'>>): Line[] {
  return lines.map((l) => (l.key === key ? { ...l, ...patch } : l));
}
type Pick2<T, K extends keyof T> = { [P in K]: T[P] };

export const remove = (lines: Line[], key: string) => lines.filter((l) => l.key !== key);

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
/** A price may be lowered (with permission), never raised above the list price. */
export const validPrice = (l: Line) => isDecimalString(l.unitPrice, 4) && d(l.unitPrice).lte(d(l.listPrice));
export const validDiscount = (l: Line) => !l.discount || (validQty(l) && isDecimalString(l.discount, 2) && d(l.discount).lte(cents(d(l.qty).times(d(l.unitPrice)))));
export const validLine = (l: Line) => validQty(l) && validPrice(l) && validDiscount(l);
/** The line was changed from its list price (shows "was …"). */
export const changed = (l: Line) => !!l.discount || !d(l.unitPrice).eq(d(l.listPrice));

/** Line amount in whole cents, as the server works it out (0.75 kg × 1.10 = 0.83), less any discount. */
export const lineTotal = (l: Line): Decimal => cents(d(l.qty).times(d(l.unitPrice))).minus(cents(l.discount || 0));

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
    if (!validLine(l)) {
      valid = false;
      continue;
    }
    const amount = lineTotal(l);
    const r = tax.vatRegistered ? lineVat(amount, lineTax(tax.rates, l), tax.inclusive) : { tax: d(0), total: amount };
    net = net.plus(amount);
    vat = vat.plus(r.tax);
    total = total.plus(r.total);
    count = count.plus(d(l.qty));
  }
  return { net, tax: vat, total, valid, count: count.toNumber() };
}

function lineTax(rates: TaxRate[] | undefined, l: Line) {
  if (l.taxCode) {
    const r = (rates ?? []).find((x) => x.code === l.taxCode);
    if (r) return taxFor([r], r.id);
  }
  return taxFor(rates, l.taxRateId);
}

export function saleItems(lines: Line[]): SaleLineInput[] {
  return lines.map((l) => ({
    variant_id: l.variantId, quantity: d(l.qty).toFixed(), unit_price: d(l.unitPrice).toFixed(),
    discount_amount: l.discount ? d(l.discount).toFixed() : null,
  }));
}

/**
 * The cart for a parked sale, at the prices it was parked at (taken as the list prices, so they stay
 * valid). `unitIdOf` finds a product's unit, to know whether it may be sold in fractions.
 */
export function linesFromSale(s: Sale, allowsDecimal: (unitId: number) => boolean, unitIdOf: (variantId: number) => number | undefined): Line[] {
  return s.items.map((i) => {
    const price = d(i.unit_price).toFixed();
    const base = s.exchange_rate && !d(s.exchange_rate).eq(1) ? d(i.unit_price).div(d(s.exchange_rate)).toDecimalPlaces(4).toFixed() : price;
    const unitId = unitIdOf(i.variant_id);
    return {
      key: uuid(), variantId: i.variant_id, name: i.product_name, variantName: i.variant_name, sku: i.sku, barcode: null,
      unit: i.unit_code, allowsDecimal: unitId === undefined ? true : allowsDecimal(unitId), basePrice: base, listPrice: price, unitPrice: price,
      qty: d(i.quantity).toFixed(), discount: d(i.discount_amount).isZero() ? '' : d(i.discount_amount).toFixed(), taxRateId: null, taxCode: i.tax_code,
    };
  });
}

/** Screens at least this wide (a phone turned sideways, a tablet) show products as tiles beside the cart. */
export const WIDE_TILL = 700;
export const CART_PANEL = 380;

/** How many product tiles fit across the space left of the cart. */
export function gridColumns(screenWidth: number): number {
  return Math.max(2, Math.min(6, Math.floor((screenWidth - CART_PANEL - 16) / 160)));
}
