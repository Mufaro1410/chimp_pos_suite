/**
 * Stock work on the phone as plain functions (tested apart from the screens): a count sheet, receiving
 * a purchase order or a transfer line by line, and a list of products to send.
 */
import { d, isDecimalString, type PurchaseOrder, type StockCountLineInput, type StockTransfer } from '@chimppos/core';
import type { Pick } from './cart';

export const qtyOk = (q: string, allowsDecimal: boolean, allowZero = false) =>
  isDecimalString(q.trim(), allowsDecimal ? 4 : 0) && (allowZero ? d(q).gte(0) : d(q).gt(0));

const plusOne = (q: string) => (isDecimalString(q.trim(), 4) ? d(q).plus(1).toFixed() : '1');
const minusOne = (q: string) => (isDecimalString(q.trim(), 4) && d(q).gte(1) ? d(q).minus(1).toFixed() : '0');

// ------------------------------------------------------------------ counting

export interface CountLine {
  variantId: number;
  name: string;
  sku: string | null;
  unit: string;
  allowsDecimal: boolean;
  /** what the system held when the product was first counted */
  system: string;
  counted: string;
  /** cost price, to value the variance */
  cost: string | null;
  countedAt: string;
}

/** Counts one more of a product; the first time, records what the system held then. */
export function countOne(lines: CountLine[], pick: Pick, system: string, allowsDecimal: boolean, now = new Date()): CountLine[] {
  const i = lines.findIndex((l) => l.variantId === pick.v.id);
  if (i >= 0) return lines.map((l, j) => (j === i ? { ...l, counted: plusOne(l.counted) } : l));
  return [
    {
      variantId: pick.v.id, name: `${pick.p.name}${pick.v.name && pick.v.name !== 'Default' ? ` ${pick.v.name}` : ''}`, sku: pick.v.sku,
      unit: pick.v.unit_symbol || pick.v.unit_code, allowsDecimal, system: d(system).toFixed(), counted: '1',
      cost: pick.v.cost_price, countedAt: now.toISOString(),
    },
    ...lines,
  ];
}

export const setCounted = (lines: CountLine[], variantId: number, counted: string) => lines.map((l) => (l.variantId === variantId ? { ...l, counted } : l));
export const stepCounted = (lines: CountLine[], variantId: number, by: 1 | -1) =>
  lines.map((l) => (l.variantId === variantId ? { ...l, counted: by === 1 ? plusOne(l.counted) : minusOne(l.counted) } : l));
export const removeCount = (lines: CountLine[], variantId: number) => lines.filter((l) => l.variantId !== variantId);

export const countLineOk = (l: CountLine) => qtyOk(l.counted, l.allowsDecimal, true);
export const variance = (l: CountLine) => (countLineOk(l) ? d(l.counted).minus(d(l.system)) : d(0));

export function countSummary(lines: CountLine[]) {
  const valid = lines.length > 0 && lines.every(countLineOk);
  const off = lines.filter((l) => countLineOk(l) && !variance(l).isZero());
  const value = off.reduce((a, l) => a.plus(variance(l).times(d(l.cost ?? 0)).toDecimalPlaces(2)), d(0));
  return { valid, products: lines.length, withVariance: off.length, value };
}

export function countItems(lines: CountLine[]): StockCountLineInput[] {
  return lines.map((l) => ({ variant_id: l.variantId, counted_quantity: d(l.counted).toFixed(), system_quantity: l.system, counted_at: l.countedAt }));
}

/** Lines with a variance first (biggest first), then the rest by name: the review order. */
export function reviewOrder(lines: CountLine[]): CountLine[] {
  return [...lines].sort((a, b) => {
    const va = variance(a).abs(), vb = variance(b).abs();
    if (va.isZero() !== vb.isZero()) return va.isZero() ? 1 : -1;
    return vb.cmp(va) || a.name.localeCompare(b.name);
  });
}

// ------------------------------------------------------------------ receiving (purchase orders and transfers)

export interface ReceiveLine {
  /** purchase order item id, or transfer item id */
  itemId: number;
  variantId: number;
  name: string;
  sku: string | null;
  unit: string;
  /** still to come (purchase order) or sent (transfer) */
  expected: string;
  received: string;
}

export function receiveLinesFromOrder(po: PurchaseOrder): ReceiveLine[] {
  return po.items
    .filter((i) => d(i.outstanding_quantity).gt(0))
    .map((i) => ({ itemId: i.id, variantId: i.variant_id, name: lineName(i.product_name, i.variant_name), sku: i.sku, unit: i.unit_code, expected: d(i.outstanding_quantity).toFixed(), received: '0' }));
}

