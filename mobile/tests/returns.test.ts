import { describe, expect, it } from 'vitest';
import type { Sale, SaleRefund, SaleReturn } from '@chimppos/core';
import { canVoid, leftToReturn, refundDue, returnProblem, returnedBy } from '../src/lib/returns';

const sale = {
  id: 1, sale_number: 7, status: 'completed', total_amount: '5.50',
  items: [
    { id: 10, product_name: 'Bread', quantity: '3.0000' },
    { id: 11, product_name: 'Rice', quantity: '2.5000' },
  ],
  payments: [{ id: 1, payment_method: 'card', amount: '5.50' }],
} as unknown as Sale;
const ret = { id: 3, sale_id: 1, reason: 'Stale', items: [{ id: 1, sale_item_id: 10, quantity: '1', refundable_amount: '1.10' }] } as unknown as SaleReturn;

describe('returns', () => {
  it('knows what is left to return', () => {
    const r = returnedBy([ret]);
    expect(r).toEqual({ 10: '1' });
    expect(leftToReturn(sale, r, 10).toFixed()).toBe('2');
    expect(leftToReturn(sale, r, 11).toFixed()).toBe('2.5');
  });
  it('checks quantities and the reason', () => {
    const r = returnedBy([ret]);
    expect(returnProblem(sale, r, {}, 'x')).toMatch(/at least one/);
    expect(returnProblem(sale, r, { 10: '3' }, 'x')).toMatch(/Only 2 of Bread/);
    expect(returnProblem(sale, r, { 11: 'abc' }, 'x')).toMatch(/valid quantity for Rice/);
    expect(returnProblem(sale, r, { 11: '0.5' }, ' ')).toMatch(/reason/);
    expect(returnProblem(sale, r, { 10: '2', 11: '0.5' }, 'Stale')).toBeNull();
  });
  it('works out the refund still due', () => {
    expect(refundDue(ret, [])).toBe('1.10');
    expect(refundDue(ret, [{ return_id: 3, amount: '0.60' } as SaleRefund])).toBe('0.50');
    expect(refundDue(ret, [{ return_id: 3, amount: '1.10' } as SaleRefund, { return_id: 9, amount: '5' } as SaleRefund])).toBe('0.00');
  });
  it('on a customer account, the return comes off what is owed before any money goes back', () => {
    const owes = { on_account: true, total_amount: '10', returned_amount: '1.10', paid_amount: '0', credited_amount: '0', outstanding_amount: '8.90', money_due: '0' } as const;
    expect(refundDue(ret, [], owes)).toBe('0.00');
    expect(refundDue(ret, [], { ...owes, outstanding_amount: '0', money_due: '0.40' })).toBe('0.40');
    expect(refundDue(ret, [], { on_account: false })).toBe('1.10');
  });
  it('voids only whole sales with nothing returned (also when part was on account)', () => {
    expect(canVoid(sale, false, false).ok).toBe(true);
    expect(canVoid(sale, true, false).why).toMatch(/already returned/);
    expect(canVoid(sale, false, true).ok).toBe(false);
    expect(canVoid({ ...sale, payments: [] } as unknown as Sale, false, false).ok).toBe(true);
  });
});
