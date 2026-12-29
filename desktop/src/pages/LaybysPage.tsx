/**
 * Lay-by: the customer chooses goods at the till and pays a deposit; the goods are put aside (taken
 * off stock) and the customer pays the rest over time. Fully paid, the goods are handed over and the
 * lay-by becomes an ordinary sale with its fiscal receipt. Cancelled, the goods go back on stock and
 * everything paid is refunded. Needs a connection (no offline lay-bys).
 */
import { P, cents, d, isDecimalString, laybySlip, payLabel, uuid, type Customer, type Layby, type LaybyMethod, type LaybyPayment, type LaybySummary, type Sale } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDate, useMoney, useShopBasics } from '../lib/hooks';
import { loadPrinter, openCashDrawer, targetOf } from '../lib/printer';
import { useApi, useAuth, useClient } from '../lib/session';
import { useOpenSession, useRegisters, useTill } from '../lib/till';
import { Alert, Badge, Button, Card, CheckField, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SearchInput, Spinner, Stat, Tabs, TextAreaField, TextField } from '../ui';
import { ReceiptView, printDocument } from '../ui/Receipt';
import { useToast } from '../ui/toast';
import { DoneDialog } from './PosPage';

type Filter = 'open' | 'overdue' | 'completed' | 'cancelled' | 'all';
const METHODS: LaybyMethod[] = ['cash', 'card', 'mobile_money', 'bank_transfer', 'other'];
export const laybyNo = (n: number) => `LB-${String(n).padStart(4, '0')}`;
const isoDay = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
const inDays = (n: number) => { const t = new Date(); t.setDate(t.getDate() + n); return isoDay(t); };
const REFRESH = ['laybys', 'layby', 'layby-totals', 'stock', 'movements', 'session-summary', 'pos-products', 'report', 'dashboard', 'sales'];

export function LaybyStatusBadge({ l }: { l: LaybySummary }) {
  if (l.status === 'completed') return <Badge tone="success">Collected · sale #{l.sale_number}</Badge>;
  if (l.status === 'cancelled') return <Badge tone="neutral">Cancelled</Badge>;
  if (l.overdue) return <Badge tone="danger">Overdue</Badge>;
  if (d(l.balance_due).lte(0)) return <Badge tone="success">Paid: ready to collect</Badge>;
  return <Badge tone="info">Open</Badge>;
}

/** The shop's rules for new lay-bys (sent with the signed-in user). */
export function useLaybyRules() {
  const shop = useShopBasics();
  return { minPercent: d(shop?.layby_min_deposit_percent ?? 10), termDays: shop?.layby_term_days ?? 90 };
}

/** This computer's cash register, if its shift is open (lay-by cash goes into it). */
function useCashTill() {
  const { can } = useAuth();
  const { registerId } = useTill();
  const registers = useRegisters(can(P.cashView));
  const register = (registers.data ?? []).find((r) => r.id === registerId && r.is_active) ?? null;
  const session = useOpenSession(register?.id);
  return { registerId: session.data ? register?.id ?? null : null, registerName: register?.name ?? null };
}

