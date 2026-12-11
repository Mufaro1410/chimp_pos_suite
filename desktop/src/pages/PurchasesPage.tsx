import { P, d, formatQty, isDecimalString, uuid, type PurchaseOrder, type Supplier, type Variant } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDate, fmtDateTime, useLocations, useMoney } from '../lib/hooks';
import { PO_STATUS, today } from '../lib/labels';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, ConfirmDialog, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SearchInput, SelectField, Spinner, Tabs, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { useTaxMode } from '../lib/tax';
import { InvoiceForm } from './SuppliersPage';

type Filter = 'open' | 'draft' | 'ordered' | 'partially_received' | 'received' | 'cancelled' | 'all';

export function PurchasesPage() {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [editing, setEditing] = useState<PurchaseOrder | 'new' | null>(null);
  const q = useQuery({
    queryKey: ['purchases', { filter, page }],
    queryFn: ({ signal }) => api.purchases.page({ status: filter === 'all' || filter === 'open' ? undefined : filter, page, pageSize: 25, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Purchase orders" subtitle="Order stock from suppliers and receive it into a location."
        actions={can(P.purchasesCreate) && <Button variant="primary" onClick={() => setEditing('new')}>New order</Button>} />
      <Tabs tabs={[{ id: 'all', label: 'All' }, { id: 'draft', label: 'Drafts' }, { id: 'ordered', label: 'Ordered' }, { id: 'partially_received', label: 'Partly received' }, { id: 'received', label: 'Received' }, { id: 'cancelled', label: 'Cancelled' }]}
        value={filter} onChange={(f) => { setFilter(f); setPage(0); }} />
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <>
            <DataTable caption="Purchase orders" loading={q.isPending} rows={q.data?.items} rowKey={(o) => o.id} onRowClick={(o) => setOpen(o.id)}
              empty={<EmptyState title="No purchase orders here" />}
              columns={[
                { key: 'n', header: 'Order', render: (o) => <strong>PO #{o.order_number}</strong> },
                { key: 's', header: 'Supplier', render: (o) => o.supplier_name },
                { key: 'd', header: 'Date', render: (o) => fmtDate(o.order_date) },
                { key: 'e', header: 'Expected', render: (o) => fmtDate(o.expected_delivery_date) },
                { key: 'st', header: 'Status', render: (o) => <Badge tone={PO_STATUS[o.status]?.tone ?? 'neutral'}>{PO_STATUS[o.status]?.label ?? o.status}</Badge> },
                { key: 't', header: 'Total', align: 'right', render: (o) => money(o.total_amount) },
              ]} />
            <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
          </>
        )}
      </div>
      {editing && <OrderForm order={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(o) => { setEditing(null); setOpen(o.id); }} />}
      {open !== null && <OrderDetail id={open} onClose={() => setOpen(null)} onEdit={(o) => { setOpen(null); setEditing(o); }} />}
    </>
  );
}

function usePoInvalidate() {
  const qc = useQueryClient();
  return () => { for (const k of ['purchases', 'purchase', 'receipts', 'stock', 'movements', 'dashboard', 'report']) void qc.invalidateQueries({ queryKey: [k] }); };
}

function OrderDetail({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (o: PurchaseOrder) => void }) {
  const costHead = useTaxMode().vatRegistered ? 'Unit cost (excl. VAT)' : 'Unit cost';
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const toast = useToast();
  const invalidate = usePoInvalidate();
  const q = useQuery({ queryKey: ['purchase', id], queryFn: () => api.purchases.get(id) });
  const receipts = useQuery({ queryKey: ['receipts', id], queryFn: () => api.purchases.receipts(id) });
  const locations = useLocations();
  const [dialog, setDialog] = useState<'receive' | 'cancel' | 'invoice' | null>(null);
  const o = q.data;
  const submit = useMutation({
    mutationFn: () => api.purchases.submit(id),
    onSuccess: () => { toast.success('Order placed'); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cancel = useMutation({
    mutationFn: () => api.purchases.cancel(id),
    onSuccess: () => { toast.success('Order cancelled'); invalidate(); setDialog(null); },
    onError: (e) => { toast.error(errorMessage(e)); setDialog(null); },
  });
  const receivable = o && (o.status === 'ordered' || o.status === 'partially_received');
  const locName = (lid: number) => (locations.data ?? []).find((l) => l.id === lid)?.name ?? `#${lid}`;
  return (
    <Modal title={o ? `PO #${o.order_number} · ${o.supplier_name}` : 'Purchase order'} onClose={onClose} wide
      footer={o && (
        <div className="row wrap" style={{ width: '100%', justifyContent: 'space-between' }}>
          <div className="row wrap">
            {o.status === 'draft' && can(P.purchasesUpdate) && <Button onClick={() => onEdit(o)}>Edit</Button>}
            {o.status === 'draft' && can(P.purchasesUpdate) && <Button variant="primary" loading={submit.isPending} onClick={() => submit.mutate()}>Place order</Button>}
            {receivable && can(P.purchasesReceive) && <Button variant="primary" onClick={() => setDialog('receive')}>Receive goods</Button>}
            {o.status !== 'draft' && o.status !== 'cancelled' && can(P.suppliersInvoice) && <Button onClick={() => setDialog('invoice')}>Record supplier invoice</Button>}
            {(o.status === 'draft' || o.status === 'ordered') && can(P.purchasesCancel) && <Button variant="danger" onClick={() => setDialog('cancel')}>Cancel order</Button>}
          </div>
          <Button onClick={onClose}>Close</Button>
        </div>
      )}>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : !o ? <Spinner /> : (
        <div className="stack">
          <div className="grid two">
            <dl className="dl">
              <dt>Status</dt><dd><Badge tone={PO_STATUS[o.status]?.tone ?? 'neutral'}>{PO_STATUS[o.status]?.label ?? o.status}</Badge></dd>
              <dt>Ordered</dt><dd>{fmtDate(o.order_date)}</dd>
              <dt>Expected</dt><dd>{fmtDate(o.expected_delivery_date)}</dd>
              {o.notes && <><dt>Notes</dt><dd>{o.notes}</dd></>}
            </dl>
            <div className="totals">
              <span>Subtotal</span><span className="right">{money(o.subtotal)}</span>
              {d(o.tax_total).gt(0) && <><span>Tax</span><span className="right">{money(o.tax_total)}</span></>}
              {d(o.discount_total).gt(0) && <><span>Discount</span><span className="right">−{money(o.discount_total)}</span></>}
              <span className="grand">Total</span><span className="grand right">{money(o.total_amount)}</span>
            </div>
          </div>
          <DataTable caption="Order lines" rows={o.items} rowKey={(i) => i.id} columns={[
            { key: 'p', header: 'Product', render: (i) => <><strong>{i.product_name}</strong> <span className="muted">{i.variant_name}{i.sku ? ` · ${i.sku}` : ''}</span></> },
            { key: 'o', header: 'Ordered', align: 'right', render: (i) => `${formatQty(i.ordered_quantity)} ${i.unit_code}` },
            { key: 'r', header: 'Received', align: 'right', render: (i) => formatQty(i.received_quantity) },
            { key: 'w', header: 'Still to come', align: 'right', render: (i) => (d(i.outstanding_quantity).gt(0) ? <strong>{formatQty(i.outstanding_quantity)}</strong> : '—') },
            { key: 'c', header: costHead, align: 'right', render: (i) => money(i.unit_cost) },
            { key: 't', header: 'Total', align: 'right', render: (i) => money(i.line_total) },
          ]} />
          {(receipts.data?.length ?? 0) > 0 && (
            <div>
              <div className="section-title">Deliveries received</div>
              <DataTable caption="Goods receipts" rows={receipts.data} rowKey={(r) => r.id} columns={[
                { key: 'n', header: 'Receipt', render: (r) => `GRN #${r.receipt_number}` },
                { key: 't', header: 'When', render: (r) => fmtDateTime(r.received_at) },
                { key: 'l', header: 'Into', render: (r) => locName(r.location_id) },
                { key: 'q', header: 'Quantity', align: 'right', render: (r) => formatQty(r.items.reduce((a, i) => a.plus(d(i.quantity_received)), d(0)).toFixed()) },
                { key: 'x', header: 'Notes', render: (r) => r.notes ?? '' },
              ]} />
            </div>
          )}
        </div>
      )}
      {dialog === 'receive' && o && <ReceiveDialog order={o} onClose={() => setDialog(null)} />}
      {dialog === 'invoice' && o && <InvoiceForm supplier={{ id: o.supplier_id, name: o.supplier_name }} purchaseOrderId={o.id} onClose={() => setDialog(null)} />}
      {dialog === 'cancel' && o && <ConfirmDialog title="Cancel this order?" message="The supplier order is marked cancelled. Nothing already received is affected." confirmLabel="Cancel order" danger busy={cancel.isPending} onConfirm={() => cancel.mutate()} onClose={() => setDialog(null)} />}
    </Modal>
  );
}

function ReceiveDialog({ order, onClose }: { order: PurchaseOrder; onClose: () => void }) {
  const costHead = useTaxMode().vatRegistered ? 'Unit cost (excl. VAT)' : 'Unit cost';
  const api = useApi();
  const toast = useToast();
  const invalidate = usePoInvalidate();
  const locations = useLocations();
  const active = (locations.data ?? []).filter((l) => l.is_active);
  const [loc, setLoc] = useState('');
  const locationId = loc || String(active.find((l) => l.is_default)?.id ?? active[0]?.id ?? '');
  const open = order.items.filter((i) => d(i.outstanding_quantity).gt(0));
  const [qty, setQty] = useState<Record<number, string>>(() => Object.fromEntries(open.map((i) => [i.id, d(i.outstanding_quantity).toFixed()])));
  const [cost, setCost] = useState<Record<number, string>>(() => Object.fromEntries(open.map((i) => [i.id, d(i.unit_cost).toFixed()])));
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => api.purchases.receive(order.id, {
      location_id: Number(locationId), idempotency_key: key, notes: notes.trim() || null,
      items: open.filter((i) => qty[i.id] && d(qty[i.id]).gt(0)).map((i) => ({ purchase_order_item_id: i.id, quantity_received: d(qty[i.id]).toFixed(), unit_cost: d(cost[i.id]).toFixed() })),
    }),
    onSuccess: (r) => { toast.success(`Delivery received (GRN #${r.receipt_number}); stock updated`); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    let any = false;
    for (const i of open) {
      const v = qty[i.id];
      if (!v) continue;
      if (!isDecimalString(v)) return setError(`Check the quantity for ${i.product_name}.`);
      if (d(v).gt(d(i.outstanding_quantity))) return setError(`Only ${formatQty(i.outstanding_quantity)} of ${i.product_name} is still to come on this order.`);
      if (!isDecimalString(cost[i.id] ?? '')) return setError(`Check the unit cost for ${i.product_name}.`);
      if (d(v).gt(0)) any = true;
    }
    if (!any) return setError('Enter the quantity received for at least one line.');
    m.mutate();
  }
  return (
    <Modal title={`Receive PO #${order.order_number}`} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Receive into stock</Button></>}>
      <div className="stack" aria-label="Receive goods">
        {error && <Alert>{error}</Alert>}
        <SelectField label="Receive into" value={locationId} onChange={(e) => setLoc(e.target.value)}>
          {active.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </SelectField>
        <DataTable caption="Lines to receive" rows={open} rowKey={(i) => i.id} columns={[
          { key: 'p', header: 'Product', render: (i) => <><strong>{i.product_name}</strong> <span className="muted">{i.variant_name}</span></> },
          { key: 'w', header: 'Still to come', align: 'right', render: (i) => formatQty(i.outstanding_quantity) },
          { key: 'q', header: 'Received now', render: (i) => <input className="input qty-input" aria-label={`Received quantity of ${i.product_name} ${i.variant_name}`} inputMode="decimal" value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} /> },
          { key: 'c', header: costHead, render: (i) => <input className="input money-input" aria-label={`Unit cost of ${i.product_name} ${i.variant_name}`} inputMode="decimal" value={cost[i.id] ?? ''} onChange={(e) => setCost({ ...cost, [i.id]: e.target.value })} /> },
        ]} />
        <TextAreaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} hint="e.g. delivery note number, damaged cartons" />
      </div>
    </Modal>
  );
}

/* ---------------------------------------------------------------- order form */

interface OLine { key: string; variantId: number; label: string; qty: string; cost: string }

function OrderForm({ order, onClose, onSaved }: { order: PurchaseOrder | null; onClose: () => void; onSaved: (o: PurchaseOrder) => void }) {
  const costHead = useTaxMode().vatRegistered ? 'Unit cost (excl. VAT)' : 'Unit cost';
  const api = useApi();
  const toast = useToast();
  const money = useMoney();
  const invalidate = usePoInvalidate();
  const [supplier, setSupplier] = useState<{ id: number; name: string } | null>(order ? { id: order.supplier_id, name: order.supplier_name } : null);
  const [lines, setLines] = useState<OLine[]>(() => (order?.items ?? []).map((i) => ({ key: uuid(), variantId: i.variant_id, label: `${i.product_name} — ${i.variant_name}`, qty: d(i.ordered_quantity).toFixed(), cost: d(i.unit_cost).toFixed() })));
  const [date, setDate] = useState(order?.order_date ?? today());
  const [expected, setExpected] = useState(order?.expected_delivery_date ?? '');
  const [notes, setNotes] = useState(order?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<'supplier' | 'product' | null>(null);
  const total = lines.reduce((a, l) => a.plus(d(l.qty).times(d(l.cost))), d(0));
  const set = (k: string, patch: Partial<OLine>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const m = useMutation({
    mutationFn: () => {
      const body = { supplier_id: supplier!.id, order_date: date, expected_delivery_date: expected || null, notes: notes.trim() || null, items: lines.map((l) => ({ variant_id: l.variantId, ordered_quantity: d(l.qty).toFixed(), unit_cost: d(l.cost).toFixed() })) };
      return order ? api.purchases.update(order.id, { ...body, expected_version: order.version }) : api.purchases.create(body);
    },
    onSuccess: (o) => { toast.success(order ? 'Order saved' : `Draft PO #${o.order_number} created`); invalidate(); onSaved(o); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!supplier) return setError('Choose a supplier.');
    if (!lines.length) return setError('Add at least one product.');
    for (const l of lines) {
      if (!isDecimalString(l.qty) || d(l.qty).lte(0)) return setError(`Enter a quantity for ${l.label}.`);
      if (!isDecimalString(l.cost)) return setError(`Enter a unit cost for ${l.label}.`);
    }
    m.mutate();
  }
  const addVariant = useCallback((v: Variant, productName: string) => {
    setLines((ls) => (ls.some((l) => l.variantId === v.id) ? ls : [...ls, { key: uuid(), variantId: v.id, label: `${productName} — ${v.name}`, qty: '1', cost: v.cost_price ? d(v.cost_price).toFixed() : '' }]));
    setPicking(null);
  }, []);
  return (
    <Modal title={order ? `Edit PO #${order.order_number}` : 'New purchase order'} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>{order ? 'Save order' : 'Save as draft'} ({money(total.toFixed())})</Button></>}>
      <div className="stack" aria-label="Purchase order">
        {error && <Alert>{error}</Alert>}
        <div className="spread">
          <div><div className="muted" style={{ fontSize: 12 }}>Supplier</div>{supplier ? <strong>{supplier.name}</strong> : <span className="muted">None chosen</span>}</div>
          <Button onClick={() => setPicking('supplier')}>{supplier ? 'Change supplier' : 'Choose supplier'}</Button>
        </div>
        <div className="form-grid">
          <TextField label="Order date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <TextField label="Expected delivery" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
        </div>
        <DataTable caption="Order lines" rows={lines} rowKey={(l) => l.key}
          empty={<EmptyState title="No products yet" />}
          columns={[
            { key: 'p', header: 'Product', render: (l) => l.label },
            { key: 'q', header: 'Quantity', render: (l) => <input className="input qty-input" aria-label={`Order quantity of ${l.label}`} inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} /> },
            { key: 'c', header: costHead, render: (l) => <input className="input money-input" aria-label={`Order cost of ${l.label}`} inputMode="decimal" value={l.cost} onChange={(e) => set(l.key, { cost: e.target.value })} /> },
            { key: 't', header: 'Total', align: 'right', render: (l) => money(d(l.qty).times(d(l.cost)).toFixed()) },
            { key: 'x', header: '', render: (l) => <Button small variant="ghost" aria-label={`Remove ${l.label}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</Button> },
          ]} />
        <div><Button small onClick={() => setPicking('product')}>Add product</Button></div>
        <TextAreaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {picking === 'supplier' && <SupplierPicker onPick={(s) => { setSupplier({ id: s.id, name: s.name }); setPicking(null); }} onClose={() => setPicking(null)} />}
      {picking === 'product' && <ProductPicker onPick={addVariant} onClose={() => setPicking(null)} />}
    </Modal>
  );
}

function SupplierPicker({ onPick, onClose }: { onPick: (s: Supplier) => void; onClose: () => void }) {
  const api = useApi();
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['suppliers', { search, picker: true }], queryFn: ({ signal }) => api.suppliers.page({ search: search || undefined, active: true, pageSize: 20, signal }) });
  return (
    <Modal title="Choose supplier" onClose={onClose}>
      <div className="stack">
        <SearchInput value={search} onChange={setSearch} label="Find a supplier" />
        <DataTable caption="Suppliers" loading={q.isPending} rows={q.data?.items} rowKey={(s) => s.id} onRowClick={onPick}
          empty={<EmptyState title="No suppliers found">Add suppliers on the Suppliers page.</EmptyState>}
          columns={[{ key: 'n', header: 'Name', render: (s) => <strong>{s.name}</strong> }, { key: 'c', header: 'Contact', render: (s) => s.contact_person ?? '' }]} />
      </div>
    </Modal>
  );
}

function ProductPicker({ onPick, onClose }: { onPick: (v: Variant, productName: string) => void; onClose: () => void }) {
  const api = useApi();
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['variant-picker', search, 'po'], queryFn: ({ signal }) => api.products.page({ search: search || undefined, pageSize: 20, signal }) });
  const rows = (q.data?.items ?? []).filter((p) => p.is_active).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ p, v })));
  return (
    <Modal title="Add product" onClose={onClose}>
      <div className="stack">
        <SearchInput value={search} onChange={setSearch} label="Find a product" placeholder="Name, SKU or barcode" />
        <DataTable caption="Products" loading={q.isPending} rows={rows} rowKey={(r) => r.v.id} onRowClick={(r) => onPick(r.v, r.p.name)}
          empty={<EmptyState title="No matching products" />}
          columns={[
            { key: 'n', header: 'Product', render: (r) => <><strong>{r.p.name}</strong> <span className="muted">{r.v.name}</span></> },
            { key: 's', header: 'SKU', render: (r) => <span className="mono">{r.v.sku ?? ''}</span> },
            { key: 'c', header: 'Last cost', align: 'right', render: (r) => r.v.cost_price ?? '—' },
          ]} />
      </div>
    </Modal>
  );
}
