import { P, d, isDecimalString, type Customer } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDate, useMoney } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, CheckField, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SearchInput, Tabs, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { PartyAccount } from './party';
import { InvoiceButton } from './Invoice';

export function CustomersPage() {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [open, setOpen] = useState<Customer | null>(null);
  const [creating, setCreating] = useState(false);
  const q = useQuery({
    queryKey: ['customers', { search, page, pageSize, showInactive }],
    queryFn: ({ signal }) => api.customers.page({ search: search || undefined, active: showInactive ? undefined : true, page, pageSize, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Customers" subtitle="Contact details, credit accounts, payments and statements."
        actions={can(P.customersProfile) && <Button variant="primary" onClick={() => setCreating(true)}>New customer</Button>} />
      <OverdueCard />
      <div className="filters">
        <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(0); }} label="Search customers" placeholder="Name, phone or email" />
        <CheckField label="Show inactive" checked={showInactive} onChange={(e) => { setShowInactive(e.target.checked); setPage(0); }} />
      </div>
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <>
            <DataTable caption="Customers" loading={q.isPending} rows={q.data?.items} rowKey={(c) => c.id} onRowClick={setOpen}
              empty={<EmptyState title={search ? 'No matching customers' : 'No customers yet'} />}
              columns={[
                { key: 'n', header: 'Name', render: (c) => <><strong>{c.name}</strong> {!c.is_active && <Badge>Inactive</Badge>}</> },
                { key: 'p', header: 'Phone', render: (c) => c.phone ?? '' },
                { key: 'e', header: 'Email', render: (c) => c.email ?? '' },
                { key: 'c', header: 'Credit', render: (c) => (c.credit_enabled ? <Badge tone="info">Up to {money(c.credit_limit)}, {c.payment_terms_days} days</Badge> : <span className="muted">Cash only</span>) },
              ]} />
            <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(0); }} busy={q.isFetching} />
          </>
        )}
      </div>
      {creating && <CustomerForm onClose={() => setCreating(false)} onSaved={(c) => { setCreating(false); setOpen(c); }} />}
      {open && <CustomerDetail customer={open} onChanged={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}

function CustomerDetail({ customer, onChanged, onClose }: { customer: Customer; onChanged: (c: Customer) => void; onClose: () => void }) {
  const { can } = useAuth();
  const [tab, setTab] = useState<'account' | 'details'>('account');
  return (
    <Modal title={customer.name} onClose={onClose} wide>
      <Tabs tabs={[{ id: 'account', label: 'Account' }, { id: 'details', label: 'Details & credit' }]} value={tab} onChange={setTab} />
      {tab === 'account' ? <PartyAccount kind="customer" id={customer.id} name={customer.name} /> : (
        <div className="stack">
          {can(P.customersProfile) ? <ProfileEditor customer={customer} onSaved={onChanged} /> : <ReadOnly customer={customer} />}
          <CreditPolicy customer={customer} onSaved={onChanged} />
        </div>
      )}
    </Modal>
  );
}

function ReadOnly({ customer: c }: { customer: Customer }) {
  return (
    <dl className="dl">
      <dt>Phone</dt><dd>{c.phone ?? '—'}</dd><dt>Email</dt><dd>{c.email ?? '—'}</dd>
      <dt>Address</dt><dd>{c.address ?? '—'}</dd><dt>Tax number</dt><dd>{c.tax_number ?? '—'}</dd>
    </dl>
  );
}

function useCustomerForm(c?: Customer) {
  const [f, setF] = useState({ name: c?.name ?? '', phone: c?.phone ?? '', email: c?.email ?? '', address: c?.address ?? '', tax: c?.tax_number ?? '', notes: c?.notes ?? '', active: c?.is_active ?? true });
  const body = { name: f.name.trim(), phone: f.phone.trim() || null, email: f.email.trim() || null, address: f.address.trim() || null, tax_number: f.tax.trim() || null, notes: f.notes.trim() || null };
  const fields = (
    <div className="form-grid">
      <TextField className="full" label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <TextField label="Phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
      <TextField label="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      <TextField label="Address" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
      <TextField label="Tax number" value={f.tax} onChange={(e) => setF({ ...f, tax: e.target.value })} />
      <TextAreaField className="full" label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
      {c && <CheckField label="Active (can be chosen at the till)" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />}
    </div>
  );
  return { f, body, fields };
}

function CustomerForm({ onClose, onSaved }: { onClose: () => void; onSaved: (c: Customer) => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const { body, fields } = useCustomerForm();
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.customers.create(body),
    onSuccess: (c) => { toast.success('Customer added'); void qc.invalidateQueries({ queryKey: ['customers'] }); onSaved(c); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title="New customer" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={() => { setError(null); if (!body.name) return setError('Enter a name.'); m.mutate(); }}>Add customer</Button></>}>
      <div className="stack" aria-label="New customer">{error && <Alert>{error}</Alert>}{fields}</div>
    </Modal>
  );
}

function ProfileEditor({ customer, onSaved }: { customer: Customer; onSaved: (c: Customer) => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const { f, body, fields } = useCustomerForm(customer);
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.customers.update(customer.id, { ...body, expected_version: customer.version, is_active: f.active }),
    onSuccess: (c) => { toast.success('Saved'); void qc.invalidateQueries({ queryKey: ['customers'] }); onSaved(c); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <div className="stack" aria-label="Customer details">
      {error && <Alert>{error}</Alert>}
      {fields}
      <div><Button variant="primary" loading={m.isPending} onClick={() => { setError(null); if (!body.name) return setError('Enter a name.'); m.mutate(); }}>Save details</Button></div>
    </div>
  );
}

function CreditPolicy({ customer, onSaved }: { customer: Customer; onSaved: (c: Customer) => void }) {
  const api = useApi();
  const { can } = useAuth();
  const toast = useToast();
  const money = useMoney();
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(customer.credit_enabled);
  const [limit, setLimit] = useState(d(customer.credit_limit).toFixed());
  const [days, setDays] = useState(String(customer.payment_terms_days));
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.customers.creditPolicy(customer.id, { expected_version: customer.version, credit_enabled: enabled, credit_limit: d(limit).toFixed(), payment_terms_days: Number(days) }),
    onSuccess: (c) => { toast.success('Credit terms saved'); void qc.invalidateQueries({ queryKey: ['customers'] }); onSaved(c); },
    onError: (e) => setError(errorMessage(e)),
  });
  if (!can(P.customersCredit)) {
    return <div><div className="section-title">Credit</div>{customer.credit_enabled ? `Can buy on account up to ${money(customer.credit_limit)}, ${customer.payment_terms_days} days to pay.` : 'Cash customer (no account).'}</div>;
  }
  return (
    <div className="card card-pad stack" style={{ boxShadow: 'none' }} aria-label="Credit terms">
      <div className="section-title">Credit terms</div>
      {error && <Alert>{error}</Alert>}
      <CheckField label="Allow this customer to buy on account" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      <div className="form-grid">
        <TextField label="Credit limit" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} disabled={!enabled} />
        <TextField label="Days to pay" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} disabled={!enabled} />
      </div>
      <div><Button loading={m.isPending} onClick={() => {
        setError(null);
        if (!isDecimalString(limit, 4)) return setError('Enter a credit limit such as 500.');
        if (!/^\d{1,3}$/.test(days)) return setError('Days to pay must be a whole number (0–365).');
        m.mutate();
      }}>Save credit terms</Button></div>
    </div>
  );
}

