import { P, d, formatQty, type ReportQuery } from '@chimppos/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { errorMessage } from '../lib/errors';
import { downloadFile } from '../lib/sheet';
import { useToast } from '../ui/toast';
import { fmtDate, fmtDateTime, useMoney } from '../lib/hooks';
import { CASH_MOVEMENT_LABEL, PO_STATUS, daysAgo, lastMonth, monthStart, payLabel, today } from '../lib/labels';
import { useTaxMode } from '../lib/tax';
import { useMoneyIn } from '../lib/currency';
import { useApi, useAuth } from '../lib/session';
import { BranchPicker, useReportBranch } from '../lib/branch';
import { Alert, Badge, Button, Card, DataTable, EmptyState, ErrorBox, PageHeader, Pager, SelectField, Spinner, Stat, Tabs, TextField, type Column } from '../ui';

type Row = Record<string, unknown>;
type Tab = 'sales' | 'products' | 'inventory' | 'purchasing' | 'cash' | 'vat';
const s = (v: unknown) => (v == null ? '' : String(v));

/** The branch every report on the page is for (undefined = all the user's branches). */
const BranchCtx = createContext<number | undefined>(undefined);

export function ReportsPage() {
  const [tab, setTab] = useState<Tab>('sales');
  const rb = useReportBranch();
  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(today());
  const preset = (f: string, t: string) => { setFrom(f); setTo(t); };
  const valid = !!from && !!to && from <= to;
  return (
    <>
      <PageHeader title="Reports" subtitle="How the shop is doing: sales, profit, stock, purchasing and cash." />
      <Tabs tabs={[{ id: 'sales', label: 'Sales' }, { id: 'products', label: 'Products & profit' }, { id: 'inventory', label: 'Stock' }, { id: 'purchasing', label: 'Purchasing' }, { id: 'cash', label: 'Cash' }, { id: 'vat', label: 'VAT' }]} value={tab} onChange={setTab} />
      {tab === 'inventory' && rb.branches.length > 1 && <div className="filters"><BranchPicker rb={rb} /></div>}
      {tab !== 'inventory' && (
        <div className="filters">
          <BranchPicker rb={rb} />
          <TextField label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <div className="row wrap" role="group" aria-label="Quick ranges">
            <Button small onClick={() => preset(today(), today())}>Today</Button>
            <Button small onClick={() => preset(daysAgo(6), today())}>Last 7 days</Button>
            <Button small onClick={() => preset(monthStart(), today())}>This month</Button>
            <Button small onClick={() => preset(daysAgo(29), today())}>Last 30 days</Button>
            <Button small onClick={() => preset(...lastMonth())}>Last month</Button>
          </div>
        </div>
      )}
      {!valid && tab !== 'inventory' ? <Alert>“From” must be on or before “To”.</Alert> : (
        <BranchCtx.Provider value={rb.branch}>
          {tab === 'sales' && <SalesTab from={from} to={to} />}
          {tab === 'products' && <ProductsTab from={from} to={to} />}
          {tab === 'inventory' && <InventoryTab />}
          {tab === 'purchasing' && <PurchasingTab from={from} to={to} />}
          {tab === 'cash' && <CashTab from={from} to={to} />}
          {tab === 'vat' && <VatTab from={from} to={to} />}
        </BranchCtx.Provider>
      )}
    </>
  );
}

function useReport(name: string, query: ReportQuery, enabled = true) {
  const api = useApi();
  const branch = useContext(BranchCtx);
  const q = branch === undefined ? query : { ...query, location_id: branch };
  return useQuery({ queryKey: ['report', name, q], enabled, queryFn: () => api.reports.get(name, q), placeholderData: keepPreviousData });
}

function Loading({ q, children }: { q: { isError: boolean; error: unknown; isPending: boolean; refetch: () => unknown }; children: ReactNode }) {
  if (q.isError) return <ErrorBox message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  if (q.isPending) return <div className="card-pad"><Spinner /></div>;
  return <>{children}</>;
}

