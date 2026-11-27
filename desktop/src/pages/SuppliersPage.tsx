import { P, d, isDecimalString, uuid, type Supplier, type SupplierInvoice } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDate, useMoney, useShopBasics } from '../lib/hooks';
import { PO_STATUS, today } from '../lib/labels';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, CheckField, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SearchInput, SelectField, Tabs, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { PartyAccount, usePartyInvalidate } from './party';

export function SuppliersPage() {
  const api = useApi();
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<Supplier | null>(null);
  const [creating, setCreating] = useState(false);
  const q = useQuery({
    queryKey: ['suppliers', { search, page, showInactive }],
    queryFn: ({ signal }) => api.suppliers.page({ search: search || undefined, active: showInactive ? undefined : true, page, pageSize: 25, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Suppliers" subtitle="Who you buy from, their invoices, and what you owe them."
        actions={can(P.suppliersManage) && <Button variant="primary" onClick={() => setCreating(true)}>New supplier</Button>} />
      <div className="filters">
        <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(0); }} label="Search suppliers" placeholder="Name, contact, phone" />
        <CheckField label="Show inactive" checked={showInactive} onChange={(e) => { setShowInactive(e.target.checked); setPage(0); }} />
      </div>
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <>
            <DataTable caption="Suppliers" loading={q.isPending} rows={q.data?.items} rowKey={(s) => s.id} onRowClick={setOpen}
              empty={<EmptyState title={search ? 'No matching suppliers' : 'No suppliers yet'} />}
              columns={[
                { key: 'n', header: 'Name', render: (s) => <><strong>{s.name}</strong> {!s.is_active && <Badge>Inactive</Badge>}</> },
                { key: 'c', header: 'Contact', render: (s) => s.contact_person ?? '' },
                { key: 'p', header: 'Phone', render: (s) => s.phone ?? '' },
                { key: 't', header: 'Terms', render: (s) => (s.payment_terms_days ? `${s.payment_terms_days} days` : 'On delivery') },
              ]} />
            <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
          </>
        )}
      </div>
      {creating && <SupplierForm onClose={() => setCreating(false)} onSaved={(s) => { setCreating(false); setOpen(s); }} />}
      {open && <SupplierDetail supplier={open} onChanged={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}

function SupplierDetail({ supplier, onChanged, onClose }: { supplier: Supplier; onChanged: (s: Supplier) => void; onClose: () => void }) {
  const { can } = useAuth();
  const [tab, setTab] = useState<'account' | 'invoices' | 'details'>('account');
  return (
    <Modal title={supplier.name} onClose={onClose} wide>
      <Tabs tabs={[{ id: 'account', label: 'Account' }, { id: 'invoices', label: 'Invoices' }, { id: 'details', label: 'Details' }]} value={tab} onChange={setTab} />
      {tab === 'account' && <PartyAccount kind="supplier" id={supplier.id} name={supplier.name} />}
      {tab === 'invoices' && <Invoices supplier={supplier} />}
      {tab === 'details' && (can(P.suppliersManage) ? <SupplierEditor supplier={supplier} onSaved={onChanged} /> : (
        <dl className="dl">
          <dt>Contact</dt><dd>{supplier.contact_person ?? '—'}</dd><dt>Phone</dt><dd>{supplier.phone ?? '—'}</dd>
          <dt>Email</dt><dd>{supplier.email ?? '—'}</dd><dt>Address</dt><dd>{supplier.address ?? '—'}</dd>
        </dl>
      ))}
    </Modal>
  );
}

function useSupplierForm(s?: Supplier) {
  const [f, setF] = useState({ name: s?.name ?? '', contact: s?.contact_person ?? '', phone: s?.phone ?? '', email: s?.email ?? '', address: s?.address ?? '', tax: s?.tax_number ?? '', notes: s?.notes ?? '', terms: String(s?.payment_terms_days ?? 30), active: s?.is_active ?? true });
  const body = { name: f.name.trim(), contact_person: f.contact.trim() || null, phone: f.phone.trim() || null, email: f.email.trim() || null, address: f.address.trim() || null, tax_number: f.tax.trim() || null, notes: f.notes.trim() || null, payment_terms_days: Number(f.terms) || 0 };
  const validate = () => (!body.name ? 'Enter a name.' : !/^\d{1,3}$/.test(f.terms) ? 'Payment terms must be a whole number of days.' : null);
  const fields = (
    <div className="form-grid">
      <TextField className="full" label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <TextField label="Contact person" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} />
      <TextField label="Phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
      <TextField label="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      <TextField label="Payment terms (days)" inputMode="numeric" value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} />
      <TextField label="Address" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
      <TextField label="Tax number" value={f.tax} onChange={(e) => setF({ ...f, tax: e.target.value })} />
      <TextAreaField className="full" label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
      {s && <CheckField label="Active" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />}
    </div>
  );
  return { f, body, fields, validate };
}

function SupplierForm({ onClose, onSaved }: { onClose: () => void; onSaved: (s: Supplier) => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const { body, fields, validate } = useSupplierForm();
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.suppliers.create(body),
    onSuccess: (s) => { toast.success('Supplier added'); void qc.invalidateQueries({ queryKey: ['suppliers'] }); onSaved(s); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title="New supplier" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={() => { setError(null); const v = validate(); if (v) return setError(v); m.mutate(); }}>Add supplier</Button></>}>
      <div className="stack" aria-label="New supplier">{error && <Alert>{error}</Alert>}{fields}</div>
    </Modal>
  );
}

function SupplierEditor({ supplier, onSaved }: { supplier: Supplier; onSaved: (s: Supplier) => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const { f, body, fields, validate } = useSupplierForm(supplier);
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.suppliers.update(supplier.id, { ...body, expected_version: supplier.version, is_active: f.active }),
    onSuccess: (s) => { toast.success('Saved'); void qc.invalidateQueries({ queryKey: ['suppliers'] }); onSaved(s); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <div className="stack" aria-label="Supplier details">
      {error && <Alert>{error}</Alert>}
      {fields}
      <div><Button variant="primary" loading={m.isPending} onClick={() => { setError(null); const v = validate(); if (v) return setError(v); m.mutate(); }}>Save details</Button></div>
    </div>
  );
}

/* ----------------------------------------------------------------- invoices */

function Invoices({ supplier }: { supplier: Supplier }) {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<SupplierInvoice | null>(null);
  const q = useQuery({
    queryKey: ['party-invoices', supplier.id, page],
    queryFn: ({ signal }) => api.suppliers.invoices(supplier.id, { page, pageSize: 20, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="stack">
      {can(P.suppliersInvoice) && <div><Button variant="primary" onClick={() => setCreating(true)}>Record invoice</Button></div>}
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <>
          <DataTable caption="Supplier invoices" loading={q.isPending} rows={q.data?.items} rowKey={(i) => i.id} onRowClick={setView}
            empty={<EmptyState title="No invoices recorded" />}
            columns={[
              { key: 'n', header: 'Invoice', render: (i) => <strong>{i.invoice_number}</strong> },
              { key: 'd', header: 'Date', render: (i) => fmtDate(i.invoice_date) },
              { key: 'u', header: 'Due', render: (i) => fmtDate(i.due_date) },
              { key: 'o', header: 'Order', render: (i) => (i.purchase_order_id ? `PO #${i.purchase_order_id}` : '') },
              { key: 't', header: 'Total', align: 'right', render: (i) => money(i.total_amount) },
            ]} />
          <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
        </>
      )}
      {creating && <InvoiceForm supplier={supplier} onClose={() => setCreating(false)} />}
      {view && (
        <Modal title={`Invoice ${view.invoice_number}`} onClose={() => setView(null)} wide>
          <div className="stack">
            <DataTable caption="Invoice lines" rows={view.lines} rowKey={(l) => l.id} columns={[
              { key: 'd', header: 'Description', render: (l) => l.description },
              { key: 'q', header: 'Qty', align: 'right', render: (l) => d(l.quantity).toFixed() },
              { key: 'u', header: 'Unit cost', align: 'right', render: (l) => money(l.unit_cost) },
              { key: 'x', header: 'Tax', align: 'right', render: (l) => money(l.tax_amount) },
              { key: 's', header: 'Discount', align: 'right', render: (l) => money(l.discount_amount) },
              { key: 't', header: 'Total', align: 'right', render: (l) => money(l.line_total) },
            ]} />
            <div className="totals" style={{ maxWidth: 320, marginLeft: 'auto' }}>
              <span>Subtotal</span><span className="right">{money(view.subtotal)}</span>
              <span>Tax</span><span className="right">{money(view.tax_total)}</span>
              <span>Discount</span><span className="right">−{money(view.discount_total)}</span>
              {d(view.additional_charges).gt(0) && <><span>Other charges</span><span className="right">{money(view.additional_charges)}</span></>}
              <span className="grand">Total</span><span className="grand right">{money(view.total_amount)}</span>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

interface InvLine { key: string; description: string; qty: string; cost: string; tax: string; discount: string; poItem: number | null }
const blank = (): InvLine => ({ key: uuid(), description: '', qty: '1', cost: '', tax: '0', discount: '0', poItem: null });

export function InvoiceForm({ supplier, purchaseOrderId, onClose }: { supplier: { id: number; name: string }; purchaseOrderId?: number; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const money = useMoney();
  const shop = useShopBasics();
  const invalidate = usePartyInvalidate();
  const [number, setNumber] = useState('');
  const [ref, setRef] = useState('');
  const [date, setDate] = useState(today());
  const [due, setDue] = useState('');
  const [po, setPo] = useState(purchaseOrderId ? String(purchaseOrderId) : '');
  const [charges, setCharges] = useState('0');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<InvLine[]>([blank()]);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const orders = useQuery({ queryKey: ['purchases', { supplier: supplier.id }], queryFn: () => api.purchases.page({ supplierId: supplier.id, pageSize: 50 }) });
  const set = (k: string, patch: Partial<InvLine>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const lineTotal = (l: InvLine) => d(l.qty).times(d(l.cost)).plus(d(l.tax)).minus(d(l.discount));
  const total = lines.reduce((a, l) => a.plus(lineTotal(l)), d(0)).plus(d(charges));

  async function fromOrder(id: string) {
    setPo(id);
    if (!id) return;
    try {
      const order = await api.purchases.get(Number(id));
      setLines(order.items.map((i) => ({ key: uuid(), description: `${i.product_name} ${i.variant_name}`.trim(), qty: d(i.received_quantity).gt(0) ? d(i.received_quantity).toFixed() : d(i.ordered_quantity).toFixed(), cost: d(i.unit_cost).toFixed(), tax: '0', discount: '0', poItem: i.id })));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  // Opened from a purchase order: start from that order's lines.
  useEffect(() => {
    if (purchaseOrderId) void fromOrder(String(purchaseOrderId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchaseOrderId]);
  const m = useMutation({
    mutationFn: () => api.suppliers.createInvoice(supplier.id, {
      idempotency_key: key, invoice_number: number.trim(), supplier_reference: ref.trim() || null, purchase_order_id: po ? Number(po) : null,
      invoice_date: date, due_date: due || null, currency_code: shop?.default_currency ?? 'USD', additional_charges: d(charges).toFixed(), notes: notes.trim() || null,
      lines: lines.map((l) => ({ description: l.description.trim(), quantity: d(l.qty).toFixed(), unit_cost: d(l.cost).toFixed(), tax_amount: d(l.tax).toFixed(), discount_amount: d(l.discount).toFixed(), purchase_order_item_id: l.poItem })),
    }),
    onSuccess: () => { toast.success(`Invoice ${number} recorded`); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!number.trim()) return setError('Enter the supplier’s invoice number.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setError('Enter the invoice date.');
    if (!isDecimalString(charges)) return setError('Other charges must be a number (0 if none).');
    for (const l of lines) {
      if (!l.description.trim()) return setError('Every line needs a description.');
      if (!isDecimalString(l.qty) || d(l.qty).lte(0) || !isDecimalString(l.cost) || !isDecimalString(l.tax) || !isDecimalString(l.discount)) return setError(`Check the numbers on “${l.description}”.`);
    }
    if (total.lte(0)) return setError('The invoice total must be above zero.');
    m.mutate();
  }
  return (
    <Modal title={`Record invoice from ${supplier.name}`} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Record invoice ({money(total.toFixed())})</Button></>}>
      <div className="stack" aria-label="Supplier invoice">
        {error && <Alert>{error}</Alert>}
        <div className="form-grid">
          <TextField label="Invoice number" value={number} onChange={(e) => setNumber(e.target.value)} />
          <SelectField label="For purchase order" value={po} onChange={(e) => void fromOrder(e.target.value)} hint="Optional: fills the lines from the order">
            <option value="">None</option>
            {(orders.data?.items ?? []).filter((o) => o.status !== 'cancelled' && o.status !== 'draft').map((o) => <option key={o.id} value={o.id}>PO #{o.order_number} · {fmtDate(o.order_date)} · {PO_STATUS[o.status]?.label ?? o.status} · {money(o.total_amount)}</option>)}
          </SelectField>
          <TextField label="Invoice date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <TextField label="Due date" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          <TextField label="Supplier reference" value={ref} onChange={(e) => setRef(e.target.value)} />
          <TextField label="Other charges (delivery etc.)" inputMode="decimal" value={charges} onChange={(e) => setCharges(e.target.value)} />
        </div>
        <DataTable caption="Invoice lines" rows={lines} rowKey={(l) => l.key} columns={[
          { key: 'd', header: 'Description', render: (l) => <input className="input" aria-label="Line description" value={l.description} onChange={(e) => set(l.key, { description: e.target.value })} /> },
          { key: 'q', header: 'Qty', render: (l) => <input className="input qty-input" aria-label="Line quantity" inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} /> },
          { key: 'c', header: 'Unit cost', render: (l) => <input className="input money-input" aria-label="Line unit cost" inputMode="decimal" value={l.cost} onChange={(e) => set(l.key, { cost: e.target.value })} /> },
          { key: 't', header: 'Tax', render: (l) => <input className="input money-input" aria-label="Line tax" inputMode="decimal" value={l.tax} onChange={(e) => set(l.key, { tax: e.target.value })} /> },
          { key: 's', header: 'Discount', render: (l) => <input className="input money-input" aria-label="Line discount" inputMode="decimal" value={l.discount} onChange={(e) => set(l.key, { discount: e.target.value })} /> },
          { key: 'x', header: 'Total', align: 'right', render: (l) => money(lineTotal(l).toFixed()) },
          { key: 'r', header: '', render: (l) => lines.length > 1 && <Button small variant="ghost" aria-label="Remove line" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</Button> },
        ]} />
        <div><Button small onClick={() => setLines((ls) => [...ls, blank()])}>Add line</Button></div>
        <TextAreaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  );
}
