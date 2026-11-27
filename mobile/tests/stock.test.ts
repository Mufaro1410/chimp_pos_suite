import { describe, expect, it } from 'vitest';
import type { Product, PurchaseOrder, StockTransfer, Variant } from '@chimppos/core';
import {
  allArrived, countItems, countOne, countSummary, orderReceiptItems, receiveLinesFromOrder, receiveLinesFromTransfer, receiveOne,
  receiveSummary, reviewOrder, sendItems, sendOne, sendProblem, setCounted, setReceived, stepCounted, stepSend, transferReceiptItems,
} from '../src/lib/stock';

const v = (o: Partial<Variant>): Variant => ({
  id: 1, name: 'Default', sku: null, barcode: null, unit_id: 1, unit_code: 'ea', unit_name: 'Each', unit_symbol: '',
  selling_price: '2.00', cost_price: '1.50', tax_rate_id: null, is_default: true, is_active: true, version: 1, ...o,
});
const p = (id: number, name: string, variant: Variant): { p: Product; v: Variant } => ({
  p: { id, name, description: null, category_id: null, track_inventory: true, is_active: true, version: 1, variants: [variant] },
  v: variant,
});
const oil = p(1, 'Cooking Oil', v({ id: 11, cost_price: '3.00', sku: 'OIL' }));
const rice = p(2, 'Rice', v({ id: 21, unit_code: 'kg', unit_symbol: 'kg', cost_price: '0.80' }));
const soap = p(3, 'Soap', v({ id: 31, cost_price: null }));

describe('counting', () => {
  it('counts up per scan and keeps the system figure from the first scan', () => {
    let ls = countOne([], oil, '20', false, new Date('2026-11-27T08:00:00Z'));
    ls = countOne(ls, oil, '19', false);
    expect(ls).toHaveLength(1);
    expect(ls[0]).toMatchObject({ counted: '2', system: '20', countedAt: '2026-11-27T08:00:00.000Z' });
    ls = stepCounted(ls, 11, -1);
    ls = stepCounted(ls, 11, -1);
    ls = stepCounted(ls, 11, -1);
    expect(ls[0]!.counted).toBe('0'); // zero is a real count: the shelf is empty
  });
  it('summarises variances valued at cost, biggest first', () => {
    let ls = countOne([], oil, '20', false);
    ls = setCounted(ls, 11, '18');
    ls = countOne(ls, rice, '50', true);
    ls = setCounted(ls, 21, '51.25');
    ls = countOne(ls, soap, '4', false);
    ls = setCounted(ls, 31, '4');
    const s = countSummary(ls);
    expect(s).toMatchObject({ valid: true, products: 3, withVariance: 2 });
    expect(s.value.toFixed(2)).toBe('-5.00'); // −2 × 3.00 + 1.25 × 0.80
    expect(reviewOrder(ls).map((l) => l.variantId)).toEqual([11, 21, 31]);
    expect(countItems(ls).find((i) => i.variant_id === 21)).toMatchObject({ counted_quantity: '51.25', system_quantity: '50' });
  });
  it('refuses fractions of whole units and blanks', () => {
    let ls = countOne([], oil, '20', false);
    expect(countSummary(setCounted(ls, 11, '1.5')).valid).toBe(false);
    expect(countSummary(setCounted(ls, 11, '')).valid).toBe(false);
    ls = countOne([], rice, '2', true);
    expect(countSummary(setCounted(ls, 21, '1.5')).valid).toBe(true);
  });
});

const order = {
  id: 7, order_number: 3, supplier_id: 1, supplier_name: 'Acme', status: 'partially_received', order_date: '2026-11-20', expected_delivery_date: null,
  subtotal: '0', tax_total: '0', discount_total: '0', total_amount: '0', notes: null, created_at: '', version: 2,
  items: [
    { id: 70, variant_id: 11, product_name: 'Cooking Oil', variant_name: 'Default', sku: 'OIL', unit_code: 'ea', unit_name: 'Each', ordered_quantity: '12', received_quantity: '4', outstanding_quantity: '8', unit_cost: '3', line_total: '36' },
    { id: 71, variant_id: 21, product_name: 'Rice', variant_name: 'Default', sku: null, unit_code: 'kg', unit_name: 'Kilogram', ordered_quantity: '10', received_quantity: '10', outstanding_quantity: '0', unit_cost: '1', line_total: '10' },
    { id: 72, variant_id: 31, product_name: 'Soap', variant_name: 'Default', sku: null, unit_code: 'ea', unit_name: 'Each', ordered_quantity: '2', received_quantity: '0', outstanding_quantity: '2', unit_cost: '1', line_total: '2' },
  ],
} as PurchaseOrder;

describe('receiving a purchase order', () => {
  it('lists only what is still to come and counts scans against it', () => {
    let ls = receiveLinesFromOrder(order);
    expect(ls.map((l) => [l.itemId, l.expected])).toEqual([[70, '8'], [72, '2']]);
    let r = receiveOne(ls, 31);
    r = receiveOne(r.lines, 31);
    expect(r.ok && r.line.received).toBe('2');
    const third = receiveOne(r.lines, 31);
    expect(third).toMatchObject({ ok: false, reason: 'all_in' });
    expect(receiveOne(r.lines, 21)).toMatchObject({ ok: false, reason: 'not_on_list' });
    ls = r.lines;
    expect(receiveSummary(ls)).toMatchObject({ valid: true, arrived: 1, short: 1, any: true });
    expect(orderReceiptItems(ls)).toEqual([{ purchase_order_item_id: 72, quantity_received: '2' }]);
  });
  it('fills everything in at once and refuses more than ordered', () => {
    const ls = allArrived(receiveLinesFromOrder(order));
    expect(receiveSummary(ls)).toMatchObject({ valid: true, arrived: 2, short: 0 });
    expect(receiveSummary(setReceived(ls, 70, '9')).valid).toBe(false);
  });
});

describe('transfers', () => {
  const t = { items: [{ id: 5, variant_id: 11, product_name: 'Cooking Oil', variant_name: 'Default', sku: null, unit_code: 'ea', quantity_sent: '6', quantity_received: null }] } as StockTransfer;
  it('records every line on receipt, shortfalls included', () => {
    const ls = setReceived(receiveLinesFromTransfer(t), 5, '5');
    expect(transferReceiptItems(ls)).toEqual([{ item_id: 5, quantity_received: '5' }]);
    expect(transferReceiptItems(receiveLinesFromTransfer(t))).toEqual([{ item_id: 5, quantity_received: '0' }]);
  });
  it('builds a send list and checks what is available', () => {
    let ls = sendOne([], oil, '3', false);
    ls = sendOne(ls, oil, '3', false);
    expect(sendProblem(ls[0]!)).toBeNull();
    ls = stepSend(ls, 11, 1);
    ls = stepSend(ls, 11, 1);
    expect(sendProblem(ls[0]!)).toBe('Only 3 here.');
    expect(sendItems(ls)).toEqual([{ variant_id: 11, quantity: '4' }]);
    ls = stepSend(stepSend(stepSend(stepSend(ls, 11, -1), 11, -1), 11, -1), 11, -1);
    expect(ls).toHaveLength(0);
  });
});