/** CSV of what is on screen (permission: reports.export). */
function ExportButton({ name, columns, rows }: { name: string; columns: Column<Row>[]; rows: Row[] }) {
  const { can } = useAuth();
  const toast = useToast();
  if (!can(P.reportsExport) || !rows.length) return null;
  const csv = () => {
    const text = (v: ReactNode): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [columns.map((c) => esc(c.header)).join(','), ...rows.map((r) => columns.map((c) => esc(text(c.render(r)))).join(','))];
    downloadFile(`\uFEFF${lines.join('\r\n')}`, `${name}-${today()}.csv`, 'text/csv;charset=utf-8')
      .then((where) => where && toast.success(`Saved to ${where}`))
      .catch((e) => toast.error(errorMessage(e)));
  };
  return <Button small onClick={csv}>Export CSV</Button>;
}

function TableCard({ title, name, rows, columns, empty, page, onPage, hasMore }: { title: string; name: string; rows: Row[]; columns: Column<Row>[]; empty?: string; page?: number; onPage?: (p: number) => void; hasMore?: boolean }) {
  return (
    <Card title={title} actions={<ExportButton name={name} columns={columns} rows={rows} />}>
      <DataTable caption={title} rows={rows} rowKey={(r) => JSON.stringify(r).slice(0, 200)} columns={columns} empty={<EmptyState title={empty ?? 'Nothing in this period'} />} />
      {onPage && <Pager page={page ?? 0} hasMore={!!hasMore} onPage={onPage} />}
    </Card>
  );
}

/* --------------------------------------------------------------------- sales */

