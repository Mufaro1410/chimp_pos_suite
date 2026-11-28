import { describe, expect, it } from 'vitest';
import type { SyncPushResult } from '@chimppos/core';
import { applyPage, browse, emptyCatalog, findLocal, search, toProducts } from '../src/offline/catalog';
import { applyResults, localNumber, nextBatch, type OutboxOp } from '../src/offline/outbox';

const cat = () => {
  let c = { ...emptyCatalog(), units: [{ id: 1, code: 'ea', name: 'Each', symbol: null, allows_decimal: false }, { id: 2, code: 'kg', name: 'Kilogram', symbol: 'kg', allows_decimal: true }] };
  c = applyPage(c, 'products', [
    { id: 1, category_id: null, name: 'Bread', description: null, track_inventory: true, is_active: true, version: 1 },
    { id: 2, category_id: null, name: 'Rice', description: null, track_inventory: true, is_active: true, version: 1 },
    { id: 3, category_id: null, name: 'Old soap', description: null, track_inventory: true, is_active: false, version: 1 },
  ]);
  c = applyPage(c, 'variants', [
    { id: 11, product_id: 1, name: 'Default', sku: 'BRD', barcode: '6001234567899', unit_id: 1, selling_price: '1.10', cost_price: '0.6', tax_rate_id: null, is_default: true, is_active: true, version: 1 },
    { id: 21, product_id: 2, name: 'Loose', sku: 'RICE', barcode: null, unit_id: 2, selling_price: '1.80', cost_price: null, tax_rate_id: null, is_default: true, is_active: true, version: 1 },
    { id: 31, product_id: 3, name: 'Default', sku: 'SOAP', barcode: '111', unit_id: 1, selling_price: '1', cost_price: null, tax_rate_id: null, is_default: true, is_active: true, version: 1 },
  ]);
  return c;
};

describe('the local copy', () => {
  it('builds products with their units and searches like the server', () => {
    const products = toProducts(cat());
    expect(products.map((p) => p.name)).toEqual(['Bread', 'Old soap', 'Rice']);
    expect(products[2]!.variants[0]).toMatchObject({ unit_code: 'kg', unit_symbol: 'kg' });
    expect(search(products, 'ric').map((x) => x.v.id)).toEqual([21]);
    expect(search(products, 'soap')).toEqual([]); // archived products are not sold
    expect(findLocal(products, '6001234567899')?.v.id).toBe(11);
    expect(findLocal(products, 'rice')?.v.id).toBe(21);
    expect(findLocal(products, '111')).toBeNull();
  });
  it('upserts repeated feed rows instead of duplicating them', () => {
    let c = cat();
    c = applyPage(c, 'variants', [{ id: 11, product_id: 1, name: 'Default', sku: 'BRD', barcode: '6001234567899', unit_id: 1, selling_price: '1.20', cost_price: '0.6', tax_rate_id: null, is_default: true, is_active: true, version: 2 }]);
    expect(Object.keys(c.variants)).toHaveLength(3);
    expect(c.variants['11']!.selling_price).toBe('1.20');
    c = applyPage(c, 'stock', [{ location_id: 1, variant_id: 11, quantity_on_hand: '5', reserved_quantity: '0' }]);
    c = applyPage(c, 'stock', [{ location_id: 1, variant_id: 11, quantity_on_hand: '4', reserved_quantity: '0' }]);
    expect(c.stock).toEqual({ '1:11': { location_id: 1, variant_id: 11, quantity_on_hand: '4', reserved_quantity: '0' } });
  });
});

const op = (id: string, user = 'u1', status: OutboxOp['status'] = 'pending'): OutboxOp => ({
  client_op_id: id, op_type: 'sale.checkout', client_created_at: '2026-11-27T10:00:00Z', payload: {}, user_id: user, user_name: 'Chipo',
  local_number: id, total: '1.10', currency: 'USD', status, attempts: 0,
});
const res = (id: string, status: SyncPushResult['status'], extra: Partial<SyncPushResult> = {}): SyncPushResult => ({ client_op_id: id, op_type: 'sale.checkout', status, result: null, error: null, retryable: false, ...extra });

describe('the outbox', () => {
  it('sends only the signed-in person’s waiting operations, oldest first', () => {
    const ops = [op('a'), op('b', 'u2'), op('c'), op('d', 'u1', 'rejected')];
    expect(nextBatch(ops, 'u1', 100).map((o) => o.client_op_id)).toEqual(['a', 'c']);
    expect(nextBatch(ops, 'u1', 1).map((o) => o.client_op_id)).toEqual(['a']);
  });
  it('applies the server’s answers', () => {
    const now = new Date('2026-11-27T12:00:00Z');
    const out = applyResults([op('a'), op('b'), op('c'), op('d')], [
      res('a', 'applied', { result: { sale_id: 9, sale_number: 41 } }),
      res('b', 'duplicate'),
      res('c', 'rejected', { error: { code: 'INSUFFICIENT_STOCK', message: 'Not enough oil' } }),
      res('d', 'error', { retryable: true, error: { code: 'INTERNAL', message: 'try again' } }),
    ], now);
    expect(out.map((o) => [o.client_op_id, o.status])).toEqual([['a', 'done'], ['b', 'done'], ['c', 'rejected'], ['d', 'pending']]);
    expect(out[0]!.result).toEqual({ sale_id: 9, sale_number: 41 });
    expect(out[2]!.error?.code).toBe('INSUFFICIENT_STOCK');
    expect(out[3]!.attempts).toBe(1);
    // finished ones are dropped after a day
    expect(applyResults(out, [], new Date('2026-11-28T13:00:00Z')).map((o) => o.client_op_id)).toEqual(['c', 'd']);
  });
  it('numbers receipts per phone', () => {
    expect(localNumber('K7Q', 7)).toBe('K7Q-0007');
  });
});

describe('the product grid offline', () => {
  const prod = (id: number, name: string, active = true) => ({ id, name, is_active: active, variants: [{ id: id * 10, name: 'Default', sku: `S${id}`, barcode: null, is_active: true }] });
  it('lists everything by name until something is typed', () => {
    const products = [prod(1, 'Sugar'), prod(2, 'Bread'), prod(3, 'Old stock', false), prod(4, 'Cooking Oil')] as never;
    expect(browse(products, '').map((x) => x.p.name)).toEqual(['Bread', 'Cooking Oil', 'Sugar']);
    expect(browse(products, 'oil').map((x) => x.p.name)).toEqual(['Cooking Oil']);
    expect(browse(products, '', 2)).toHaveLength(2);
  });
});