export function LaybysPage() {
  const api = useApi();
  const money = useMoney();
  const [filter, setFilter] = useState<Filter>('open');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [open, setOpen] = useState<number | null>(null);
  const totals = useQuery({ queryKey: ['layby-totals'], queryFn: () => api.laybys.totals() });
  const q = useQuery({
    queryKey: ['laybys', { filter, search, page, pageSize }],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => api.laybys.page({ status: filter === 'all' ? undefined : filter, search: search || undefined, page, pageSize, signal }),
  });
  return (
    <>
      <PageHeader title="Lay-bys" subtitle="Goods put aside for a customer who pays over time. Open a lay-by at the till: add the items and the customer, then press “Lay-by”." />
      {totals.data && (
        <div className="grid stats" style={{ marginBottom: 16 }} data-testid="layby-totals">
          <Stat label="Open lay-bys" value={totals.data.open_count} />
          <Stat label="Overdue" value={totals.data.overdue_count} tone={totals.data.overdue_count > 0 ? 'danger' : undefined} />
          <Stat label="Paid in so far" value={money(totals.data.held_amount)} sub="held for customers" />
          <Stat label="Still to come" value={money(totals.data.balance_due)} />
        </div>
      )}
      <div className="card">
        <div className="card-pad stack">
          <div className="spread wrap" style={{ gap: 12 }}>
            <Tabs<Filter> value={filter} onChange={(f) => { setFilter(f); setPage(0); }}
              tabs={[{ id: 'open', label: 'Open' }, { id: 'overdue', label: 'Overdue' }, { id: 'completed', label: 'Collected' }, { id: 'cancelled', label: 'Cancelled' }, { id: 'all', label: 'All' }]} />
            <div style={{ minWidth: 260 }}><SearchInput value={search} onChange={(v) => { setSearch(v); setPage(0); }} label="Find a lay-by" placeholder="Number, customer or phone" /></div>
          </div>
          {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
            <DataTable caption="Lay-bys" loading={q.isPending} rows={q.data?.items} rowKey={(x) => x.id} onRowClick={(x) => setOpen(x.id)}
              empty={<EmptyState title={filter === 'open' ? 'No open lay-bys' : 'No lay-bys here'}>Open one at the till: add the items and the customer, then press “Lay-by”.</EmptyState>}
              columns={[
                { key: 'n', header: 'Lay-by', render: (x) => <strong>{laybyNo(x.layby_number)}</strong> },
                { key: 'c', header: 'Customer', render: (x) => <>{x.customer_name}{x.customer_phone && <div className="muted">{x.customer_phone}</div>}</> },
                { key: 'o', header: 'Opened', render: (x) => fmtDate(x.created_at) },
                { key: 'd', header: 'Last day to pay', render: (x) => (x.due_date ? fmtDate(x.due_date) : <span className="muted">No limit</span>) },
                { key: 't', header: 'Total', align: 'right', render: (x) => money(x.total_amount) },
                { key: 'p', header: 'Paid', align: 'right', render: (x) => money(x.paid_amount) },
                { key: 'b', header: 'Still to pay', align: 'right', render: (x) => (x.status === 'open' ? <strong>{money(x.balance_due)}</strong> : <span className="muted">—</span>) },
                { key: 's', header: 'Status', render: (x) => <LaybyStatusBadge l={x} /> },
              ]} />
          )}
          {q.data && <Pager page={page} hasMore={q.data.hasMore} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(0); }} busy={q.isFetching} />}
        </div>
      </div>
      {open !== null && <LaybyView id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function LaybyView({ id, onClose }: { id: number; onClose: () => void }) {
  const api = useApi();
  const { can, user } = useAuth();
  const money = useMoney();
  const shop = useShopBasics();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['layby', id], queryFn: () => api.laybys.get(id) });
  const [mode, setMode] = useState<'pay' | 'cancel' | 'collect' | null>(null);
  const [slip, setSlip] = useState<{ layby: Layby; payment: LaybyPayment | null } | null>(null);
  const [sold, setSold] = useState<{ sale: Sale; customerName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => { for (const k of REFRESH) void qc.invalidateQueries({ queryKey: [k] }); };
  const collect = useMutation({
    mutationFn: (l: Layby) => api.laybys.collect(l.id, l.version),
    onSuccess: (r) => { refresh(); setMode(null); setSold({ sale: r.sale, customerName: r.layby.customer_name }); toast.success(`${laybyNo(r.layby.layby_number)} collected: sale #${r.sale.sale_number}`); },
    onError: (e) => { setMode(null); setError(errorMessage(e)); },
  });
  if (sold) return <DoneDialog sale={sold.sale} customerName={sold.customerName} onClose={onClose} />;
  if (slip) return <SlipDialog layby={slip.layby} payment={slip.payment} cashier={user?.name ?? null} onClose={() => setSlip(null)} />;
  const l = q.data;
  if (l && mode === 'pay') return <PayDialog layby={l} onClose={() => setMode(null)} onPaid={(x) => { refresh(); setMode(null); setSlip({ layby: x, payment: x.payments[x.payments.length - 1] ?? null }); }} />;
  if (l && mode === 'cancel') return <CancelDialog layby={l} onClose={() => setMode(null)} onCancelled={(x) => { refresh(); setMode(null); setSlip({ layby: x, payment: x.payments.find((p) => p.kind === 'refund') ?? null }); }} />;
  const paidUp = l && d(l.balance_due).lte(0);
  return (
    <Modal wide title={l ? `Lay-by ${laybyNo(l.layby_number)}` : 'Lay-by'} onClose={onClose}
      footer={l && (
        <>
          <Button onClick={() => setSlip({ layby: l, payment: null })}>Print slip</Button>
          {l.status === 'open' && can(P.salesRefund) && <Button variant="danger" onClick={() => setMode('cancel')}>Cancel and refund…</Button>}
          {l.status === 'open' && !paidUp && can(P.salesCreate) && <Button variant="primary" onClick={() => setMode('pay')}>Take a payment</Button>}
          {l.status === 'open' && paidUp && can(P.salesCreate) && <Button variant="primary" loading={collect.isPending} onClick={() => setMode('collect')}>Hand over the goods</Button>}
        </>
      )}>
      {q.isPending ? <Spinner /> : q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : l && (
        <div className="stack" data-testid="layby-view">
          {error && <Alert>{error}</Alert>}
          {mode === 'collect' && (
            <Alert tone="info">
              <div className="stack">
                <span>{l.customer_name} has paid {money(l.total_amount)} in full. Handing over makes the sale and its receipt{shop?.vat_registered ? ' (tax invoice)' : ''}; the goods are already off stock.</span>
                <div className="row"><Button onClick={() => setMode(null)}>Not yet</Button><Button variant="primary" loading={collect.isPending} onClick={() => collect.mutate(l)}>Hand over and print receipt</Button></div>
              </div>
            </Alert>
          )}
          <div className="spread wrap">
            <div>
              <div style={{ fontSize: 18, fontWeight: 600 }}>{l.customer_name}</div>
              <div className="muted">{l.customer_phone ?? 'No phone number'} · {l.location_name}</div>
            </div>
            <LaybyStatusBadge l={l} />
          </div>
          <div className="grid stats">
            <Stat label="Total" value={money(l.total_amount)} />
            <Stat label="Paid" value={money(l.paid_amount)} />
            <Stat label="Still to pay" value={l.status === 'open' ? money(l.balance_due) : '—'} tone={l.overdue ? 'danger' : undefined} />
            <Stat label="Last day to pay" value={l.due_date ? fmtDate(l.due_date) : 'No limit'} sub={l.overdue ? 'Overdue' : undefined} tone={l.overdue ? 'danger' : undefined} />
          </div>
          {l.status === 'cancelled' && <Alert tone="info">Cancelled {fmtDate(l.cancelled_at)}: {l.cancel_reason}. Everything paid was refunded and the goods went back on stock.</Alert>}
          {l.status === 'completed' && <Alert tone="success">Collected {fmtDate(l.completed_at)} as sale #{l.sale_number}.</Alert>}
          <DataTable caption="Items put aside" rows={l.items} rowKey={(i) => i.id}
            columns={[
              { key: 'n', header: 'Item', render: (i) => <>{i.product_name}{i.variant_name && !/^(default|each)$/i.test(i.variant_name) && <span className="muted"> ({i.variant_name})</span>}</> },
              { key: 'q', header: 'Qty', align: 'right', render: (i) => `${d(i.quantity).toFixed()} ${i.unit_code}` },
              { key: 'p', header: 'Price', align: 'right', render: (i) => money(i.unit_price) },
              { key: 'x', header: 'Discount', align: 'right', render: (i) => (d(i.discount_amount).gt(0) ? money(i.discount_amount) : '') },
              { key: 't', header: 'Amount', align: 'right', render: (i) => money(i.line_total) },
            ]} />
          <DataTable caption="Payments" rows={l.payments} rowKey={(p) => p.id}
            columns={[
              { key: 'd', header: 'Date', render: (p) => fmtDate(p.created_at) },
              { key: 'k', header: '', render: (p) => (p.kind === 'refund' ? <Badge tone="warn">Refund</Badge> : null) },
              { key: 'm', header: 'Method', render: (p) => <>{payLabel(p.payment_method)}{p.reference && <span className="muted"> · {p.reference}</span>}</> },
              { key: 'b', header: 'Taken by', render: (p) => p.received_by_name ?? '' },
              { key: 'a', header: 'Amount', align: 'right', render: (p) => (p.kind === 'refund' ? `−${money(p.amount)}` : money(p.amount)) },
              { key: 's', header: '', render: (p) => <Button small onClick={() => setSlip({ layby: l, payment: p })}>Slip</Button> },
            ]} />
          {l.notes && <div><strong>Notes</strong><div className="muted">{l.notes}</div></div>}
        </div>
      )}
    </Modal>
  );
}

/** Method buttons, amount and cash given / reference, as at the till. */
function MoneyFields({ method, setMethod, amount, setAmount, tendered, setTendered, reference, setReference, registerName, cashOk, label = 'Amount' }: {
  method: LaybyMethod; setMethod: (m: LaybyMethod) => void; amount: string; setAmount: (v: string) => void; tendered: string; setTendered: (v: string) => void;
  reference: string; setReference: (v: string) => void; registerName: string | null; cashOk: boolean; label?: string;
}) {
  return (
    <>
      <div className="pay-methods" role="group" aria-label="Payment method">
        {METHODS.map((m) => <Button key={m} aria-pressed={method === m} onClick={() => setMethod(m)}>{payLabel(m)}</Button>)}
      </div>
      {method === 'cash' && !cashOk && <Alert>{registerName ? `${registerName} is closed: open its shift on the Cash registers page to take cash.` : 'Choose and open a cash register on this computer (Cash registers page) to take cash.'}</Alert>}
      <div className="form-grid">
        <TextField label={label} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {method === 'cash'
          ? <TextField label="Cash given" inputMode="decimal" placeholder={amount} value={tendered} onChange={(e) => setTendered(e.target.value)} />
          : <TextField label="Reference" placeholder="Approval / transaction code" value={reference} onChange={(e) => setReference(e.target.value)} />}
      </div>
    </>
  );
}

function checkMoney(amount: string, tendered: string, method: LaybyMethod, cashOk: boolean, max: string): string | null {
  if (!isDecimalString(amount, 2) || d(amount).lte(0)) return 'Enter the amount in dollars and cents.';
  if (d(amount).gt(d(max))) return `That is more than the ${max} still owed.`;
  if (method === 'cash') {
    if (!cashOk) return 'Open the cash register’s shift first, or choose another method.';
    if (tendered && (!isDecimalString(tendered, 2) || d(tendered).lt(d(amount)))) return 'The cash given cannot be less than the amount.';
  }
  return null;
}

function PayDialog({ layby, onClose, onPaid }: { layby: Layby; onClose: () => void; onPaid: (l: Layby) => void }) {
  const api = useApi();
  const money = useMoney();
  const till = useCashTill();
  const [method, setMethod] = useState<LaybyMethod>(till.registerId ? 'cash' : 'mobile_money');
  const [amount, setAmount] = useState(d(layby.balance_due).toFixed(2));
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(() => uuid());
  const pay = useMutation({
    mutationFn: () => api.laybys.pay(layby.id, {
      payment_method: method, amount: d(amount).toFixed(2), tendered_amount: method === 'cash' && tendered ? d(tendered).toFixed(2) : null,
      reference: method === 'cash' ? null : reference.trim() || null, register_id: method === 'cash' ? till.registerId : null, idempotency_key: key,
    }),
    onSuccess: (l) => {
      onPaid(l);
      const printer = loadPrinter();
      if (method === 'cash' && targetOf(printer) && printer.openDrawer && !printer.autoPrint) void openCashDrawer().catch(() => undefined);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const change = method === 'cash' && isDecimalString(tendered, 2) && isDecimalString(amount, 2) ? d(tendered).minus(d(amount)) : d(0);
  function submit() {
    const msg = checkMoney(amount, tendered, method, !!till.registerId, d(layby.balance_due).toFixed(2));
    if (msg) return setError(msg);
    setError(null);
    pay.mutate();
  }
  return (
    <Modal title={`Payment on ${laybyNo(layby.layby_number)}`} onClose={onClose}
      footer={<><Button onClick={onClose} disabled={pay.isPending}>Back</Button><Button variant="primary" loading={pay.isPending} onClick={submit}>Take payment</Button></>}>
      <div className="stack" aria-label="Lay-by payment">
        <div className="muted">{layby.customer_name} · still to pay <strong>{money(layby.balance_due)}</strong></div>
        {error && <Alert>{error}</Alert>}
        <MoneyFields method={method} setMethod={setMethod} amount={amount} setAmount={setAmount} tendered={tendered} setTendered={setTendered}
          reference={reference} setReference={setReference} registerName={till.registerName} cashOk={!!till.registerId} />
        {change.gt(0) && <div className="spread"><span className="grand">Change</span><span className="grand" style={{ color: 'var(--success)' }} data-testid="layby-change">{money(change.toFixed())}</span></div>}
      </div>
    </Modal>
  );
}

function CancelDialog({ layby, onClose, onCancelled }: { layby: Layby; onClose: () => void; onCancelled: (l: Layby) => void }) {
  const api = useApi();
  const money = useMoney();
  const till = useCashTill();
  const [method, setMethod] = useState<LaybyMethod>(till.registerId ? 'cash' : 'mobile_money');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(() => uuid());
  const paid = d(layby.paid_amount);
  const cancel = useMutation({
    mutationFn: () => api.laybys.cancel(layby.id, {
      expected_version: layby.version, reason: reason.trim(), refund_method: method, reference: method === 'cash' ? null : reference.trim() || null,
      register_id: method === 'cash' ? till.registerId : null, idempotency_key: key,
    }),
    onSuccess: onCancelled,
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    if (!reason.trim()) return setError('Say why the lay-by is cancelled.');
    if (paid.gt(0) && method === 'cash' && !till.registerId) return setError('Open the cash register’s shift first, or refund another way.');
    setError(null);
    cancel.mutate();
  }
  return (
    <Modal title={`Cancel ${laybyNo(layby.layby_number)}`} onClose={onClose}
      footer={<><Button onClick={onClose} disabled={cancel.isPending}>Keep the lay-by</Button><Button variant="danger" loading={cancel.isPending} onClick={submit}>{paid.gt(0) ? `Cancel and refund ${money(paid.toFixed())}` : 'Cancel the lay-by'}</Button></>}>
      <div className="stack" aria-label="Cancel lay-by">
        <p style={{ margin: 0 }}>The goods go back on stock and {layby.customer_name} gets back everything paid: <strong>{money(paid.toFixed())}</strong>.</p>
        {error && <Alert>{error}</Alert>}
        {paid.gt(0) && (
          <>
            <div className="pay-methods" role="group" aria-label="Refund method">
              {METHODS.map((m) => <Button key={m} aria-pressed={method === m} onClick={() => setMethod(m)}>{payLabel(m)}</Button>)}
            </div>
            {method === 'cash' && !till.registerId && <Alert>{till.registerName ? `${till.registerName} is closed: open its shift to refund cash.` : 'Choose and open a cash register on this computer to refund cash.'}</Alert>}
            {method !== 'cash' && <TextField label="Reference" placeholder="Transaction code" value={reference} onChange={(e) => setReference(e.target.value)} />}
          </>
        )}
        <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
      </div>
    </Modal>
  );
}

/** The slip after opening a lay-by, after a payment or a refund: shown, and printed by itself when the receipt printer is set to. */
export function SlipDialog({ layby, payment, cashier, onClose, autoPrint }: { layby: Layby; payment: LaybyPayment | null; cashier: string | null; onClose: () => void; autoPrint?: boolean }) {
  const shop = useShopBasics();
  const money = useMoney();
  const toast = useToast();
  const doc = laybySlip(layby, { name: shop?.name ?? '', currency: shop?.default_currency ?? 'USD', locale: shop?.locale?.replace('_', '-') }, { cashier, payment });
  const cash = payment?.payment_method === 'cash';
  const print = (drawer: boolean) => printDocument(doc, { drawer }).catch((e) => toast.error(errorMessage(e)));
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current || !payment) return;
    handled.current = true;
    const printer = loadPrinter();
    if (!targetOf(printer)) return;
    if (printer.autoPrint || autoPrint) void print(cash);
    else if (cash && printer.openDrawer) openCashDrawer().catch((e) => toast.error(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Modal title={`Lay-by ${laybyNo(layby.layby_number)}`} onClose={onClose}
      footer={<><Button onClick={() => void print(false)}>Print slip</Button><Button variant="primary" onClick={onClose}>Done</Button></>}>
      <div className="stack">
        {payment && d(payment.change_given).gt(0) && (
          <div className="center" style={{ textAlign: 'center' }}>
            <div className="muted">Change due</div>
            <div className="change-due" data-testid="change-due">{money(payment.change_given)}</div>
          </div>
        )}
        <ReceiptView doc={doc} />
      </div>
    </Modal>
  );
}

/** From the till: the cart becomes a lay-by with its deposit. */
export function NewLaybyDialog({ lines, customer, locationId, registerId, registerName, total, onClose, onCreated, onPickCustomer }: {
  lines: { variant_id: number; quantity: string; unit_price: string; discount_amount: string | null }[];
  customer: Customer | null; locationId: number | null; registerId: number | null; registerName: string | null; total: string;
  onClose: () => void; onCreated: (l: Layby) => void; onPickCustomer: () => void;
}) {
  const api = useApi();
  const money = useMoney();
  const rules = useLaybyRules();
  const [method, setMethod] = useState<LaybyMethod>(registerId ? 'cash' : 'mobile_money');
  const minimum = d(total).times(rules.minPercent).div(100).toDecimalPlaces(2, 0);
  const [amount, setAmount] = useState(minimum.toFixed(2));
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [noLimit, setNoLimit] = useState(rules.termDays === 0);
  const [due, setDue] = useState(inDays(rules.termDays || 90));
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(() => uuid());
  const create = useMutation({
    mutationFn: () => api.laybys.create({
      location_id: locationId!, customer_id: customer!.id, due_date: noLimit ? null : due, no_due_date: noLimit, notes: notes.trim() || null, items: lines,
      deposit: {
        payment_method: method, amount: d(amount).toFixed(2), tendered_amount: method === 'cash' && tendered ? d(tendered).toFixed(2) : null,
        reference: method === 'cash' ? null : reference.trim() || null, register_id: method === 'cash' ? registerId : null, idempotency_key: key,
      },
    }),
    onSuccess: onCreated,
    onError: (e) => setError(errorMessage(e)),
  });
  const change = method === 'cash' && isDecimalString(tendered, 2) && isDecimalString(amount, 2) ? d(tendered).minus(d(amount)) : d(0);
  function submit() {
    if (!customer) return setError('Choose the customer the lay-by is for.');
    if (!locationId) return setError('No branch is set up.');
    const msg = checkMoney(amount, tendered, method, !!registerId, d(total).toFixed(2));
    if (msg) return setError(msg);
    if (d(amount).lt(minimum)) return setError(`The deposit must be at least ${money(minimum.toFixed())} (${rules.minPercent.toFixed()}% of ${money(total)}).`);
    if (d(amount).gte(cents(d(total)))) return setError('That pays it all: charge it as a normal sale instead.');
    if (!noLimit && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return setError('Choose the last day to pay.');
    setError(null);
    create.mutate();
  }
  return (
    <Modal title="Lay-by" onClose={onClose}
      footer={<><Button onClick={onClose} disabled={create.isPending}>Back</Button><Button variant="primary" loading={create.isPending} onClick={submit}>Open lay-by</Button></>}>
      <div className="stack" aria-label="New lay-by">
        <p style={{ margin: 0 }} className="muted">The goods are put aside (taken off stock) until they are paid off. The receipt{' '}is given when the customer collects them.</p>
        {error && <Alert>{error}</Alert>}
        <div className="spread">
          <div><div className="muted">Customer</div><strong data-testid="layby-customer">{customer ? `${customer.name}${customer.phone ? ` · ${customer.phone}` : ''}` : 'None chosen'}</strong></div>
          <Button small onClick={onPickCustomer}>{customer ? 'Change' : 'Choose customer'}</Button>
        </div>
        <div className="totals">
          <span>Total</span><span className="right" data-testid="layby-total">{money(total)}</span>
          <span>Minimum deposit ({rules.minPercent.toFixed()}%)</span><span className="right">{money(minimum.toFixed())}</span>
        </div>
        <strong>Deposit</strong>
        <MoneyFields method={method} setMethod={setMethod} amount={amount} setAmount={setAmount} tendered={tendered} setTendered={setTendered}
          reference={reference} setReference={setReference} registerName={registerName} cashOk={!!registerId} label="Deposit" />
        {change.gt(0) && <div className="spread"><span className="grand">Change</span><span className="grand" style={{ color: 'var(--success)' }}>{money(change.toFixed())}</span></div>}
        {isDecimalString(amount, 2) && d(amount).lt(d(total)) && <div className="muted">Still to pay after the deposit: <strong>{money(d(total).minus(d(amount)).toFixed())}</strong></div>}
        <div className="form-grid">
          <TextField label="Last day to pay" type="date" value={due} disabled={noLimit} onChange={(e) => setDue(e.target.value)} />
          <div style={{ alignSelf: 'end' }}><CheckField label="No time limit" checked={noLimit} onChange={(e) => setNoLimit(e.target.checked)} /></div>
        </div>
        <TextAreaField label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
      </div>
    </Modal>
  );
}

/** Settings → Lay-by: the minimum deposit and the time to pay for new lay-bys. */
export function LaybyRulesCard() {
  const api = useApi();
  const { can } = useAuth();
  const { auth } = useClient();
  const toast = useToast();
  const rules = useLaybyRules();
  const [pct, setPct] = useState(rules.minPercent.toFixed());
  const [days, setDays] = useState(String(rules.termDays));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api.laybys.saveSettings({ min_deposit_percent: d(pct).toFixed(), term_days: Number(days) }),
    onSuccess: async () => { toast.success('Lay-by rules saved'); await auth.reloadUser().catch(() => undefined); },
    onError: (e) => setError(errorMessage(e)),
  });
  const mayEdit = can(P.settingsManage);
  function submit() {
    if (!isDecimalString(pct, 2) || d(pct).gt(100)) return setError('The minimum deposit is a percentage from 0 to 100.');
    if (!/^\d+$/.test(days) || Number(days) > 3650) return setError('Days to pay: a whole number (0 = no time limit).');
    setError(null);
    save.mutate();
  }
  return (
    <Card title="Lay-by">
      <div className="stack" aria-label="Lay-by rules">
        {error && <Alert>{error}</Alert>}
        <div className="form-grid">
          <TextField label="Minimum deposit (%)" inputMode="decimal" value={pct} disabled={!mayEdit} onChange={(e) => setPct(e.target.value)} />
          <TextField label="Days to pay" inputMode="numeric" value={days} disabled={!mayEdit} onChange={(e) => setDays(e.target.value)} hint="0 = no time limit" />
        </div>
        <p className="muted" style={{ margin: 0 }}>
          For new lay-bys. The goods come off stock when the lay-by opens; the customer collects them when it is paid off. Cancelling refunds everything paid.
        </p>
        {mayEdit && <div><Button loading={save.isPending} onClick={submit}>Save</Button></div>}
      </div>
    </Card>
  );
}