function SalesTab({ from, to }: { from: string; to: string }) {
  const money = useMoney();
  const moneyIn = useMoneyIn();
  const [interval, setInterval] = useState<'day' | 'week' | 'month'>('day');
  const summary = useReport('sales/summary', { from, to, interval });
  const methods = useReport('sales/by-payment-method', { from, to });
  const cats = useReport('sales/by-category', { from, to, limit: 50 });
  const returns = useReport('sales/returns', { from, to });
  const r = summary.data as Row | undefined;
  const breakdown = (r?.breakdown as Row[] | undefined) ?? [];
  const max = breakdown.reduce((m, b) => (d(s(b.gross_sales)).gt(m) ? d(s(b.gross_sales)) : m), d(0));
  const rv = returns.data as Row | undefined;
  return (
    <div className="stack">
      <Loading q={summary}>
        <div className="grid stats">
          <Stat label="Gross sales" value={<span data-testid="gross-sales">{money(s(r?.gross_sales))}</span>} sub={`${s(r?.transaction_count)} sales`} />
          <Stat label="Net sales" value={money(s(r?.net_sales))} sub="after returns" />
          <Stat label="Average sale" value={money(s(r?.average_transaction_value))} />
          <Stat label="Refunds paid" value={money(s(r?.refunds_paid))} sub={rv ? `${s((rv.returns as Row)?.count)} returns · ${s((rv.voids as Row)?.count)} voids` : undefined} />
        </div>
        <Card title="Sales over time" actions={
          <SelectField label="Group by" value={interval} onChange={(e) => setInterval(e.target.value as typeof interval)}>
            <option value="day">Day</option><option value="week">Week</option><option value="month">Month</option>
          </SelectField>
        }>
          {breakdown.length === 0 ? <EmptyState title="No sales in this period" /> : (
            <div>
              <div className="bars" aria-label="Sales chart">
                {breakdown.map((b) => (
                  <div key={s(b.period)} className="bar" title={`${fmtDate(s(b.period))}: ${money(s(b.gross_sales))}`}
                    style={{ height: `${max.isZero() ? 0 : d(s(b.gross_sales)).div(max).times(100).toNumber()}%` }} />
                ))}
              </div>
              <div className="bar-labels">{breakdown.map((b) => <div key={s(b.period)} className="bar-label">{fmtDate(s(b.period)).replace(/, \d{4}$/, '')}</div>)}</div>
            </div>
          )}
        </Card>
      </Loading>
      <div className="grid two">
        <Loading q={methods}>
          <TableCard title="By payment method" name="sales-by-payment-method" rows={(methods.data?.items ?? []) as Row[]} columns={[
            { key: 'm', header: 'Method', render: (x) => payLabel(s(x.payment_method)) },
            { key: 'c', header: 'Currency', render: (x) => s(x.currency_code) },
            { key: 'n', header: 'Payments', align: 'right', render: (x) => s(x.payments) },
            { key: 'o', header: 'Taken', align: 'right', render: (x) => moneyIn(s(x.amount_in_currency ?? x.amount), s(x.currency_code) || null) },
            { key: 'a', header: 'Amount (converted)', align: 'right', render: (x) => money(s(x.amount)) },
          ]} />
        </Loading>
        <Loading q={cats}>
          <TableCard title="By category" name="sales-by-category" rows={(cats.data?.items ?? []) as Row[]} columns={[
            { key: 'c', header: 'Category', render: (x) => s(x.category_name) || 'Uncategorised' },
            { key: 'n', header: 'Sales', align: 'right', render: (x) => s(x.transaction_count) },
            { key: 'a', header: 'Gross', align: 'right', render: (x) => money(s(x.gross_sales)) },
          ]} />
        </Loading>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- products/profit */

function ProductsTab({ from, to }: { from: string; to: string }) {
  const money = useMoney();
  const [page, setPage] = useState(0);
  const gp = useReport('sales/gross-profit', { from, to, limit: 25, offset: page * 25 });
  const top = useReport('sales/by-product', { from, to, limit: 25, offset: page * 25 });
  const g = gp.data as Row | undefined;
  return (
    <div className="stack">
      <Loading q={gp}>
        <div className="grid stats">
          <Stat label="Revenue" value={money(s(g?.revenue))} sub="excl. tax, after discounts" />
          <Stat label="Cost of goods" value={money(s(g?.cost_of_goods_sold))} />
          <Stat label="Gross profit" value={<span data-testid="gross-profit">{money(s(g?.gross_profit))}</span>} sub={g?.margin_percent ? `${s(g.margin_percent)}% margin` : undefined} />
        </div>
        {Number(g?.lines_without_cost ?? 0) > 0 && <Alert tone="info">{s(g?.lines_without_cost)} sale lines have no cost price, so their profit is overstated. Add cost prices to those products.</Alert>}
        <TableCard title="Profit by product" name="gross-profit-by-product" rows={(g?.by_product as Row[] | undefined) ?? []} columns={[
          { key: 'p', header: 'Product', render: (x) => `${s(x.product_name)} ${s(x.variant_name)}` },
          { key: 'q', header: 'Sold', align: 'right', render: (x) => formatQty(s(x.quantity_sold)) },
          { key: 'r', header: 'Revenue', align: 'right', render: (x) => money(s(x.revenue)) },
          { key: 'c', header: 'Cost', align: 'right', render: (x) => money(s(x.cost_of_goods_sold)) },
          { key: 'g', header: 'Profit', align: 'right', render: (x) => money(s(x.gross_profit)) },
        ]} page={page} onPage={setPage} hasMore={((g?.by_product as Row[] | undefined)?.length ?? 0) === 25} />
      </Loading>
      <Loading q={top}>
        <TableCard title="Best sellers" name="sales-by-product" rows={(top.data?.items ?? []) as Row[]} columns={[
          { key: 'p', header: 'Product', render: (x) => `${s(x.product_name)} ${s(x.variant_name)}` },
          { key: 'k', header: 'SKU', render: (x) => s(x.sku) },
          { key: 'q', header: 'Sold', align: 'right', render: (x) => formatQty(s(x.quantity_sold)) },
          { key: 'r', header: 'Returned', align: 'right', render: (x) => formatQty(s(x.quantity_returned)) },
          { key: 'n', header: 'Net sales', align: 'right', render: (x) => money(s(x.net_sales)) },
        ]} />
      </Loading>
    </div>
  );
}

/* --------------------------------------------------------------- inventory */

function InventoryTab() {
  const money = useMoney();
  const [threshold, setThreshold] = useState('5');
  const [page, setPage] = useState(0);
  const val = useReport('inventory/valuation', {});
  const activity = useReport('inventory/activity', { from: daysAgo(29), to: today() });
  const validT = /^\d+(\.\d+)?$/.test(threshold);
  const dash = useReport('dashboard', { threshold: validT ? threshold : undefined }, validT);
  const stock = useReport('inventory/stock', { limit: 25, offset: page * 25 });
  const v = val.data as Row | undefined;
  const a = activity.data as Row | undefined;
  const db = dash.data as Row | undefined;
  return (
    <div className="stack">
      <div className="filters"><TextField label="Low-stock level" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} hint="Products at or below this count as low" /></div>
      <Loading q={val}>
        <div className="grid stats">
          <Stat label="Stock value (at cost)" value={<span data-testid="stock-value">{money(s(v?.valued_stock))}</span>} sub={Number(v?.uncosted_variant_count ?? 0) > 0 ? `${s(v?.uncosted_variant_count)} products have no cost price` : 'current cost × quantity on hand'} />
          <Stat label="Low stock" value={s(db?.low_stock_product_count ?? '—')} tone={Number(db?.low_stock_product_count ?? 0) > 0 ? 'warn' : undefined} />
          <Stat label="Out of stock" value={s(db?.out_of_stock_product_count ?? '—')} tone={Number(db?.out_of_stock_product_count ?? 0) > 0 ? 'danger' : undefined} />
          <Stat label="Last 30 days" value={`${formatQty(s(a?.sold_quantity || 0))} sold`} sub={`${formatQty(s(a?.received_quantity || 0))} received`} />
        </div>
      </Loading>
      <Loading q={stock}>
        <TableCard title="Stock on hand" name="stock-on-hand" rows={(stock.data?.items ?? []) as Row[]} columns={[
          { key: 'p', header: 'Product', render: (x) => `${s(x.product_name)} ${s(x.variant_name)}` },
          { key: 'k', header: 'SKU', render: (x) => s(x.sku) },
          { key: 'h', header: 'On hand', align: 'right', render: (x) => formatQty(s(x.quantity_on_hand)) },
          { key: 'c', header: 'Cost', align: 'right', render: (x) => (x.cost_price == null ? '—' : money(s(x.cost_price))) },
          { key: 'v', header: 'Value', align: 'right', render: (x) => (x.cost_price == null ? '—' : money(d(s(x.cost_price)).times(d(s(x.quantity_on_hand))).toFixed())) },
          { key: 'f', header: '', render: (x) => (d(s(x.available_quantity)).lte(0) ? <Badge tone="danger">Out</Badge> : validT && d(s(x.available_quantity)).lte(d(threshold)) ? <Badge tone="warn">Low</Badge> : null) },
        ]} page={page} onPage={setPage} hasMore={(stock.data?.items?.length ?? 0) === 25} />
      </Loading>
    </div>
  );
}

/* -------------------------------------------------------------- purchasing */

function PurchasingTab({ from, to }: { from: string; to: string }) {
  const money = useMoney();
  const sum = useReport('purchasing/summary', { from, to });
  const bySup = useReport('purchasing/by-supplier', { from, to, limit: 50 });
  const outstanding = useReport('purchasing/outstanding-orders', { limit: 50 });
  const x = sum.data as Row | undefined;
  return (
    <div className="stack">
      {x?.orders_and_invoices_are_whole_business === true && (
        <Alert tone="info">Purchase orders and supplier invoices are not tied to a branch, so they are for the whole business. Deliveries received are for this branch.</Alert>
      )}
      <Loading q={sum}>
        <div className="grid stats">
          <Stat label="Orders placed" value={s((x?.purchase_orders as Row)?.count)} sub={money(s((x?.purchase_orders as Row)?.value))} />
          <Stat label="Deliveries received" value={s((x?.goods_receipts as Row)?.count)} sub={`${formatQty(s((x?.goods_receipts as Row)?.quantity || 0))} units`} />
          <Stat label="Supplier invoices" value={s((x?.posted_supplier_invoices as Row)?.count)} sub={(((x?.posted_supplier_invoices as Row)?.by_currency as Row[]) ?? []).map((c) => money(s(c.amount))).join(', ')} />
        </div>
      </Loading>
      <Loading q={bySup}>
        <TableCard title="By supplier" name="purchasing-by-supplier" rows={(bySup.data?.items ?? []) as Row[]} columns={[
          { key: 's', header: 'Supplier', render: (r) => s(r.supplier_name) },
          { key: 'o', header: 'Orders', align: 'right', render: (r) => s(r.purchase_order_count) },
          { key: 'v', header: 'Ordered value', align: 'right', render: (r) => money(s(r.purchase_order_value)) },
          { key: 'q', header: 'Units received', align: 'right', render: (r) => formatQty(s(r.received_quantity || 0)) },
        ]} />
      </Loading>
      <Loading q={outstanding}>
        <TableCard title="Orders still to arrive" name="outstanding-orders" empty="Nothing outstanding" rows={(outstanding.data?.items ?? []) as Row[]} columns={[
          { key: 'n', header: 'Order', render: (r) => `PO #${s(r.order_number)}` },
          { key: 's', header: 'Supplier', render: (r) => s(r.supplier_name) },
          { key: 'd', header: 'Ordered', render: (r) => fmtDate(s(r.order_date) || null) },
          { key: 't', header: 'Status', render: (r) => PO_STATUS[s(r.status)]?.label ?? s(r.status) },
          { key: 'q', header: 'Units to come', align: 'right', render: (r) => formatQty(s(r.open_quantity || 0)) },
          { key: 'v', header: 'Value to come', align: 'right', render: (r) => money(s(r.estimated_open_value || 0)) },
        ]} />
      </Loading>
    </div>
  );
}

/* --------------------------------------------------------------------- cash */

function CashTab({ from, to }: { from: string; to: string }) {
  const money = useMoney();
  const sessions = useReport('cash/sessions', { from, to, limit: 50 });
  const moves = useReport('cash/movements', { from, to, limit: 50 });
  const byMethod = useReport('cash/by-method', { from, to });
  return (
    <div className="stack">
      <Loading q={byMethod}>
        <TableCard title="Money in and out by method (customer payments, lay-bys, supplier payments, expenses)" name="money-by-method"
          rows={(byMethod.data?.items ?? []) as Row[]} columns={[
            { key: 'm', header: 'Method', render: (r) => (s(r.payment_method) === 'cash' ? 'Cash (till)' : payLabel(s(r.payment_method))) },
            { key: 'c', header: 'Currency', render: (r) => s(r.currency_code) },
            { key: 'r', header: 'From customers', align: 'right', render: (r) => money(s(r.received_from_customers)) },
            { key: 'l', header: 'Lay-bys', align: 'right', render: (r) => money(s(r.layby ?? '0')) },
            { key: 's', header: 'To suppliers', align: 'right', render: (r) => money(s(r.paid_to_suppliers)) },
            { key: 'e', header: 'Expenses', align: 'right', render: (r) => money(s(r.expenses)) },
            { key: 'n', header: 'Net', align: 'right', render: (r) => <strong>{money(s(r.net))}</strong> },
          ]} />
      </Loading>
      <Loading q={sessions}>
        <TableCard title="Shifts" name="cash-shifts" rows={(sessions.data?.items ?? []) as Row[]} columns={[
          { key: 'r', header: 'Register', render: (r) => s(r.register_name) },
          { key: 'o', header: 'Opened', render: (r) => fmtDateTime(s(r.opened_at)) },
          { key: 'c', header: 'Closed', render: (r) => (r.closed_at ? fmtDateTime(s(r.closed_at)) : 'Open') },
          { key: 's', header: 'Cash sales', align: 'right', render: (r) => money(s(r.cash_sales)) },
          { key: 'e', header: 'Expected', align: 'right', render: (r) => money(s(r.stored_expected_cash || r.calculated_expected_cash)) },
          { key: 'n', header: 'Counted', align: 'right', render: (r) => (r.closing_cash_count ? money(s(r.closing_cash_count)) : '—') },
          { key: 'v', header: 'Difference', align: 'right', render: (r) => (r.cash_variance == null ? '—' : money(s(r.cash_variance))) },
        ]} />
      </Loading>
      <Loading q={moves}>
        <TableCard title="Cash in and out" name="cash-movements" rows={(moves.data?.items ?? []) as Row[]} columns={[
          { key: 't', header: 'When', render: (r) => fmtDateTime(s(r.created_at)) },
          { key: 'y', header: 'Type', render: (r) => CASH_MOVEMENT_LABEL[s(r.movement_type)] ?? s(r.movement_type) },
          { key: 'f', header: 'Reference', render: (r) => s(r.reference) },
          { key: 'a', header: 'Amount', align: 'right', render: (r) => money(s(r.amount)) },
        ]} />
      </Loading>
    </div>
  );
}

/* ----------------------------------------------------------------------- VAT */

interface VatRate { tax_code: string; percent: string | null; exempt: boolean; sales_net: string; sales_vat: string; credits_net: string; credits_vat: string; net: string; vat: string }
interface VatReport {
  currency_code: string; timezone: string; from: string; to: string;
  /** null for one branch: input VAT is not split by branch */
  vat_payable: string | null; input_is_whole_business_only?: boolean;
  output: { by_rate: VatRate[]; standard_rated_net: string; zero_rated_net: string; exempt_net: string; net: string; vat: string; sales_without_vat: string };
  input: { invoice_count: number; net: string; vat: string; gross: string; other_currencies: { currency_code: string; invoice_count: number; vat: string; gross: string }[]; supplier_credit_notes: { count: number; amount: string } };
  /** the same, for each other currency used in the period */
  other_currencies_vat?: VatReport[];
}

function VatTab({ from, to }: { from: string; to: string }) {
  const tax = useTaxMode();
  const q = useReport('tax/vat', { from, to });
  const r = q.data as unknown as VatReport | undefined;
  return (
    <div className="stack">
      {!tax.vatRegistered && <Alert tone="info">The shop is not set up as VAT-registered (Settings → VAT), so new sales carry no VAT. Earlier VAT sales still show here.</Alert>}
      <Loading q={q}>
        {r && (
          <>
            {r.input_is_whole_business_only && (
              <Alert tone="info">This is the VAT on this branch’s sales only. Supplier invoices are not tied to a branch, so input VAT and the VAT payable are worked out for the whole business: choose “All branches” for your VAT return.</Alert>
            )}
            {(r.other_currencies_vat ?? []).length > 0 && <h2 style={{ margin: 0 }}>{r.currency_code}</h2>}
            <VatSection r={r} />
            {(r.other_currencies_vat ?? []).map((o) => (
              <div key={o.currency_code} className="stack" data-testid={`vat-${o.currency_code}`}>
                <h2 style={{ margin: '12px 0 0' }}>{o.currency_code}</h2>
                <p className="muted" style={{ margin: 0 }}>Sales and purchases made in {o.currency_code}. VAT on them is accounted for in {o.currency_code}.</p>
                <VatSection r={o} />
              </div>
            ))}
            <p className="muted" style={{ margin: 0 }}>
              Days run midnight to midnight in the shop’s time zone ({r.timezone}). Sales count when made, returns and voids when made,
              supplier invoices on their invoice date. Check these figures against your records before filing your VAT return with ZIMRA.
            </p>
          </>
        )}
      </Loading>
    </div>
  );
}

function VatSection({ r }: { r: VatReport }) {
  const moneyIn = useMoneyIn();
  const money = (v: string) => moneyIn(v, r.currency_code);
  const rateLabel = (x: VatRate) => (x.exempt ? 'Exempt' : `${d(x.percent).toFixed()}%`);
  const rateCols: Column<Row>[] = [
    { key: 'c', header: 'Category', render: (x) => `${s(x.tax_code)} · ${rateLabel(x as unknown as VatRate)}` },
    { key: 'sn', header: 'Sales (excl. VAT)', align: 'right', render: (x) => money(s(x.sales_net)) },
    { key: 'sv', header: 'VAT on sales', align: 'right', render: (x) => money(s(x.sales_vat)) },
    { key: 'cn', header: 'Credit notes (excl. VAT)', align: 'right', render: (x) => money(s(x.credits_net)) },
    { key: 'cv', header: 'VAT on credit notes', align: 'right', render: (x) => money(s(x.credits_vat)) },
    { key: 'n', header: 'Net supplies', align: 'right', render: (x) => money(s(x.net)) },
    { key: 'v', header: 'Output VAT', align: 'right', render: (x) => <strong>{money(s(x.vat))}</strong> },
  ];
  const payable = r.vat_payable == null ? null : d(r.vat_payable);
  return (
    <>
      <div className="grid stats">
        <Stat label="Output VAT (on sales)" value={money(r.output.vat)} sub={`on ${money(r.output.net)} of supplies`} />
        {payable ? (
          <>
            <Stat label="Input VAT (on purchases)" value={money(r.input.vat)} sub={`${r.input.invoice_count} supplier invoice${r.input.invoice_count === 1 ? '' : 's'}`} />
            <Stat label={payable.isNegative() ? 'VAT refundable' : 'VAT payable'} value={<span data-testid="vat-payable">{money(payable.abs().toFixed())}</span>} sub="output VAT less input VAT" tone={payable.isNegative() ? undefined : 'warn'} />
          </>
        ) : (
          <Stat label="VAT payable" value={<span data-testid="vat-payable">—</span>} sub="for the whole business only" />
        )}
      </div>
      <TableCard title={`Output VAT by category (${r.currency_code})`} name={`vat-by-category-${r.currency_code}`} rows={r.output.by_rate as unknown as Row[]} columns={rateCols} empty="No VAT sales in this period" />
      <div className="grid two">
        <Card title="Supplies">
          <dl className="dl">
            <dt>Standard-rated</dt><dd>{money(r.output.standard_rated_net)}</dd>
            <dt>Zero-rated</dt><dd>{money(r.output.zero_rated_net)}</dd>
            <dt>Exempt</dt><dd>{money(r.output.exempt_net)}</dd>
            <dt>Total (excl. VAT)</dt><dd><strong>{money(r.output.net)}</strong></dd>
            {d(r.output.sales_without_vat).gt(0) && <><dt>Sales before VAT registration</dt><dd>{money(r.output.sales_without_vat)}</dd></>}
          </dl>
        </Card>
        <Card title="Purchases">
          {!payable ? <p className="muted" style={{ margin: 0 }}>Supplier invoices are not tied to a branch: see “All branches”.</p> : (
          <dl className="dl">
            <dt>Posted supplier invoices</dt><dd>{r.input.invoice_count}</dd>
            <dt>Purchases (excl. VAT)</dt><dd>{money(r.input.net)}</dd>
            <dt>Input VAT</dt><dd><strong>{money(r.input.vat)}</strong></dd>
            <dt>Total invoiced</dt><dd>{money(r.input.gross)}</dd>
          </dl>
          )}
        </Card>
      </div>
      {payable && r.input.supplier_credit_notes.count > 0 && (
        <Alert tone="info">{r.input.supplier_credit_notes.count} supplier credit note(s) worth {money(r.input.supplier_credit_notes.amount)} were received in this period. Credit notes do not record their VAT separately, so reduce your input VAT by the VAT shown on them.</Alert>
      )}
    </>
  );
}
