import { describe, expect, it } from 'vitest';
import type { AlertsReport } from '@chimppos/core';
import { addDays, alertList, bars, change, previousRange, range, urgentCount } from '../src/lib/owner';

const empty: AlertsReport = {
  generated_at: '', currency_code: 'USD', low_stock: { count: 0, items: [] }, out_of_stock: { count: 0, items: [] }, till_variances: [],
  tills_open_long: [], overdue_orders: [], slow_transfers: [], count_losses: [], voids_today: { count: 0, amount: '0', items: [] },
  fiscal: { pending_over_an_hour: 0, rejected_last_30_days: 0, days_close_failed: 0 }, sync_rejected: 0,
};
const money = (v: unknown, c = 'USD') => `${c} ${Number(v).toFixed(2)}`;
const when = (iso: string) => iso.slice(0, 10);

describe('dates', () => {
  it('moves across months and years', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('builds the period and the one before', () => {
    expect(range('today', '2026-11-27')).toEqual({ from: '2026-11-27', to: '2026-11-27' });
    expect(range('week', '2026-11-27')).toEqual({ from: '2026-11-21', to: '2026-11-27' });
    expect(range('month', '2026-11-27')).toEqual({ from: '2026-10-29', to: '2026-11-27' });
    expect(previousRange('today', '2026-11-27')).toEqual({ from: '2026-11-26', to: '2026-11-26' });
    expect(previousRange('week', '2026-11-27')).toEqual({ from: '2026-11-14', to: '2026-11-20' });
  });
  it('compares with the previous period', () => {
    expect(change('120', '100')).toBe(20);
    expect(change('50', '100')).toBe(-50);
    expect(change('50', '0')).toBeNull();
  });
});

describe('trend bars', () => {
  it('fills days without sales and scales to the best day', () => {
    const b = bars([{ period: '2026-11-21', gross_sales: '50' }, { period: '2026-11-23', gross_sales: '200' }], '2026-11-21', '2026-11-27');
    expect(b.map((x) => x.value)).toEqual([50, 0, 200, 0, 0, 0, 0]);
    expect(b[0]).toMatchObject({ label: 'Sat', height: 0.25 });
    expect(b[2]!.height).toBe(1);
    expect(bars([], '2026-10-29', '2026-11-27')).toHaveLength(30);
    expect(bars([], '2026-10-29', '2026-11-27')[0]!.label).toBe('29');
  });
});

describe('alerts in words', () => {
  it('says nothing when all is well', () => {
    expect(alertList(empty, money, when)).toEqual([]);
  });
  it('puts the urgent ones first and counts them', () => {
    const a: AlertsReport = {
      ...empty,
      low_stock: { count: 1, items: [{ variant_id: 1, product_name: 'Cooking Oil', variant_name: '2L', sku: null, unit_code: 'ea', quantity_on_hand: '5', reorder_level: '6' }] },
      till_variances: [{ session_id: 1, register_name: 'Till 1', closed_at: '2026-11-26T16:00:00Z', closed_by_name: 'Chipo', currency_code: 'USD', variance: '-2.0000' }],
      voids_today: { count: 1, amount: '4.70', items: [{ id: 1, sale_number: 12, amount: '4.70', reason: 'Rung up twice', created_at: '', voided_by_name: 'Farai' }] },
      overdue_orders: [{ id: 1, order_number: 3, supplier_name: 'Acme', expected_delivery_date: '2026-11-20' }],
    };
    const list = alertList(a, money, when);
    expect(list.map((x) => x.key)).toEqual(['tills', 'low', 'voids', 'orders']);
    expect(list[0]).toMatchObject({ tone: 'danger', title: '1 till short in the last 7 days' });
    expect(list[0]!.lines[0]).toBe('Till 1: short USD 2.00 · 2026-11-26 · Chipo');
    expect(list[1]!.lines[0]).toBe('Cooking Oil 2L: 5 ea (reorder at 6)');
    expect(list[3]!.title).toBe('1 delivery overdue');
    expect(urgentCount(list)).toBe(2);
  });
  it('treats rejected fiscal receipts as urgent and pending ones as a warning', () => {
    expect(alertList({ ...empty, fiscal: { pending_over_an_hour: 0, rejected_last_30_days: 2, days_close_failed: 0 } }, money, when)[0]).toMatchObject({ tone: 'danger', key: 'fiscal' });
    expect(alertList({ ...empty, fiscal: { pending_over_an_hour: 3, rejected_last_30_days: 0, days_close_failed: 0 } }, money, when)[0]).toMatchObject({ tone: 'warn', title: '3 fiscal receipts not yet accepted' });
  });
});
