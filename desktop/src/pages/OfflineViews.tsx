/**
 * Looking things up without a connection (desktop app): Products, Stock and today's Sales from this
 * computer's copy, read-only. The pages switch to these by themselves while the server can't be
 * reached, and back when it can.
 */
import { d, formatQty, localCustomers, localStock, searchCatalog, browseCatalog, type OutboxOp } from '@chimppos/core';
import { useMemo, useState } from 'react';
import { fmtDateTime, useMoney } from '../lib/hooks';
import { payLabel } from '../lib/labels';
import { useMoneyIn } from '../lib/currency';
import { useOffline } from '../lib/session';
import { useTill } from '../lib/till';
import { Alert, Badge, DataTable, EmptyState, PageHeader, SearchInput, SelectField } from '../ui';

/** True while this computer can't reach the server (desktop app only). */
export function useIsOffline() {
  const off = useOffline();
  return off.capable && !off.online;
}

function CopyNote({ what }: { what: string }) {
  const off = useOffline();
  return (
    <Alert tone="info">
      Offline: {what} from this computer’s copy{off.catalogAt ? `, updated ${fmtDateTime(off.catalogAt)}` : ''}. Read-only until the connection is back.
    </Alert>
  );
}

/** The branch to show stock for: this computer's till's branch, else the default. */
function useLocalBranch() {
  const off = useOffline();
  const { registerId } = useTill();
  const copy = off.engine.getCatalog();
  const locations = Object.values(copy.locations).filter((l) => l.is_active).sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name));
  const tillBranch = registerId ? copy.registers[String(registerId)]?.location_id : undefined;
  const [picked, setPicked] = useState<number | null>(null);
  const branch = picked ?? tillBranch ?? locations[0]?.id ?? null;
  return { locations, branch, setBranch: setPicked };
}

