/** The owner's overview as plain functions: date ranges, the trend chart, and alerts in words. */
import { d, formatQty, type AlertsReport, type Numeric } from '@chimppos/core';

export type Period = 'today' | 'week' | 'month';

export const PERIODS: { id: Period; title: string }[] = [
  { id: 'today', title: 'Today' },
  { id: 'week', title: '7 days' },
  { id: 'month', title: '30 days' },
];

/** `YYYY-MM-DD` shifted by whole days (calendar maths in UTC so time zones cannot move the date). */
export function addDays(day: string, n: number): string {
  const [y, m, dd] = day.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, dd + n));
  return t.toISOString().slice(0, 10);
}

/** The shop-local date range for a period ending `today` (the shop's date, from the server). */
export function range(period: Period, today: string): { from: string; to: string } {
  const back = period === 'today' ? 0 : period === 'week' ? 6 : 29;
  return { from: addDays(today, -back), to: today };
}

/** The range just before, for "vs previous" (same length). */
export function previousRange(period: Period, today: string): { from: string; to: string } {
  const len = period === 'today' ? 1 : period === 'week' ? 7 : 30;
  return { from: addDays(today, -(2 * len - 1)), to: addDays(today, -len) };
}

/** Percentage change from `before` to `now`, rounded; null when there is nothing to compare with. */
export function change(now: Numeric, before: Numeric): number | null {
  const b = d(before);
  if (b.lte(0)) return null;
  return d(now).minus(b).div(b).times(100).toDecimalPlaces(0).toNumber();
}

