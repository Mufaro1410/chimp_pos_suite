import { describe, expect, it } from 'vitest';
import type { Product, TaxRate, Variant } from '@chimppos/core';
import { addLine, matchCode, reprice, saleItems, sellable, step, totals, setQty, gridColumns } from '../src/lib/cart';
import { cashSuggestions, change, payProblem, payment } from '../src/lib/pay';

const variant = (o: Partial<Variant>): Variant => ({
  id: 1, name: 'Default', sku: null, barcode: null, unit_id: 1, unit_code: 'ea', unit_name: 'Each', unit_symbol: '',
  selling_price: '1.00', cost_price: null, tax_rate_id: null, is_default: true, is_active: true, version: 1, ...o,
});
const product = (id: number, name: string, variants: Variant[], active = true): Product => ({
  id, name, description: null, category_id: null, track_inventory: true, is_active: active, version: 1, variants,
});

const bread = product(1, 'Bread', [variant({ id: 11, barcode: '6001234567890', sku: 'BRD', selling_price: '1.10' })]);
const sugar = product(2, 'Sugar', [variant({ id: 21, sku: 'SUG-2', selling_price: '2.35' }), variant({ id: 22, sku: 'SUG-1', selling_price: '1.25', is_active: false })]);
const old = product(3, 'Old', [variant({ id: 31, barcode: '111' })], false);
const rates: TaxRate[] = [
  { id: 1, code: 'A', name: 'Standard', percent: '15.5', is_default: true } as TaxRate,
  { id: 2, code: 'B', name: 'Zero', percent: '0', is_default: false } as TaxRate,
];

describe('finding what was scanned', () => {
  const picks = sellable([bread, sugar, old]);
  it('drops archived products and variants', () => {
    expect(picks.map((x) => x.v.id)).toEqual([11, 21]);
  });
  it('matches a barcode or SKU exactly', () => {
    expect(matchCode(picks, '6001234567890')?.v.id).toBe(11);
    expect(matchCode(picks, 'sug-2')?.v.id).toBe(21);
  });
  it('takes the only result, otherwise asks', () => {
    expect(matchCode(sellable([sugar]), 'sug')?.v.id).toBe(21);
    expect(matchCode(picks, 'xyz')).toBeNull();
    expect(matchCode(picks, '  ')).toBeNull();
  });
});

describe('cart', () => {
  it('merges repeat scans and steps quantities', () => {
    let ls = addLine([], { p: bread, v: bread.variants[0]! }, '1', false);
    ls = addLine(ls, { p: bread, v: bread.variants[0]! }, '1', false);
    expect(ls).toHaveLength(1);
    expect(ls[0]!.qty).toBe('2');
    ls = step(ls, ls[0]!.key, -1);
    expect(ls[0]!.qty).toBe('1');
    expect(step(ls, ls[0]!.key, -1)).toHaveLength(0);
  });
  it('converts prices to the cent and re-prices on a new rate', () => {
    let ls = addLine([], { p: sugar, v: sugar.variants[0]! }, '26.75', false);
    expect(ls[0]!.unitPrice).toBe('62.86'); // 2.35 × 26.75 = 62.8625
    ls = reprice(ls, '27');
    expect(ls[0]!.unitPrice).toBe('63.45');
    expect(reprice(ls, '1')[0]!.unitPrice).toBe('2.35');
  });
  it('totals whole-cent lines with VAT as the server does', () => {
    let ls = addLine([], { p: bread, v: bread.variants[0]! }, '1', true);
    ls = setQty(ls, ls[0]!.key, '0.75'); // 0.825 → 0.83
    const inc = totals(ls, { vatRegistered: true, inclusive: true, rates });
    expect(inc.total.toFixed(2)).toBe('0.83');
    expect(inc.tax.toFixed(4)).toBe('0.1114');
    const exc = totals(ls, { vatRegistered: true, inclusive: false, rates });
    expect(exc.total.toFixed(2)).toBe('0.96'); // 0.83 + 0.13
    expect(saleItems(ls)[0]).toMatchObject({ variant_id: 11, quantity: '0.75', unit_price: '1.1' });
  });
  it('flags whole-unit products given a fraction', () => {
    let ls = addLine([], { p: bread, v: bread.variants[0]! }, '1', false);
    ls = setQty(ls, ls[0]!.key, '1.5');
    expect(totals(ls, { vatRegistered: false, inclusive: true, rates }).valid).toBe(false);
  });
});