export function OfflineProducts() {
  const off = useOffline();
  const money = useMoney();
  const [search, setSearch] = useState('');
  const { locations, branch, setBranch } = useLocalBranch();
  const copy = off.engine.getCatalog();
  const rows = useMemo(() => (search.trim() ? searchCatalog(off.engine.products(), search, 200) : browseCatalog(off.engine.products(), '', 500)), [search, off.catalogAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <PageHeader title="Products" subtitle="Looking up prices and stock while offline." />
      <div className="stack">
        <CopyNote what="products and prices" />
        <div className="filters">
          <div style={{ minWidth: 280 }}><SearchInput value={search} onChange={setSearch} label="Find a product" placeholder="Name, SKU or barcode" /></div>
          {locations.length > 1 && (
            <SelectField label="Stock at" value={branch ?? ''} onChange={(e) => setBranch(Number(e.target.value))}>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SelectField>
          )}
        </div>
        <div className="card">
          <DataTable caption="Products (offline copy)" rows={rows} rowKey={(r) => r.v.id}
            empty={<EmptyState title={off.catalogAt ? 'No matching products' : 'No copy of the products on this computer yet'} />}
            columns={[
              { key: 'n', header: 'Product', render: (r) => <><strong>{r.p.name}</strong>{r.v.name && !/^(default|each)$/i.test(r.v.name) ? <span className="muted"> · {r.v.name}</span> : null}</> },
              { key: 's', header: 'SKU', render: (r) => r.v.sku ?? '' },
              { key: 'b', header: 'Barcode', render: (r) => r.v.barcode ?? '' },
              { key: 'p', header: 'Price', align: 'right', render: (r) => money(r.v.selling_price) },
              {
                key: 'q', header: 'In stock', align: 'right',
                render: (r) => {
                  if (!r.p.track_inventory) return <span className="muted">not tracked</span>;
                  const q = branch ? localStock(copy, branch, r.v.id) : null;
                  return q === null ? '—' : `${formatQty(q)} ${r.v.unit_code !== 'each' ? r.v.unit_code : ''}`;
                },
              },
            ]} />
        </div>
      </div>
    </>
  );
}

export function OfflineStock() {
  const off = useOffline();
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const { locations, branch, setBranch } = useLocalBranch();
  const copy = off.engine.getCatalog();
  const rows = useMemo(() => {
    const picks = search.trim() ? searchCatalog(off.engine.products(), search, 500) : browseCatalog(off.engine.products(), '', 2000);
    return picks
      .filter(({ p }) => p.track_inventory)
      .map(({ p, v }) => {
        const q = branch ? localStock(copy, branch, v.id) : null;
        const low = q !== null && v.reorder_level !== null && v.reorder_level !== undefined && d(q).lte(d(v.reorder_level));
        return { p, v, q, low };
      })
      .filter((r) => !lowOnly || r.low);
  }, [search, lowOnly, branch, off.catalogAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <PageHeader title="Stock" subtitle="Stock on hand while offline." />
      <div className="stack">
        <CopyNote what="stock levels" />
        <div className="filters">
          <div style={{ minWidth: 280 }}><SearchInput value={search} onChange={setSearch} label="Find a product" placeholder="Name, SKU or barcode" /></div>
          {locations.length > 1 && (
            <SelectField label="Branch" value={branch ?? ''} onChange={(e) => setBranch(Number(e.target.value))}>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SelectField>
          )}
          <label className="row" style={{ gap: 6, alignItems: 'center', alignSelf: 'flex-end', paddingBottom: 8 }}>
            <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Low stock only
          </label>
        </div>
        <div className="muted" style={{ fontSize: 13 }}>Sales made on this computer while offline are already taken off. Deliveries and sales on other tills show when the connection is back.</div>
        <div className="card">
          <DataTable caption="Stock (offline copy)" rows={rows} rowKey={(r) => r.v.id}
            empty={<EmptyState title={lowOnly ? 'Nothing at or below its reorder level' : 'No stock in the copy'} />}
            columns={[
              { key: 'n', header: 'Product', render: (r) => <><strong>{r.p.name}</strong>{r.v.name && !/^(default|each)$/i.test(r.v.name) ? <span className="muted"> · {r.v.name}</span> : null}</> },
              { key: 's', header: 'SKU', render: (r) => r.v.sku ?? '' },
              { key: 'r', header: 'Reorder at', align: 'right', render: (r) => (r.v.reorder_level ? formatQty(r.v.reorder_level) : '') },
              { key: 'q', header: 'On hand', align: 'right', render: (r) => (r.q === null ? '—' : <>{formatQty(r.q)} {r.low && <Badge tone="warn">Low</Badge>}</>) },
            ]} />
        </div>
      </div>
    </>
  );
}

export function OfflineSales() {
  const off = useOffline();
  const moneyIn = useMoneyIn();
  const copy = off.engine.getCatalog();
  const names = useMemo(() => new Map(localCustomers(copy).map((c) => [c.id, c.name])), [off.catalogAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const here: OutboxOp[] = off.outbox.filter((o) => o.op_type === 'sale.checkout');
  const today = copy.todaySales;
  const total = (today?.items ?? []).reduce((a, s) => (s.currency_code === copy.currency ? a.plus(d(s.total_amount)) : a), d(0))
    .plus(here.filter((o) => o.status === 'pending' && o.currency === copy.currency).reduce((a, o) => a.plus(d(o.total)), d(0)));
  return (
    <>
      <PageHeader title="Sales history" subtitle="Today’s sales while offline." />
      <div className="stack">
        <Alert tone="info">
          Offline: today’s sales as this computer last saw them{today ? ` (${fmtDateTime(today.at)})` : ''}, plus the sales made here. Returns,
          refunds and older sales need the connection.
        </Alert>
        <div className="muted" data-testid="offline-sales-total">Today so far: <strong>{moneyIn(total.toFixed(2), copy.currency)}</strong></div>
        {here.length > 0 && (
          <div className="card">
            <DataTable caption="Made on this computer" rows={here} rowKey={(o) => o.client_op_id}
              columns={[
                { key: 'n', header: 'Receipt', render: (o) => <span className="mono">{o.local_number}</span> },
                { key: 't', header: 'Time', render: (o) => fmtDateTime(o.client_created_at ?? '') },
                { key: 'c', header: 'Customer', render: (o) => o.customer_name ?? '' },
                { key: 'p', header: 'Paid by', render: (o) => [...new Set(((o.payload as { payments?: { payment_method: string }[] }).payments ?? []).map((p) => payLabel(p.payment_method)))].join(', ') || 'On account' },
                { key: 's', header: '', render: (o) => (o.status === 'done' ? <Badge tone="success">Sent{(o.result as { sale_number?: number } | null)?.sale_number ? ` · #${(o.result as { sale_number: number }).sale_number}` : ''}</Badge> : o.status === 'rejected' ? <Badge tone="danger">Refused</Badge> : <Badge tone="warn">Waiting</Badge>) },
                { key: 'a', header: 'Total', align: 'right', render: (o) => moneyIn(o.total, o.currency) },
              ]} />
          </div>
        )}
        <div className="card">
          <DataTable caption="Today’s sales (as last seen online)" rows={today?.items ?? []} rowKey={(s) => s.id}
            empty={<EmptyState title={today ? 'No sales yet today' : 'This computer has no copy of today’s sales'} />}
            columns={[
              { key: 'n', header: 'Sale', render: (s) => `#${s.sale_number}` },
              { key: 't', header: 'Time', render: (s) => fmtDateTime(s.completed_at ?? s.created_at) },
              { key: 'c', header: 'Customer', render: (s) => (s.customer_id ? names.get(s.customer_id) ?? `Customer #${s.customer_id}` : '') },
              { key: 'p', header: 'Paid by', render: (s) => s.payment_methods.map(payLabel).join(', ') || 'On account' },
              { key: 'a', header: 'Total', align: 'right', render: (s) => moneyIn(s.total_amount, s.currency_code) },
            ]} />
        </div>
      </div>
    </>
  );
}