/** Unpaid customer sales past their due date (sale date + the customer's payment terms). */
function OverdueCard() {
  const api = useApi();
  const money = useMoney();
  const q = useQuery({ queryKey: ['overdue-invoices', 'list'], queryFn: () => api.customers.overdue(50) });
  if (!q.data || q.data.count === 0) return null;
  return (
    <section className="card" style={{ marginBottom: 16 }} aria-label="Overdue invoices">
      <div className="card-pad spread" style={{ paddingBottom: 0 }}>
        <strong>Overdue invoices</strong>
        <span><Badge tone="danger">{q.data.count} overdue · {money(q.data.total)}</Badge></span>
      </div>
      <DataTable caption="Overdue invoices" rows={q.data.items} rowKey={(o) => o.sale_id}
        columns={[
          { key: 'c', header: 'Customer', render: (o) => <strong>{o.customer_name}</strong> },
          { key: 'n', header: 'Invoice', render: (o) => `#${o.sale_number}` },
          { key: 'd', header: 'Due', render: (o) => fmtDate(o.due_date) },
          { key: 'l', header: 'Late', render: (o) => `${o.days_overdue} day${o.days_overdue === 1 ? '' : 's'}` },
          { key: 'o', header: 'Unpaid', align: 'right', render: (o) => money(o.outstanding_amount) },
          { key: 'i', header: '', render: (o) => <InvoiceButton sale={{ id: o.sale_id, status: 'completed' }} /> },
        ]} />
      {q.data.count > q.data.items.length && <div className="card-pad muted">Showing the oldest {q.data.items.length}.</div>}
    </section>
  );
}