describe('payment', () => {
  it('suggests round cash amounts', () => {
    expect(cashSuggestions('7.30')).toEqual(['7.30', '8.00', '10.00', '20.00', '50.00']);
    expect(cashSuggestions('20')).toEqual(['20.00', '50.00', '100.00', '500.00', '1000.00']);
  });
  it('works out change and refuses short cash or a closed shift', () => {
    expect(change({ method: 'cash', total: '7.30', tendered: '10' }).toFixed(2)).toBe('2.70');
    expect(change({ method: 'card', total: '7.30', tendered: '10' }).toFixed()).toBe('0');
    expect(payProblem({ method: 'cash', total: '7.30', tendered: '5', reference: '', cashOpen: true })).toMatch(/at least/);
    expect(payProblem({ method: 'cash', total: '7.30', tendered: '', reference: '', cashOpen: false })).toMatch(/shift/);
    expect(payProblem({ method: 'card', total: '7.30', tendered: '', reference: '', cashOpen: false })).toBeNull();
  });
  it('builds the payment the server expects', () => {
    expect(payment({ method: 'cash', total: '7.30', tendered: '10', reference: 'x', cashOpen: true })).toEqual({ payment_method: 'cash', amount: '7.3', tendered_amount: '10', reference: null });
    expect(payment({ method: 'mobile_money', total: '7.30', tendered: '', reference: ' EC123 ', cashOpen: false })).toEqual({ payment_method: 'mobile_money', amount: '7.3', tendered_amount: '7.3', reference: 'EC123' });
  });
});

import { changed, edit, lineTotal, linesFromSale, reprice as repriceAll, validLine } from '../src/lib/cart';
import type { Sale } from '@chimppos/core';

describe('price changes and discounts', () => {
  const base = () => addLine([], { p: sugar, v: sugar.variants[0]! }, '1', false);
  it('lowers a price, never raises it', () => {
    let ls = edit(base(), base()[0]!.key, {});
    const key = ls[0]!.key;
    ls = edit(ls, key, { unitPrice: '2.00', qty: '3' });
    expect(validLine(ls[0]!)).toBe(true);
    expect(changed(ls[0]!)).toBe(true);
    expect(lineTotal(ls[0]!).toFixed(2)).toBe('6.00');
    expect(validLine(edit(ls, key, { unitPrice: '2.40' })[0]!)).toBe(false);
  });
  it('takes money off a line, up to its value, and the sale sends it', () => {
    let ls = base();
    const key = ls[0]!.key;
    ls = edit(ls, key, { qty: '2', discount: '0.70' });
    expect(lineTotal(ls[0]!).toFixed(2)).toBe('4.00'); // 4.70 − 0.70
    expect(saleItems(ls)[0]).toMatchObject({ discount_amount: '0.7' });
    expect(validLine(edit(ls, key, { discount: '5.00' })[0]!)).toBe(false);
    expect(validLine(edit(ls, key, { discount: '0.705' })[0]!)).toBe(false);
  });
  it('a currency switch clears price changes, and a changed line is not merged with a new scan', () => {
    let ls = edit(base(), base()[0]!.key, {});
    ls = edit(ls, ls[0]!.key, { discount: '0.10' });
    ls = addLine(ls, { p: sugar, v: sugar.variants[0]! }, '1', false);
    expect(ls).toHaveLength(2);
    expect(repriceAll(ls, '1').every((l) => !l.discount)).toBe(true);
  });
  it('resumes a parked sale at the prices it was parked at', () => {
    const sale = {
      id: 5, sale_number: 12, version: 3, currency_code: 'USD', exchange_rate: '1',
      items: [{ id: 1, variant_id: 21, product_name: 'Sugar', variant_name: 'Default', sku: 'SUG-2', unit_code: 'ea', quantity: '2.0000', unit_price: '2.2000', discount_amount: '0.5000', tax_code: 'A' }],
    } as unknown as Sale;
    const ls = linesFromSale(sale, () => false, () => 1);
    expect(ls[0]).toMatchObject({ qty: '2', unitPrice: '2.2', listPrice: '2.2', discount: '0.5', taxCode: 'A', allowsDecimal: false });
    expect(lineTotal(ls[0]!).toFixed(2)).toBe('3.90');
  });
});

describe('on account', () => {
  it('sends no payment: the whole total goes on the account', () => {
    expect(payment({ method: 'account', total: '7.30', tendered: '', reference: '', cashOpen: false })).toBeNull();
    expect(payProblem({ method: 'account', total: '7.30', tendered: '', reference: '', cashOpen: false })).toBeNull();
  });
});

describe('the wide till', () => {
  it('fits as many tiles as there is room for beside the cart, from 2 to 6', () => {
    expect(gridColumns(700)).toBe(2);
    expect(gridColumns(844)).toBe(2);
    expect(gridColumns(1024)).toBe(3);
    expect(gridColumns(1366)).toBe(6);
    expect(gridColumns(2560)).toBe(6);
  });
});
