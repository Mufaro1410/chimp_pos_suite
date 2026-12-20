/* Shared account screens for customers (receivables) and suppliers (payables). */
import { P, d, isDecimalString, uuid, type OutstandingSale, type AccountMethod, type StatementLine } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDate, fmtDateTime, useMoney } from '../lib/hooks';
import { STATEMENT_LABEL, payLabel, today } from '../lib/labels';
import { InvoiceButton } from './Invoice';
import { useApi, useAuth } from '../lib/session';
import { useOpenSession, useTill } from '../lib/till';
import { Alert, Badge, Button, DataTable, EmptyState, ErrorBox, Modal, Pager, SelectField, Stat, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';

export type PartyKind = 'customer' | 'supplier';

const perms = (k: PartyKind) => k === 'customer'
  ? { pay: P.customersPayment, credit: P.customersCredit }
  : { pay: P.suppliersPayment, credit: P.suppliersInvoice };

export const docWord = (k: PartyKind) => (k === 'customer' ? 'sale' : 'invoice');

function useParty(kind: PartyKind) {
  const api = useApi();
  return kind === 'customer' ? api.customers : api.suppliers;
}

export function usePartyInvalidate() {
  const qc = useQueryClient();
  return () => { for (const k of ['party-account', 'party-outstanding', 'party-statement', 'party-invoices', 'session-summary', 'customer-account', 'report', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); };
}

/** Balance, outstanding documents, statement and the money actions for one customer or supplier. */
export function PartyAccount({ kind, id, name }: { kind: PartyKind; id: number; name: string }) {
  const party = useParty(kind);
  const { can } = useAuth();
  const money = useMoney();
  const p = perms(kind);
  const account = useQuery({ queryKey: ['party-account', kind, id], queryFn: () => party.account(id), staleTime: 0 });
  const outstanding = useQuery({ queryKey: ['party-outstanding', kind, id], queryFn: () => party.outstanding(id, { pageSize: 100 }), staleTime: 0 });
  const [dialog, setDialog] = useState<'pay' | 'apply' | 'credit' | { reversePayment: number } | { reverseCredit: number; amount: string } | null>(null);
  const bal = account.data ? d(account.data.balance) : null;
  const owing = kind === 'customer' ? 'Owes you' : 'You owe';
  const unapplied = d(account.data?.unapplied_amount ?? 0);
  const looseCredit = d(account.data?.credit_not_on_sales ?? 0);

  return (
    <div className="stack">
      {account.isError ? <ErrorBox message={errorMessage(account.error)} onRetry={() => account.refetch()} /> : (
        <div className="grid stats">
          <Stat label={bal && bal.isNegative() ? 'In credit' : owing} value={<span data-testid="party-balance">{bal ? money(bal.abs().toFixed()) : '…'}</span>} tone={bal && bal.gt(0) ? 'warn' : undefined} />
          <Stat label={`Unpaid ${docWord(kind)}s`} value={outstanding.data?.items.length ?? '…'} />
          {unapplied.gt(0) && <Stat label="Received, not applied" value={<span data-testid="party-unapplied">{money(unapplied.toFixed())}</span>} />}
        </div>
      )}
      {unapplied.gt(0) && (
        <Alert tone="info">
          {money(unapplied.toFixed())} received from {name} is not applied to any sale yet, so the unpaid sales below add up to more than they owe.
          {can(p.pay) && (outstanding.data?.items.length ?? 0) > 0 && <> <Button small onClick={() => setDialog('apply')}>Apply to sales</Button></>}
        </Alert>
      )}
      {looseCredit.gt(0) && (
        <Alert tone="info">{money(looseCredit.toFixed())} of credit notes were given on the account rather than against a sale. They reduce what {name} owes but are not shown against the sales below.</Alert>
      )}
      <div className="row wrap">
        {can(p.pay) && <Button variant="primary" onClick={() => setDialog('pay')}>{kind === 'customer' ? 'Receive payment' : 'Pay supplier'}</Button>}
        {can(p.credit) && <Button onClick={() => setDialog('credit')}>Credit note</Button>}
      </div>
      <div>
        <div className="section-title">Unpaid {docWord(kind)}s</div>
        <DataTable caption={`Unpaid ${docWord(kind)}s`} loading={outstanding.isPending} rows={outstanding.data?.items} rowKey={(o) => o.id}
          empty={<EmptyState title="Nothing outstanding" />}
          columns={[
            { key: 'n', header: kind === 'customer' ? 'Sale' : 'Invoice', render: (o) => (kind === 'customer' ? `#${o.document_number}` : o.document_number) },
            { key: 'd', header: 'Date', render: (o) => fmtDate(o.document_date) },
            { key: 't', header: 'Total', align: 'right', render: (o) => money(o.total_amount) },
            { key: 'p', header: 'Paid / credited', align: 'right', render: (o) => money(d(o.allocated_amount).plus(d(o.credited_amount)).toFixed()) },
            { key: 'o', header: 'Outstanding', align: 'right', render: (o) => <strong>{money(o.outstanding_amount)}</strong> },
            { key: 'due', header: 'Due', render: (o) => (o.due_date ? <>{fmtDate(o.due_date)} {o.due_date < today() && <Badge tone="danger">Overdue</Badge>}</> : '—') },
            ...(kind === 'customer' ? [{ key: 'inv', header: '', render: (o: OutstandingSale) => <InvoiceButton sale={{ id: o.id, status: 'completed' }} /> }] : []),
          ]} />
      </div>
      <Statement kind={kind} id={id} onReversePayment={can(p.pay) ? (pid) => setDialog({ reversePayment: pid }) : undefined}
        onReverseCredit={can(p.credit) ? (cid, amt) => setDialog({ reverseCredit: cid, amount: amt }) : undefined} />
      {dialog === 'pay' && <PaymentDialog kind={kind} id={id} name={name} owes={account.data?.balance} unapplied={unapplied.toFixed()} outstanding={outstanding.data?.items ?? []} onClose={() => setDialog(null)} onApply={() => setDialog('apply')} />}
      {dialog === 'apply' && <ApplyDialog id={id} name={name} unapplied={unapplied.toFixed()} outstanding={outstanding.data?.items ?? []} onClose={() => setDialog(null)} />}
      {dialog === 'credit' && <CreditNoteDialog kind={kind} id={id} name={name} outstanding={outstanding.data?.items ?? []} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'reversePayment' in dialog && <ReversePaymentDialog kind={kind} paymentId={dialog.reversePayment} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'reverseCredit' in dialog && <ReverseCreditDialog kind={kind} noteId={dialog.reverseCredit} initial={dialog.amount} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Statement({ kind, id, onReversePayment, onReverseCredit }: { kind: PartyKind; id: number; onReversePayment?: (id: number) => void; onReverseCredit?: (id: number, amount: string) => void }) {
  const party = useParty(kind);
  const money = useMoney();
  const [page, setPage] = useState(0);
  const q = useQuery({
    queryKey: ['party-statement', kind, id, page],
    queryFn: ({ signal }) => party.statement(id, { page, pageSize: 20, signal }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const isPayment = (l: StatementLine) => l.event_type === 'account_receipt' || l.event_type === 'supplier_payment';
  return (
    <div>
      <div className="section-title">Statement</div>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <>
          <DataTable caption="Statement" loading={q.isPending} rows={q.data?.items} rowKey={(l) => `${l.event_type}-${l.document_id}-${l.event_at}`}
            empty={<EmptyState title="No activity yet" />}
            columns={[
              { key: 't', header: 'When', render: (l) => <span className="nowrap">{fmtDateTime(l.event_at)}</span> },
              { key: 'e', header: 'What', render: (l) => STATEMENT_LABEL[l.event_type] ?? l.event_type },
              { key: 'r', header: 'Reference', render: (l) => l.reference ?? '' },
              { key: 'c', header: 'Change', align: 'right', render: (l) => <span style={{ color: d(l.balance_delta).isNegative() ? 'var(--success)' : undefined }}>{d(l.balance_delta).gt(0) ? '+' : ''}{money(l.balance_delta)}</span> },
              { key: 'b', header: 'Balance', align: 'right', render: (l) => money(l.balance_after) },
              { key: 'x', header: '', render: (l) => (
                isPayment(l) && onReversePayment ? <Button small variant="ghost" onClick={() => onReversePayment(l.document_id)}>Reverse</Button>
                  : l.event_type === 'credit_note' && onReverseCredit ? <Button small variant="ghost" onClick={() => onReverseCredit(l.document_id, d(l.balance_delta).abs().toFixed())}>Reverse</Button>
                  : null
              ) },
            ]} />
          <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
        </>
      )}
    </div>
  );
}

const METHODS: AccountMethod[] = ['cash', 'cash_office', 'bank_transfer', 'card', 'mobile_money', 'other'];
const methodLabel = (m: AccountMethod) => (m === 'cash' ? 'Cash (till)' : m === 'other' ? 'Other (cheque…)' : payLabel(m));

function useCashSession() {
  const { registerId } = useTill();
  const s = useOpenSession(registerId);
  return s.data?.id ?? null;
}

/** Spreads an amount over the oldest unpaid documents first. */
function autoAllocate(amount: string, docs: OutstandingSale[]): Record<number, string> {
  let left = isDecimalString(amount) ? d(amount) : d(0);
  const out: Record<number, string> = {};
  for (const doc of [...docs].sort((a, b) => a.document_date.localeCompare(b.document_date) || a.id - b.id)) {
    if (left.lte(0)) break;
    const take = d(doc.outstanding_amount).lt(left) ? d(doc.outstanding_amount) : left;
    if (take.gt(0)) out[doc.id] = take.toFixed();
    left = left.minus(take);
  }
  return out;
}

/** Money already received from a customer, applied to their unpaid sales (oldest first by default). */
function ApplyDialog({ id, name, unapplied, outstanding, onClose }: { id: number; name: string; unapplied: string; outstanding: OutstandingSale[]; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const money = useMoney();
  const invalidate = usePartyInvalidate();
  const owed = outstanding.reduce((a, o) => a.plus(d(o.outstanding_amount)), d(0));
  const start = d(unapplied).lt(owed) ? d(unapplied) : owed;
  const [alloc, setAlloc] = useState<Record<number, string>>(() => autoAllocate(start.toFixed(), outstanding));
  const [error, setError] = useState<string | null>(null);
  const allocated = Object.values(alloc).reduce((a, v) => a.plus(isDecimalString(v) ? d(v) : 0), d(0));
  const m = useMutation({
    mutationFn: () => api.customers.applyPayments(id, {
      unapplied_amount: unapplied,
      allocations: Object.entries(alloc).filter(([, v]) => v && d(v).gt(0)).map(([doc, v]) => ({ document_id: Number(doc), amount: d(v).toFixed() })),
    }),
    onSuccess: (r) => { toast.success(`${money(r.applied_amount)} applied to ${name}’s sales`); invalidate(); onClose(); },
    onError: (e) => { setError(errorMessage(e)); invalidate(); },
  });
  function submit() {
    setError(null);
    for (const o of outstanding) {
      const v = alloc[o.id];
      if (v && (!isDecimalString(v) || d(v).gt(d(o.outstanding_amount)))) return setError(`At most ${money(o.outstanding_amount)} can go to sale ${o.document_number}.`);
    }
    if (allocated.lte(0)) return setError('Enter how much goes to each sale.');
    if (allocated.gt(d(unapplied))) return setError(`Only ${money(unapplied)} is not applied yet.`);
    m.mutate();
  }
  return (
    <Modal title={`Apply money received from ${name}`} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Apply {money(allocated.toFixed())}</Button></>}>
      <div className="stack" aria-label="Apply payments">
        {error && <Alert>{error}</Alert>}
        <div className="muted">{money(unapplied)} was received earlier but not applied to a sale. No new money is taken: this only records which sales it paid. The oldest sales come first; change the amounts if the customer said otherwise.</div>
        <DataTable caption="Apply to" rows={outstanding} rowKey={(o) => o.id} columns={[
          { key: 'n', header: 'Sale', render: (o) => o.document_number },
          { key: 'd', header: 'Date', render: (o) => fmtDate(o.document_date) },
          { key: 'o', header: 'Outstanding', align: 'right', render: (o) => money(o.outstanding_amount) },
          { key: 'a', header: 'Apply', render: (o) => <input className="input money-input" aria-label={`Apply to ${o.document_number}`} inputMode="decimal" value={alloc[o.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [o.id]: e.target.value })} /> },
        ]} />
        <div className="muted">Applying {money(allocated.toFixed())}{d(unapplied).gt(allocated) ? `; ${money(d(unapplied).minus(allocated).toFixed())} stays on the account as credit` : ''}.</div>
      </div>
    </Modal>
  );
}

function PaymentDialog({ kind, id, name, owes, unapplied, outstanding, onClose, onApply }: { kind: PartyKind; id: number; name: string; owes?: string; unapplied: string; outstanding: OutstandingSale[]; onClose: () => void; onApply: () => void }) {
  const party = useParty(kind);
  const toast = useToast();
  const money = useMoney();
  const invalidate = usePartyInvalidate();
  const session = useCashSession();
  const unpaidTotal = outstanding.reduce((a, o) => a.plus(d(o.outstanding_amount)), d(0));
  // Start at what they really owe: the unpaid sales can add up to more when earlier money is not applied.
  const total = owes !== undefined && d(owes).lt(unpaidTotal) ? (d(owes).gt(0) ? d(owes) : d(0)) : unpaidTotal;
  const [amount, setAmount] = useState(total.gt(0) ? total.toFixed() : '');
  const [picked, setMethod] = useState<AccountMethod | null>(null);
  const method: AccountMethod = picked ?? (session ? 'cash' : 'cash_office');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [alloc, setAlloc] = useState<Record<number, string>>(() => autoAllocate(total.toFixed(), outstanding));
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const allocated = Object.values(alloc).reduce((a, v) => a.plus(isDecimalString(v) ? d(v) : 0), d(0));
  const m = useMutation({
    mutationFn: () => party.pay(id, {
      idempotency_key: key, amount: d(amount).toFixed(), payment_method: method, cash_session_id: method === 'cash' ? session : null,
      reference: reference.trim() || null, notes: notes.trim() || null,
      allocations: Object.entries(alloc).filter(([, v]) => v && d(v).gt(0)).map(([doc, v]) => ({ document_id: Number(doc), amount: d(v).toFixed() })),
    }),
    onSuccess: () => { toast.success(kind === 'customer' ? `Payment from ${name} recorded` : `Payment to ${name} recorded`); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!isDecimalString(amount) || d(amount).lte(0)) return setError('Enter the amount.');
    for (const o of outstanding) {
      const v = alloc[o.id];
      if (v && (!isDecimalString(v) || d(v).gt(d(o.outstanding_amount)))) return setError(`At most ${money(o.outstanding_amount)} can go to ${docWord(kind)} ${o.document_number}.`);
    }
    if (allocated.gt(d(amount))) return setError('You have allocated more than the payment amount.');
    if (method === 'cash' && !session) return setError('Till cash needs an open cash register on this computer (Cash registers page). For money from the office or safe, choose “Cash (back office)”.');
    m.mutate();
  }
  return (
    <Modal title={kind === 'customer' ? `Receive payment from ${name}` : `Pay ${name}`} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Record payment</Button></>}>
      <div className="stack" aria-label="Payment">
        {error && <Alert>{error}</Alert>}
        {d(unapplied).gt(0) && (
          <Alert tone="info">
            {money(unapplied)} received from {name} earlier is not applied to any sale yet. If that money was for these sales, apply it instead of taking a new payment.
            {' '}<Button small onClick={onApply}>Apply to sales</Button>
          </Alert>
        )}
        <div className="form-grid">
          <TextField label="Amount" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setAlloc(autoAllocate(e.target.value, outstanding)); }} />
          <SelectField label="Method" value={method} onChange={(e) => setMethod(e.target.value as AccountMethod)}
            hint={method === 'cash' ? 'Taken from / put into this computer’s open till.' : method === 'cash_office' ? 'Cash from or into the office or safe: no till.' : undefined}>
            {METHODS.map((x) => <option key={x} value={x}>{methodLabel(x)}</option>)}
          </SelectField>
          <TextField label="Reference" value={reference} onChange={(e) => setReference(e.target.value)} />
          <TextField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        {outstanding.length > 0 && (
          <div>
            <div className="section-title">Apply to</div>
            <DataTable caption="Allocations" rows={outstanding} rowKey={(o) => o.id} columns={[
              { key: 'n', header: kind === 'customer' ? 'Sale' : 'Invoice', render: (o) => o.document_number },
              { key: 'd', header: 'Date', render: (o) => fmtDate(o.document_date) },
              { key: 'o', header: 'Outstanding', align: 'right', render: (o) => money(o.outstanding_amount) },
              { key: 'a', header: 'Apply', render: (o) => <input className="input money-input" aria-label={`Apply to ${o.document_number}`} inputMode="decimal" value={alloc[o.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [o.id]: e.target.value })} /> },
            ]} />
            <div className="muted" style={{ marginTop: 6 }}>
              Applied {money(allocated.toFixed())}{isDecimalString(amount) && d(amount).gt(allocated) ? `; ${money(d(amount).minus(allocated).toFixed())} stays as credit on the account` : ''}.
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function CreditNoteDialog({ kind, id, name, outstanding, onClose }: { kind: PartyKind; id: number; name: string; outstanding: OutstandingSale[]; onClose: () => void }) {
  const party = useParty(kind);
  const toast = useToast();
  const invalidate = usePartyInvalidate();
  const [amount, setAmount] = useState('');
  const [doc, setDoc] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => party.creditNote(id, { idempotency_key: key, amount: d(amount).toFixed(), reason: reason.trim(), document_id: doc ? Number(doc) : null }),
    onSuccess: () => { toast.success('Credit note issued'); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title={`Credit note for ${name}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={() => { setError(null); if (!isDecimalString(amount) || d(amount).lte(0)) return setError('Enter the amount.'); if (!reason.trim()) return setError('Give a reason.'); m.mutate(); }}>Issue credit note</Button></>}>
      <div className="stack" aria-label="Credit note">
        {error && <Alert>{error}</Alert>}
        <div className="muted">{kind === 'customer' ? 'Reduces what the customer owes you (e.g. goodwill, price correction).' : 'Reduces what you owe the supplier (e.g. a credit they gave you).'}</div>
        <TextField label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <SelectField label={`Against ${docWord(kind)}`} value={doc} onChange={(e) => setDoc(e.target.value)} hint="Optional">
          <option value="">The account in general</option>
          {outstanding.map((o) => <option key={o.id} value={o.id}>{o.document_number} ({fmtDate(o.document_date)})</option>)}
        </SelectField>
        <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}

function ReversePaymentDialog({ kind, paymentId, onClose }: { kind: PartyKind; paymentId: number; onClose: () => void }) {
  const party = useParty(kind);
  const toast = useToast();
  const money = useMoney();
  const invalidate = usePartyInvalidate();
  const session = useCashSession();
  const detail = useQuery({ queryKey: ['party-payment', kind, paymentId], queryFn: () => party.payment(paymentId) });
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const p = detail.data;
  const left = p ? d(p.amount).minus(d(p.reversed_amount)) : d(0);
  const m = useMutation({
    mutationFn: () => party.reversePayment(paymentId, {
      idempotency_key: key, amount: left.toFixed(), reason: reason.trim(), payment_method: p!.payment_method as AccountMethod,
      cash_session_id: p!.payment_method === 'cash' ? session : null,
      allocations: p!.allocations.filter((a) => d(a.amount).gt(d(a.reversed_amount))).map((a) => ({ allocation_id: a.allocation_id, amount: d(a.amount).minus(d(a.reversed_amount)).toFixed(), idempotency_key: uuid() })),
    }),
    onSuccess: () => { toast.success('Payment reversed'); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title="Reverse payment" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" loading={m.isPending} disabled={!p || left.lte(0)} onClick={() => {
        setError(null);
        if (!reason.trim()) return setError('Give a reason.');
        if (p!.payment_method === 'cash' && !session) return setError('This was a cash payment: the cash goes back through an open register on this computer.');
        m.mutate();
      }}>Reverse payment</Button></>}>
      {detail.isError ? <ErrorBox message={errorMessage(detail.error)} /> : !p ? null : (
        <div className="stack" aria-label="Reverse payment">
          {error && <Alert>{error}</Alert>}
          {left.lte(0) ? <Alert tone="info">This payment has already been fully reversed.</Alert> : (
            <>
              <div>Reverses <strong>{money(left.toFixed())}</strong> ({payLabel(p.payment_method)}{p.reference ? `, ref ${p.reference}` : ''}) recorded {fmtDateTime(p.created_at)}. Use this for a bounced payment or one recorded against the wrong account.</div>
              <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

function ReverseCreditDialog({ kind, noteId, initial, onClose }: { kind: PartyKind; noteId: number; initial: string; onClose: () => void }) {
  const party = useParty(kind);
  const toast = useToast();
  const invalidate = usePartyInvalidate();
  const [amount, setAmount] = useState(initial);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => party.reverseCreditNote(noteId, { idempotency_key: key, amount: d(amount).toFixed(), reason: reason.trim() }),
    onSuccess: () => { toast.success('Credit note reversed'); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title="Reverse credit note" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" loading={m.isPending} onClick={() => { setError(null); if (!isDecimalString(amount) || d(amount).lte(0)) return setError('Enter the amount to reverse.'); if (!reason.trim()) return setError('Give a reason.'); m.mutate(); }}>Reverse credit note</Button></>}>
      <div className="stack" aria-label="Reverse credit note">
        {error && <Alert>{error}</Alert>}
        <TextField label="Amount to reverse" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}