export function receiveLinesFromTransfer(t: StockTransfer): ReceiveLine[] {
  return t.items.map((i) => ({ itemId: i.id, variantId: i.variant_id, name: lineName(i.product_name, i.variant_name), sku: i.sku, unit: i.unit_code, expected: d(i.quantity_sent).toFixed(), received: '0' }));
}

const lineName = (p: string, v: string) => `${p}${v && v !== 'Default' ? ` ${v}` : ''}`;

export type ScanResult = { lines: ReceiveLine[]; ok: true; line: ReceiveLine } | { lines: ReceiveLine[]; ok: false; reason: 'not_on_list' | 'all_in'; line?: ReceiveLine };

/** One scanned item arrived: count it against its line. */
export function receiveOne(lines: ReceiveLine[], variantId: number): ScanResult {
  const line = lines.find((l) => l.variantId === variantId);
  if (!line) return { lines, ok: false, reason: 'not_on_list' };
  if (isDecimalString(line.received, 4) && d(line.received).gte(d(line.expected))) return { lines, ok: false, reason: 'all_in', line };
  const next = lines.map((l) => (l === line ? { ...l, received: plusOne(l.received) } : l));
  return { lines: next, ok: true, line: next.find((l) => l.itemId === line.itemId)! };
}

export const setReceived = (lines: ReceiveLine[], itemId: number, received: string) => lines.map((l) => (l.itemId === itemId ? { ...l, received } : l));
export const stepReceived = (lines: ReceiveLine[], itemId: number, by: 1 | -1) =>
  lines.map((l) => (l.itemId === itemId ? { ...l, received: by === 1 ? plusOne(l.received) : minusOne(l.received) } : l));
export const allArrived = (lines: ReceiveLine[]) => lines.map((l) => ({ ...l, received: l.expected }));

/** Received must be a number from 0 up to what was expected. */
export const receiveLineOk = (l: ReceiveLine) => isDecimalString(l.received.trim(), 4) && d(l.received).gte(0) && d(l.received).lte(d(l.expected));

export function receiveSummary(lines: ReceiveLine[]) {
  const valid = lines.every(receiveLineOk);
  const arrived = lines.filter((l) => receiveLineOk(l) && d(l.received).gt(0)).length;
  const short = lines.filter((l) => receiveLineOk(l) && d(l.received).lt(d(l.expected))).length;
  return { valid, arrived, short, any: arrived > 0 };
}

/** Goods-receipt lines for a purchase order: only what arrived. */
export const orderReceiptItems = (lines: ReceiveLine[]) =>
  lines.filter((l) => d(l.received).gt(0)).map((l) => ({ purchase_order_item_id: l.itemId, quantity_received: d(l.received).toFixed() }));

/** What arrived of a transfer: every line, so a shortfall (even all of it) is recorded. */
export const transferReceiptItems = (lines: ReceiveLine[]) => lines.map((l) => ({ item_id: l.itemId, quantity_received: d(l.received).toFixed() }));

// ------------------------------------------------------------------ sending

export interface SendLine {
  variantId: number;
  name: string;
  sku: string | null;
  unit: string;
  allowsDecimal: boolean;
  /** available at the source when added */
  available: string;
  qty: string;
}

export function sendOne(lines: SendLine[], pick: Pick, available: string, allowsDecimal: boolean): SendLine[] {
  const i = lines.findIndex((l) => l.variantId === pick.v.id);
  if (i >= 0) return lines.map((l, j) => (j === i ? { ...l, qty: plusOne(l.qty) } : l));
  return [
    { variantId: pick.v.id, name: lineName(pick.p.name, pick.v.name), sku: pick.v.sku, unit: pick.v.unit_symbol || pick.v.unit_code, allowsDecimal, available: d(available).toFixed(), qty: '1' },
    ...lines,
  ];
}

export const setSendQty = (lines: SendLine[], variantId: number, qty: string) => lines.map((l) => (l.variantId === variantId ? { ...l, qty } : l));
export const stepSend = (lines: SendLine[], variantId: number, by: 1 | -1) => {
  const l = lines.find((x) => x.variantId === variantId);
  if (by === -1 && l && qtyOk(l.qty, l.allowsDecimal) && d(l.qty).lte(1)) return lines.filter((x) => x.variantId !== variantId);
  return lines.map((x) => (x.variantId === variantId ? { ...x, qty: by === 1 ? plusOne(x.qty) : minusOne(x.qty) } : x));
};

export function sendProblem(l: SendLine): string | null {
  if (!qtyOk(l.qty, l.allowsDecimal)) return l.allowsDecimal ? 'Enter a quantity above zero.' : `Whole numbers only (${l.unit || 'each'}).`;
  if (d(l.qty).gt(d(l.available))) return `Only ${d(l.available).toFixed()} here.`;
  return null;
}

export const sendItems = (lines: SendLine[]) => lines.map((l) => ({ variant_id: l.variantId, quantity: d(l.qty).toFixed() }));