export interface Bar {
  day: string;
  label: string;
  value: number;
  /** 0–1 of the tallest bar */
  height: number;
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** One bar per day from..to (days with no sales are zero), labelled by weekday or day of month. */
export function bars(breakdown: { period: string; gross_sales: Numeric }[], from: string, to: string): Bar[] {
  const byDay = new Map(breakdown.map((b) => [b.period.slice(0, 10), d(b.gross_sales).toNumber()]));
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  const max = Math.max(0, ...days.map((x) => byDay.get(x) ?? 0));
  return days.map((day) => {
    const value = byDay.get(day) ?? 0;
    const [y, m, dd] = day.split('-').map(Number) as [number, number, number];
    const label = days.length <= 7 ? WEEKDAY[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]! : String(dd);
    return { day, label, value, height: max > 0 ? value / max : 0 };
  });
}

export type Tone = 'danger' | 'warn' | 'info';

export interface Alert {
  key: string;
  tone: Tone;
  title: string;
  /** one line per item, shown when the alert is opened */
  lines: string[];
}

const name = (p: string, v: string) => `${p}${v && v !== 'Default' ? ` ${v}` : ''}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The report in words, most urgent first. `money` formats an amount in a currency; `when` formats a
 * timestamp. Sections with nothing to report are left out.
 */
export function alertList(a: AlertsReport, money: (v: Numeric, currency?: string) => string, when: (iso: string) => string): Alert[] {
  const out: Alert[] = [];
  const f = a.fiscal;
  if (f.rejected_last_30_days > 0 || f.days_close_failed > 0) {
    out.push({
      key: 'fiscal', tone: 'danger', title: 'Fiscal receipts need attention',
      lines: [
        ...(f.rejected_last_30_days ? [`${plural(f.rejected_last_30_days, 'receipt')} rejected by ZIMRA in the last 30 days`] : []),
        ...(f.days_close_failed ? [`${plural(f.days_close_failed, 'fiscal day')} could not be closed`] : []),
        'See Administration → Fiscalisation on the desktop app.',
      ],
    });
  } else if (f.pending_over_an_hour > 0) {
    out.push({ key: 'fiscal', tone: 'warn', title: `${plural(f.pending_over_an_hour, 'fiscal receipt')} not yet accepted`, lines: ['Waiting for more than an hour: check the internet connection.', 'They are sent again automatically.'] });
  }
  if (a.till_variances.length) {
    const short = a.till_variances.filter((v) => d(v.variance).lt(0));
    out.push({
      key: 'tills', tone: short.length ? 'danger' : 'warn',
      title: short.length ? `${plural(short.length, 'till')} short in the last 7 days` : 'Tills over in the last 7 days',
      lines: a.till_variances.map((v) => `${v.register_name}: ${d(v.variance).gt(0) ? 'over' : 'short'} ${money(d(v.variance).abs().toFixed(), v.currency_code)} · ${when(v.closed_at)}${v.closed_by_name ? ` · ${v.closed_by_name}` : ''}`),
    });
  }
  if (a.out_of_stock.count) {
    out.push({
      key: 'out', tone: 'danger', title: `${plural(a.out_of_stock.count, 'product')} out of stock`,
      lines: a.out_of_stock.items.map((i) => `${name(i.product_name, i.variant_name)} · last sold ${when(i.last_sold_at)}`),
    });
  }
  if (a.low_stock.count) {
    out.push({
      key: 'low', tone: 'warn', title: `${plural(a.low_stock.count, 'product')} low on stock`,
      lines: a.low_stock.items.map((i) => `${name(i.product_name, i.variant_name)}: ${formatQty(i.quantity_on_hand)} ${i.unit_code} (reorder at ${formatQty(i.reorder_level)})`),
    });
  }
  if (a.selling_below_cost?.length) {
    out.push({
      key: 'below-cost', tone: 'danger', title: `${plural(a.selling_below_cost.length, 'product')} selling below cost`,
      lines: a.selling_below_cost.map((i) => `${name(i.product_name, i.variant_name)}: costs ${money(i.cost_price)}, sells for ${money(i.price_ex_vat)}`),
    });
  }
  if (a.cost_rises?.length) {
    out.push({
      key: 'cost-rises', tone: 'warn', title: `Cost went up on ${plural(a.cost_rises.length, 'product')}`,
      lines: a.cost_rises.map((i) => `${name(i.product_name, i.variant_name)}: delivered at ${money(i.delivery_cost)} (was ${money(i.old_cost)}) · check the price`),
    });
  }
  if (a.count_losses.length) {
    out.push({
      key: 'counts', tone: 'warn', title: 'Stock missing in recent counts',
      lines: a.count_losses.map((c) => `Count #${c.count_number} at ${c.location_name}: ${money(d(c.variance_value).abs().toFixed())} at cost · ${when(c.posted_at)}`),
    });
  }
  if (a.tills_open_long.length) {
    out.push({
      key: 'open', tone: 'warn', title: `${plural(a.tills_open_long.length, 'till')} left open`,
      lines: a.tills_open_long.map((t) => `${t.register_name}: open since ${when(t.opened_at)}${t.opened_by_name ? ` (${t.opened_by_name})` : ''}`),
    });
  }
  if (a.voids_today.count) {
    out.push({
      key: 'voids', tone: 'info', title: `${plural(a.voids_today.count, 'sale')} voided today (${money(a.voids_today.amount)})`,
      lines: a.voids_today.items.map((v) => `#${v.sale_number} ${money(v.amount)}: ${v.reason}${v.voided_by_name ? ` · ${v.voided_by_name}` : ''}`),
    });
  }
  if (a.overdue_orders.length) {
    out.push({
      key: 'orders', tone: 'info', title: `${plural(a.overdue_orders.length, 'delivery', 'deliveries')} overdue`,
      lines: a.overdue_orders.map((o) => `PO #${o.order_number} from ${o.supplier_name}: due ${o.expected_delivery_date}`),
    });
  }
  if (a.slow_transfers.length) {
    out.push({
      key: 'transfers', tone: 'info', title: `${plural(a.slow_transfers.length, 'transfer')} still on the way`,
      lines: a.slow_transfers.map((t) => `#${t.transfer_number} ${t.from_location_name} → ${t.to_location_name}, sent ${when(t.sent_at)}`),
    });
  }
  if (a.sync_rejected) {
    out.push({ key: 'sync', tone: 'warn', title: a.sync_rejected === 1 ? '1 offline sale or entry needs a decision' : `${a.sync_rejected} offline sales or entries need a decision`, lines: ['See Administration → Sync issues on the desktop app.'] });
  }
  const rank: Record<Tone, number> = { danger: 0, warn: 1, info: 2 };
  return out.sort((x, y) => rank[x.tone] - rank[y.tone]);
}

/** What the tab badge counts: alerts that need doing something about. */
export const urgentCount = (alerts: Alert[]) => alerts.filter((a) => a.tone !== 'info').length;
