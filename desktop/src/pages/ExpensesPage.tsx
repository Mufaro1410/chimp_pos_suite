import { P, d, isDecimalString, uuid, type Expense, type ExpenseMethod } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDate, fmtDateTime, useMoney } from '../lib/hooks';
import { monthStart, payLabel, today } from '../lib/labels';
import { useApi, useAuth, useOffline } from '../lib/session';
import { useOpenSession, useTill } from '../lib/till';
import { Alert, Badge, Button, Card, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SelectField, Stat, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';

const METHODS: ExpenseMethod[] = ['cash', 'cash_office', 'bank_transfer', 'card', 'mobile_money', 'other'];
const COMMON = ['Rent', 'Electricity', 'Water', 'Wages', 'Transport', 'Airtime & data', 'Repairs', 'Cleaning', 'Stationery', 'Bank charges'];

export function ExpensesPage() {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [status, setStatus] = useState('posted');
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<Expense | null>(null);
  const range = from && to && from <= to;
  // offline (desktop app): expenses can still be recorded; they wait on this computer
  const off = useOffline();
  const offline = off.capable && !off.online;
  const waiting = off.outbox.filter((o) => o.op_type === 'expense.create' && o.status !== 'done');
  const summary = useQuery({ queryKey: ['expense-summary', from, to], enabled: !!range, queryFn: () => api.expenses.summary({ from, to }) });
  const q = useQuery({
    queryKey: ['expenses', { from, to, status, page }],
    enabled: !!range,
    queryFn: ({ signal }) => api.expenses.page({ from, to, status: status || undefined, page, pageSize: 25, signal }),
    placeholderData: keepPreviousData,
  });
  const top = summary.data?.by_category[0];
  return (
    <>
      <PageHeader title="Expenses" subtitle="Rent, wages, utilities and other running costs. Cash expenses come out of the till."
        actions={can(P.expensesManage) && <Button variant="primary" onClick={() => setCreating(true)}>Record expense</Button>} />
      <div className="filters">
        <TextField label="From" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} />
        <TextField label="To" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} />
        <SelectField label="Show" value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
          <option value="posted">Recorded</option><option value="voided">Voided</option><option value="">All</option>
        </SelectField>
      </div>
      {!range && <Alert>“From” must be on or before “To”.</Alert>}
      <div className="stack">
        {offline && <Alert tone="info">Offline: the list below needs the connection, but you can still record expenses. They are saved on this computer and sent when the connection is back.</Alert>}
        {waiting.length > 0 && (
          <Card title="Waiting to be sent from this computer">
            <DataTable caption="Expenses waiting to be sent" rows={waiting} rowKey={(o) => o.client_op_id}
              columns={[
                { key: 'd', header: 'Recorded', render: (o) => fmtDateTime(o.client_created_at ?? '') },
                { key: 'c', header: 'Category', render: (o) => String((o.payload as { category?: string }).category ?? '') },
                { key: 'x', header: 'Description', render: (o) => String((o.payload as { description?: string }).description ?? '') },
                { key: 'm', header: 'Paid by', render: (o) => payLabel(String((o.payload as { payment_method?: string }).payment_method ?? '')) },
                { key: 's', header: '', render: (o) => (o.status === 'rejected' ? <Badge tone="danger">Refused: {o.error?.message}</Badge> : <Badge tone="warn">Waiting</Badge>) },
                { key: 'a', header: 'Amount', align: 'right', render: (o) => money(o.total) },
              ]} />
          </Card>
        )}
        <div className="grid stats">
          <Stat label="Total spent" value={<span data-testid="expense-total">{summary.data ? money(summary.data.total) : '…'}</span>} sub={summary.data ? `${summary.data.count} expense${summary.data.count === 1 ? '' : 's'}` : undefined} />
          <Stat label="Biggest category" value={top ? top.category : '—'} sub={top ? money(top.total) : undefined} />
        </div>
        {(summary.data?.by_category.length ?? 0) > 1 && (
          <Card title="By category">
            <div className="stack" style={{ gap: 8 }}>
              {summary.data!.by_category.map((c) => {
                const pct = d(summary.data!.total).isZero() ? 0 : d(c.total).div(d(summary.data!.total)).times(100).toNumber();
                return (
                  <div key={c.category}>
                    <div className="spread"><span>{c.category}</span><span>{money(c.total)}</span></div>
                    <div style={{ height: 6, background: 'var(--surface-2)', borderRadius: 4 }}><div style={{ width: `${pct}%`, height: 6, background: 'var(--primary)', borderRadius: 4 }} /></div>
                  </div>
                );
              })}
            </div>
          </Card>
        )}
        <div className="card">
          {offline && q.isError ? null : q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
            <>
              <DataTable caption="Expenses" loading={q.isPending} rows={q.data?.items} rowKey={(e) => e.id} onRowClick={setOpen}
                empty={<EmptyState title="No expenses in this period" />}
                columns={[
                  { key: 'd', header: 'Date', render: (e) => fmtDate(e.expense_date) },
                  { key: 'c', header: 'Category', render: (e) => e.category },
                  { key: 'x', header: 'Description', render: (e) => e.description },
                  { key: 'm', header: 'Paid by', render: (e) => payLabel(e.payment_method) },
                  { key: 's', header: '', render: (e) => (e.status === 'voided' ? <Badge>Voided</Badge> : null) },
                  { key: 'a', header: 'Amount', align: 'right', render: (e) => <span style={{ textDecoration: e.status === 'voided' ? 'line-through' : undefined }}>{money(e.amount)}</span> },
                ]} />
              <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
            </>
          )}
        </div>
      </div>
      {creating && <ExpenseForm categories={[...new Set([...(summary.data?.by_category.map((c) => c.category) ?? []), ...COMMON])]} onClose={() => setCreating(false)} />}
      {open && <ExpenseDetail expense={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => { for (const k of ['expenses', 'expense-summary', 'session-summary', 'session-moves', 'report', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); };
}

function ExpenseForm({ categories, onClose }: { categories: string[]; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const invalidate = useInvalidate();
  const { registerId } = useTill();
  const off = useOffline();
  const offline = off.capable && !off.online;
  const { user } = useAuth();
  const session = useOpenSession(offline ? undefined : registerId);
  // offline, the till's shift as last seen online
  const sessionId = offline ? (registerId ? off.sessions[registerId] ?? null : null) : session.data?.id ?? null;
  const [f, setF] = useState({ category: '', description: '', amount: '', date: today(), method: null as ExpenseMethod | null, reference: '', notes: '' });
  // Until the user picks, the method follows the till: cash when this computer's register is open.
  const method: ExpenseMethod = f.method ?? (sessionId ? 'cash' : 'cash_office');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const body = () => ({
    category: f.category.trim(), description: f.description.trim(), amount: d(f.amount).toFixed(), expense_date: f.date,
    payment_method: method, cash_session_id: method === 'cash' ? sessionId : null, reference: f.reference.trim() || null, notes: f.notes.trim() || null,
  });
  const m = useMutation({
    mutationFn: async () => {
      if (offline) {
        if (!user) throw new Error('Not signed in.');
        await off.engine.record({
          client_op_id: key, op_type: 'expense.create', client_created_at: new Date().toISOString(), payload: body(),
          user_id: user.user_id, user_name: user.name, local_number: 'Expense', total: d(f.amount).toFixed(2), currency: '',
          status: 'pending', attempts: 0,
        });
        return 'Expense saved on this computer: it is sent when the connection is back';
      }
      await api.expenses.create({ idempotency_key: key, ...body() });
      return 'Expense recorded';
    },
    onSuccess: (msg) => { toast.success(msg); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!f.category.trim()) return setError('Choose or type a category.');
    if (!f.description.trim()) return setError('Describe the expense.');
    if (!isDecimalString(f.amount) || d(f.amount).lte(0)) return setError('Enter the amount.');
    if (method === 'cash' && !sessionId) return setError('Cash from the till needs an open cash register on this computer. For cash from the office or safe, choose “Cash (back office)”.');
    m.mutate();
  }
  return (
    <Modal title="Record expense" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>{offline ? 'Save offline' : 'Record expense'}</Button></>}>
      <div className="stack" aria-label="Expense">
        {error && <Alert>{error}</Alert>}
        {offline && <Alert tone="info">Offline: the expense is saved on this computer and sent when the connection is back.</Alert>}
        <div className="form-grid">
          <div className="field">
            <label htmlFor="exp-cat">Category</label>
            <input id="exp-cat" className="input" list="exp-cats" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} />
            <datalist id="exp-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
          <TextField label="Amount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          <TextField className="full" label="Description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
          <TextField label="Date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          <SelectField label="Paid by" value={method} onChange={(e) => setF({ ...f, method: e.target.value as ExpenseMethod })}>
            {METHODS.map((m2) => <option key={m2} value={m2}>{m2 === 'cash' ? 'Cash from the till' : payLabel(m2)}</option>)}
          </SelectField>
          <TextField label="Reference" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} hint="Receipt or invoice number" />
          <TextAreaField className="full" label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </div>
      </div>
    </Modal>
  );
}

function ExpenseDetail({ expense: e, onClose }: { expense: Expense; onClose: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const toast = useToast();
  const money = useMoney();
  const invalidate = useInvalidate();
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.expenses.void(e.id, { expected_version: e.version, reason: reason.trim() }),
    onSuccess: () => { toast.success('Expense voided'); invalidate(); onClose(); },
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Modal title={`Expense #${e.expense_number}`} onClose={onClose}
      footer={<>{e.status === 'posted' && can(P.expensesManage) && !voiding && <Button variant="danger" onClick={() => setVoiding(true)}>Void expense</Button>}
        {voiding && <Button variant="danger" loading={m.isPending} onClick={() => { setError(null); if (!reason.trim()) return setError('Give a reason.'); m.mutate(); }}>Confirm void</Button>}
        <Button onClick={onClose}>Close</Button></>}>
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        <dl className="dl">
          <dt>Date</dt><dd>{fmtDate(e.expense_date)}</dd>
          <dt>Category</dt><dd>{e.category}</dd>
          <dt>Description</dt><dd>{e.description}</dd>
          <dt>Amount</dt><dd><strong>{money(e.amount)}</strong></dd>
          <dt>Paid by</dt><dd>{payLabel(e.payment_method)}{e.cash_session_id ? ' (from the till)' : ''}</dd>
          {e.reference && <><dt>Reference</dt><dd>{e.reference}</dd></>}
          {e.notes && <><dt>Notes</dt><dd>{e.notes}</dd></>}
          <dt>Recorded</dt><dd>{fmtDateTime(e.created_at)}</dd>
          {e.status === 'voided' && <><dt>Voided</dt><dd>{fmtDateTime(e.voided_at)}: {e.void_reason}</dd></>}
        </dl>
        {voiding && (
          <>
            {e.cash_session_id && <Alert tone="info">The cash goes back into the till. This only works while that shift is still open.</Alert>}
            <TextAreaField label="Reason for voiding" value={reason} onChange={(ev) => setReason(ev.target.value)} />
          </>
        )}
      </div>
    </Modal>
  );
}
