import { TIMING, P, d } from '@chimppos/core';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { fmtDateTime, useMoney } from '../lib/hooks';
import { useMoneyIn } from '../lib/currency';
import { errorMessage, isForbidden, requestIdOf } from '../lib/errors';
import { useApi, useAuth } from '../lib/session';
import { BranchPicker, useReportBranch } from '../lib/branch';
import { Badge, Card, DataTable, EmptyState, ErrorBox, PageHeader, Spinner, Stat } from '../ui';

function isoDay(offset: number): string {
  const x = new Date();
  x.setUTCDate(x.getUTCDate() + offset);
  return x.toISOString().slice(0, 10);
}

const METHOD_LABEL: Record<string, string> = { cash: 'Cash', card: 'Card', mobile_money: 'Mobile money', other: 'Other', customer_credit: 'On account' };

export function DashboardPage() {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const moneyIn = useMoneyIn();
  const rb = useReportBranch();
  const branch = rb.branch;
  const dash = useQuery({ queryKey: ['dashboard', branch], queryFn: () => api.reports.dashboard({ location_id: branch }), refetchInterval: TIMING.dashboard, placeholderData: keepPreviousData });
  const trend = useQuery({
    queryKey: ['sales-trend', branch],
    enabled: can(P.reportsView),
    placeholderData: keepPreviousData,
    queryFn: () => api.reports.salesSummary({ from: isoDay(-6), to: isoDay(0), interval: 'day', location_id: branch }),
  });
  // customers whose invoices are past their due date (whole business)
  const overdue = useQuery({ queryKey: ['overdue-invoices'], enabled: can(P.customersView), queryFn: () => api.customers.overdue(1), refetchInterval: TIMING.dashboard });

  if (dash.isPending) return <div className="row"><Spinner label="Loading dashboard" /> <span className="muted">Loading…</span></div>;
  if (dash.isError) return <ErrorBox message={errorMessage(dash.error)} requestId={requestIdOf(dash.error)} forbidden={isForbidden(dash.error)} onRetry={() => dash.refetch()} />;
  const r = dash.data;
  const others = (r.sales_by_currency ?? []).filter((c) => c.currency_code !== r.currency_code);

  return (
    <>
      <PageHeader title="Dashboard" subtitle={`Trading today · ${r.date}${branch !== undefined ? ` · ${rb.name(branch)}` : ''}`} actions={<BranchPicker rb={rb} />} />
      <div className="grid stats">
        <Stat label="Sales today" value={money(r.sales_total)}
          sub={others.length
            ? `${r.sales_transaction_count} transactions, in ${r.currency_code}; includes ${others.map((c) => moneyIn(c.amount, c.currency_code)).join(', ')}`
            : `${r.sales_transaction_count} transaction${r.sales_transaction_count === 1 ? '' : 's'}`} />
        <Stat label="Average sale" value={money(r.average_transaction_value)} />
        <Stat label="Out of stock" value={r.out_of_stock_product_count} tone={r.out_of_stock_product_count > 0 ? 'danger' : undefined} sub={`of ${r.active_products} active products`} />
        {r.low_stock_product_count !== null && (
          <Stat label="Low stock" value={r.low_stock_product_count} tone={r.low_stock_product_count > 0 ? 'warn' : undefined} sub={r.low_stock_threshold ? `at or below ${d(r.low_stock_threshold).toFixed()}` : undefined} />
        )}
        {overdue.data && overdue.data.count > 0 && (
          <Stat label="Overdue invoices" value={money(overdue.data.total)} tone="danger"
            sub={<Link to="/customers" data-testid="overdue-link">{overdue.data.count} unpaid past the due date</Link>} />
        )}
      </div>

      <div className="grid two" style={{ marginTop: 14 }}>
        {can(P.reportsView) && (
          <Card title="Last 7 days">
            {trend.isPending ? <Spinner /> : trend.isError ? <span className="muted">Could not load the trend.</span> : <TrendBars data={trend.data.breakdown} money={money} />}
          </Card>
        )}
        <Card title="Payments today">
          {r.sales_by_payment_method.length === 0 ? <EmptyState title="No payments yet today" /> : (
            <table className="table"><tbody>
              {r.sales_by_payment_method.map((p) => (
                <tr key={p.payment_method}><td>{METHOD_LABEL[p.payment_method] ?? p.payment_method}</td><td className="num">{money(p.amount)}</td></tr>
              ))}
            </tbody></table>
          )}
        </Card>
      </div>

      <div className="grid two" style={{ marginTop: 14 }}>
        <Card title="Recent sales">
          <DataTable
            caption="Recent sales"
            rows={r.recent_sales}
            rowKey={(s) => s.id}
            empty={<EmptyState title="No sales yet" />}
            columns={[
              { key: 'n', header: 'Sale', render: (s) => `#${s.sale_number}` },
              { key: 't', header: 'Time', render: (s) => fmtDateTime(s.completed_at) },
              { key: 's', header: 'Status', render: (s) => <Badge tone={s.status === 'completed' ? 'success' : 'warn'}>{s.status}</Badge> },
              { key: 'a', header: 'Total', align: 'right', render: (s) => moneyIn(s.total_amount, s.currency_code ?? r.currency_code) },
            ]}
          />
        </Card>
        <Card title="Tills">
          <DataTable
            caption="Cash registers"
            rows={r.cash_registers}
            rowKey={(c) => c.register_id}
            empty={<EmptyState title="No cash registers set up" />}
            columns={[
              { key: 'n', header: 'Register', render: (c) => <>{c.name} <span className="muted">({c.code})</span></> },
              { key: 's', header: 'Status', render: (c) => (c.session_status === 'open' ? <Badge tone="success">Open</Badge> : <Badge>Closed</Badge>) },
              { key: 'o', header: 'Opened', render: (c) => (c.opened_at ? fmtDateTime(c.opened_at) : '—') },
            ]}
          />
        </Card>
      </div>
    </>
  );
}

function TrendBars({ data, money }: { data: { period: string; gross_sales: string; transaction_count: number }[]; money: (v: string) => string }) {
  const max = data.reduce((m, x) => (d(x.gross_sales).gt(m) ? d(x.gross_sales) : m), d(0));
  if (data.length === 0) return <EmptyState title="No sales in this period" />;
  return (
    <div>
      <div className="bars" role="img" aria-label={`Daily sales for the last ${data.length} days`}>
        {data.map((x) => (
          <div key={x.period} className="bar" title={`${x.period}: ${money(x.gross_sales)} (${x.transaction_count})`}
               style={{ height: max.isZero() ? '2px' : `${Math.max(2, d(x.gross_sales).div(max).times(100).toNumber())}%` }} />
        ))}
      </div>
      <div className="row" style={{ gap: 8 }}>
        {data.map((x) => <div key={x.period} className="bar-label grow">{x.period.slice(5)}</div>)}
      </div>
    </div>
  );
}
