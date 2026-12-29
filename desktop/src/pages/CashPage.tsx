import { TIMING, P, d, isDecimalString, uuid, type CashMovementType, type CashRegister, type CashSession } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useLocations, useMoney } from '../lib/hooks';
import { useCurrencies, useMoneyIn } from '../lib/currency';
import { CASH_MOVEMENT_LABEL } from '../lib/labels';
import { useApi, useAuth } from '../lib/session';
import { useOpenSession, useRegisters, useTill } from '../lib/till';
import { Alert, Badge, Button, Card, DataTable, EmptyState, ErrorBox, Modal, PageHeader, SelectField, Spinner, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';

export function CashPage() {
  const { can } = useAuth();
  const registers = useRegisters();
  const { registerId, setRegisterId } = useTill();
  const [selected, setSelected] = useState<number | null>(registerId);
  const [creating, setCreating] = useState(false);
  // switched-off registers after the others
  const list = [...(registers.data ?? [])].sort((a, b) => Number(b.is_active) - Number(a.is_active));
  const current = list.find((r) => r.id === (selected ?? list[0]?.id)) ?? null;

  return (
    <>
      <PageHeader title="Cash registers" subtitle="Open a till with a float, track cash in and out, and count up at the end of the shift."
        actions={can(P.cashManage) && <Button variant="primary" onClick={() => setCreating(true)}>New register</Button>} />
      {registers.isError ? <ErrorBox message={errorMessage(registers.error)} onRetry={() => registers.refetch()} /> : registers.isPending ? <Spinner /> : list.length === 0 ? (
        <div className="card"><EmptyState title="No cash registers yet">{can(P.cashManage) ? 'Create one for each till or counter.' : 'Ask a manager to create one.'}</EmptyState></div>
      ) : (
        <div className="stack">
          <div className="row wrap" role="tablist" aria-label="Registers">
            {list.map((r) => (
              <RegisterChip key={r.id} register={r} active={current?.id === r.id} thisTill={registerId === r.id} onClick={() => setSelected(r.id)} />
            ))}
          </div>
          {current && (
            <RegisterPanel key={current.id} register={current} isThisTill={registerId === current.id}
              onUseHere={() => setRegisterId(registerId === current.id ? null : current.id)}
              onSwitchedOff={() => { if (registerId === current.id) setRegisterId(null); }} />
          )}
          {can(P.reportsView) && <SessionHistory />}
        </div>
      )}
      {creating && <RegisterDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function RegisterChip({ register, active, thisTill, onClick }: { register: CashRegister; active: boolean; thisTill: boolean; onClick: () => void }) {
  const session = useOpenSession(register.is_active ? register.id : undefined);
  return (
    <button role="tab" aria-selected={active} className={`btn ${active ? 'primary' : ''}`} onClick={onClick}>
      {register.name}
      {!register.is_active ? <Badge tone="neutral">Switched off</Badge> : session.data ? <Badge tone="success">Open</Badge> : session.isPending ? null : <Badge>Closed</Badge>}
      {thisTill && <Badge tone="info">This computer</Badge>}
    </button>
  );
}

function RegisterPanel({ register, isThisTill, onUseHere, onSwitchedOff }: { register: CashRegister; isThisTill: boolean; onUseHere: () => void; onSwitchedOff: () => void }) {
  const { can } = useAuth();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const session = useOpenSession(register.is_active ? register.id : undefined);
  const [confirmOff, setConfirmOff] = useState(false);
  const setActive = useMutation({
    mutationFn: (active: boolean) => api.cash.setRegisterActive(register.id, active),
    onSuccess: (r) => {
      setConfirmOff(false);
      toast.success(r.is_active ? `${r.name} switched back on` : `${r.name} switched off`);
      if (!r.is_active) onSwitchedOff();
      void qc.invalidateQueries({ queryKey: ['registers'] });
    },
    onError: (e) => { setConfirmOff(false); toast.error(errorMessage(e)); },
  });
  const [dialog, setDialog] = useState<'open' | 'move' | 'close' | null>(null);
  const [closed, setClosed] = useState<CashSession | null>(null);
  const money = useMoney();
  const moneyIn = useMoneyIn();

  return (
    <div className="stack">
      <Card title={`${register.name} (${register.code})`} actions={register.is_active && (
        <div className="row">
          <Button small variant={isThisTill ? 'ghost' : 'secondary'} onClick={onUseHere}>{isThisTill ? 'Stop using on this computer' : 'Use this register on this computer'}</Button>
        </div>
      )}>
        {!register.is_active ? (
          <div className="stack">
            <div className="muted">This register is switched off: no one can open a shift on it. Its past shifts stay in the history and reports.</div>
            {can(P.cashManage) && <div><Button variant="primary" loading={setActive.isPending} onClick={() => setActive.mutate(true)}>Switch back on</Button></div>}
          </div>
        ) : <>
        {closed && (
          <Alert tone={d(closed.cash_variance).isZero() && (closed.currencies ?? []).every((c) => d(c.cash_variance).isZero()) ? 'success' : 'info'}>
            Shift closed. <CountResult expected={closed.expected_cash} counted={closed.closing_cash_count} variance={closed.cash_variance} fmt={money} />
            {(closed.currencies ?? []).map((c) => (
              <div key={c.currency_code} data-testid={`closed-${c.currency_code}`}>
                {c.currency_code}: <CountResult expected={c.expected_cash} counted={c.closing_cash_count} variance={c.cash_variance} fmt={(v) => moneyIn(v, c.currency_code)} />
              </div>
            ))}
          </Alert>
        )}
        {session.isError ? <ErrorBox message={errorMessage(session.error)} onRetry={() => session.refetch()} /> : session.isPending ? <Spinner /> : !session.data ? (
          <div className="stack" style={{ marginTop: closed ? 12 : 0 }}>
            <div className="muted">This register is closed.</div>
            <div className="row wrap">
              {can(P.cashOpen) && <Button variant="primary" onClick={() => setDialog('open')}>Open shift</Button>}
              {can(P.cashManage) && !confirmOff && <Button onClick={() => setConfirmOff(true)}>Switch off…</Button>}
            </div>
            {confirmOff && (
              <Alert tone="info">
                <div className="stack">
                  <span>Switch off {register.name}? No one will be able to open a shift on it until it is switched back on. Its past shifts stay in the history and reports.</span>
                  <div className="row"><Button onClick={() => setConfirmOff(false)}>Keep it on</Button><Button variant="danger" loading={setActive.isPending} onClick={() => setActive.mutate(false)}>Switch off</Button></div>
                </div>
              </Alert>
            )}
          </div>
        ) : (
          <OpenSessionView session={session.data}
            actions={
              <div className="row wrap">
                {can(P.cashMovement) && <Button onClick={() => setDialog('move')}>Cash in / out</Button>}
                {can(P.cashClose) && <Button variant="danger" onClick={() => setDialog('close')}>Close shift</Button>}
              </div>
            } />
        )}
        </>}
      </Card>
      {dialog === 'open' && <OpenDialog register={register} onClose={() => setDialog(null)} onOpened={() => setClosed(null)} />}
      {dialog === 'move' && session.data && <MovementDialog session={session.data} onClose={() => setDialog(null)} />}
      {dialog === 'close' && session.data && <CloseDialog session={session.data} onClose={() => setDialog(null)} onClosed={setClosed} />}
    </div>
  );
}

function OpenSessionView({ session, actions }: { session: CashSession; actions: React.ReactNode }) {
  const api = useApi();
  const money = useMoney();
  const moneyIn = useMoneyIn();
  const cur = useCurrencies();
  const summary = useQuery({ queryKey: ['session-summary', session.id], queryFn: () => api.cash.summary(session.id), refetchInterval: TIMING.shiftTotals });
  const moves = useQuery({ queryKey: ['session-moves', session.id], queryFn: () => api.cash.movements(session.id) });
  const s = summary.data;
  const rows: [string, string | undefined, 1 | -1][] = s ? [
    ['Opening float', s.session.opening_float, 1],
    ['Cash sales', s.total_cash_sales, 1],
    ['Customer payments received', s.total_customer_receipts, 1],
    ['Lay-by payments', s.total_layby_payments ?? '0', 1],
    ['Cash in', s.total_cash_in, 1],
    ['Supplier payment reversals', s.total_supplier_payment_reversals, 1],
    ['Cash refunds', s.total_cash_refunds, -1],
    ['Lay-by refunds', s.total_layby_refunds ?? '0', -1],
    ['Supplier payments', s.total_supplier_payments, -1],
    ['Customer payment reversals', s.total_customer_payment_reversals, -1],
    ['Cash out', s.total_cash_out, -1],
    ['Paid out (expenses)', s.total_paid_out, -1],
    ['Cash drops', s.total_cash_drops, -1],
  ] : [];
  return (
    <div className="grid two">
      <div className="stack">
        <div className="spread"><div><Badge tone="success">Open</Badge> <span className="muted">since {fmtDateTime(session.opened_at)}</span></div></div>
        {actions}
        {summary.isError ? <ErrorBox message={errorMessage(summary.error)} onRetry={() => summary.refetch()} /> : !s ? <Spinner /> : (
          <div className="totals" aria-label="Expected cash">
            {rows.filter(([, v], i) => i === 0 || !d(v).isZero()).map(([label, v, sign]) => (
              <Line key={label} label={label} value={`${sign < 0 ? '−' : ''}${money(v)}`} />
            ))}
            <span className="grand">Expected in drawer{(s.currencies ?? []).length ? ` (${cur.base})` : ''}</span><span className="grand" data-testid="expected-cash">{money(s.calculated_expected_cash)}</span>
          </div>
        )}
        {(s?.currencies ?? []).map((c) => {
          const m = (v: string) => moneyIn(v, c.currency_code);
          const lines: [string, string, 1 | -1][] = [
            ['Opening float', c.opening_float, 1], ['Cash sales', c.total_cash_sales, 1], ['Cash in', c.total_cash_in, 1],
            ['Cash refunds', c.total_cash_refunds, -1], ['Cash out', c.total_cash_out, -1], ['Paid out', c.total_paid_out, -1], ['Cash drops', c.total_cash_drops, -1],
          ];
          return (
            <div key={c.currency_code} className="totals" aria-label={`Expected ${c.currency_code} cash`}>
              {lines.filter(([, v], i) => i === 0 || !d(v).isZero()).map(([label, v, sign]) => <Line key={label} label={label} value={`${sign < 0 ? '−' : ''}${m(v)}`} />)}
              <span className="grand">Expected in drawer ({c.currency_code})</span><span className="grand" data-testid={`expected-cash-${c.currency_code}`}>{m(c.calculated_expected_cash)}</span>
            </div>
          );
        })}
      </div>
      <div>
        <div className="section-title">Cash movements this shift</div>
        <DataTable caption="Cash movements" loading={moves.isPending} rows={moves.data} rowKey={(m) => m.id}
          empty={<EmptyState title="No cash in or out yet" />}
          columns={[
            { key: 't', header: 'When', render: (m) => <span className="nowrap">{fmtDateTime(m.created_at)}</span> },
            { key: 'y', header: 'Type', render: (m) => CASH_MOVEMENT_LABEL[m.movement_type] ?? m.movement_type },
            { key: 'a', header: 'Amount', align: 'right', render: (m) => moneyIn(m.amount, m.currency_code) },
            { key: 'n', header: 'Note', render: (m) => [m.reference, m.notes].filter(Boolean).join(' · ') },
          ]} />
      </div>
    </div>
  );
}

function CountResult({ expected, counted, variance, fmt }: { expected: string | null; counted: string | null; variance: string | null; fmt: (v: string | null) => string }) {
  return (
    <>Expected {fmt(expected)}, counted {fmt(counted)}:{' '}
      <strong>{d(variance).isZero() ? 'balances' : d(variance).isNegative() ? `${fmt(d(variance).abs().toFixed())} short` : `${fmt(variance)} over`}</strong>.</>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return <><span>{label}</span><span className="right">{value}</span></>;
}

function useCashInvalidate() {
  const qc = useQueryClient();
  return () => { for (const k of ['open-session', 'session-summary', 'session-moves', 'report', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] }); };
}

function OpenDialog({ register, onClose, onOpened }: { register: CashRegister; onClose: () => void; onOpened: () => void }) {
  const api = useApi();
  const toast = useToast();
  const invalidate = useCashInvalidate();
  const cur = useCurrencies();
  const [float, setFloat] = useState('');
  const [floats, setFloats] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const others = Object.entries(floats).filter(([, v]) => v.trim());
  const m = useMutation({
    mutationFn: () => api.cash.open(register.id, {
      opening_float: float.trim(), opening_notes: notes.trim() || null,
      currency_floats: others.map(([currency_code, amount]) => ({ currency_code, amount: amount.trim() })),
    }),
    onSuccess: () => { toast.success(`${register.name} is open`); invalidate(); onOpened(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title={`Open ${register.name}`} onClose={onClose}>
      <form noValidate className="stack" aria-label="Open shift" onSubmit={(e) => {
        e.preventDefault(); setError(null);
        if (!isDecimalString(float, 2)) return setError('Enter the cash in the drawer, e.g. 50 or 50.00.');
        if (others.some(([, v]) => !isDecimalString(v.trim(), 2))) return setError('Enter each float as an amount, e.g. 500 or 500.00.');
        m.mutate();
      }}>
        {error && <Alert>{error}</Alert>}
        <TextField label={cur.others.length ? `Opening float (${cur.base})` : 'Opening float'} hint="Cash in the drawer before the first sale" inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} autoFocus />
        {cur.others.map((c) => (
          <TextField key={c.currency_code} label={`Opening float (${c.currency_code})`} hint="Leave empty if none" inputMode="decimal"
            value={floats[c.currency_code] ?? ''} onChange={(e) => setFloats({ ...floats, [c.currency_code]: e.target.value })} />
        ))}
        <TextAreaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <div className="row" style={{ justifyContent: 'flex-end' }}><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={m.isPending}>Open shift</Button></div>
      </form>
    </Modal>
  );
}

const MOVE_TYPES: { id: CashMovementType; label: string }[] = [
  { id: 'cash_in', label: 'Cash in: add money to the drawer (e.g. more change)' },
  { id: 'cash_out', label: 'Cash out: take money out for another reason' },
  { id: 'paid_out', label: 'Paid out: small payment from the drawer (use Expenses to record it properly)' },
  { id: 'cash_drop', label: 'Cash drop: move excess cash to the safe or bank' },
];

function MovementDialog({ session, onClose }: { session: CashSession; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const invalidate = useCashInvalidate();
  const cur = useCurrencies();
  const [type, setType] = useState<CashMovementType>('cash_in');
  const [currency, setCurrency] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => api.cash.addMovement(session.id, { movement_type: type, amount: amount.trim(), currency_code: currency || null, reference: reference.trim() || null, notes: notes.trim() || null, idempotency_key: key }),
    onSuccess: () => { toast.success('Recorded'); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isDecimalString(amount, 2) || d(amount).lte(0)) return setError('Enter an amount greater than zero.');
    m.mutate();
  }
  return (
    <Modal title="Cash in / out" onClose={onClose}>
      <form noValidate className="stack" aria-label="Cash movement" onSubmit={submit}>
        {error && <Alert>{error}</Alert>}
        <SelectField label="Type" value={type} onChange={(e) => setType(e.target.value as CashMovementType)}>
          {MOVE_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </SelectField>
        {cur.others.length > 0 && (
          <SelectField label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option value="">{cur.base}</option>
            {cur.others.map((c) => <option key={c.currency_code} value={c.currency_code}>{c.currency_code}</option>)}
          </SelectField>
        )}
        <TextField label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <TextField label="Reference" value={reference} onChange={(e) => setReference(e.target.value)} />
        <TextAreaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <div className="row" style={{ justifyContent: 'flex-end' }}><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={m.isPending}>Record</Button></div>
      </form>
    </Modal>
  );
}

function CloseDialog({ session, onClose, onClosed }: { session: CashSession; onClose: () => void; onClosed: (s: CashSession) => void }) {
  const api = useApi();
  const invalidate = useCashInvalidate();
  const cur = useCurrencies();
  // the other currencies this till holds (a float, sales, refunds or movements in them)
  const summary = useQuery({ queryKey: ['session-summary', session.id], queryFn: () => api.cash.summary(session.id) });
  const held = (summary.data?.currencies ?? []).map((c) => c.currency_code);
  const [count, setCount] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.cash.close(session.id, {
      closing_cash_count: count.trim(), closing_notes: notes.trim() || null,
      currency_counts: held.map((c) => ({ currency_code: c, amount: (counts[c] ?? '').trim() })),
    }),
    onSuccess: (s) => { invalidate(); onClosed(s); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title="Close shift" onClose={onClose}>
      <form noValidate className="stack" aria-label="Close shift" onSubmit={(e) => {
        e.preventDefault(); setError(null);
        if (!isDecimalString(count, 2)) return setError('Enter the cash you counted, e.g. 245.50.');
        const missing = held.find((c) => !isDecimalString((counts[c] ?? '').trim(), 2));
        if (missing) return setError(`Enter the ${missing} cash you counted too.`);
        m.mutate();
      }}>
        {error && <Alert>{error}</Alert>}
        <Alert tone="info">Count every note and coin in the drawer before you enter the total{held.length ? ', each currency separately' : ''}. The expected amount is shown after closing so the count stays honest.</Alert>
        {summary.isPending ? <Spinner /> : null}
        <TextField label={held.length ? `Counted cash (${cur.base})` : 'Counted cash'} inputMode="decimal" value={count} onChange={(e) => setCount(e.target.value)} autoFocus />
        {held.map((c) => (
          <TextField key={c} label={`Counted cash (${c})`} inputMode="decimal" value={counts[c] ?? ''} onChange={(e) => setCounts({ ...counts, [c]: e.target.value })} />
        ))}
        <TextAreaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} hint="Explain any difference" />
        <div className="row" style={{ justifyContent: 'flex-end' }}><Button onClick={onClose}>Cancel</Button><Button variant="danger" type="submit" loading={m.isPending}>Close shift</Button></div>
      </form>
    </Modal>
  );
}

function RegisterDialog({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const locations = useLocations();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [loc, setLoc] = useState('');
  const [error, setError] = useState<string | null>(null);
  const active = (locations.data ?? []).filter((l) => l.is_active);
  const locationId = loc || String(active.find((l) => l.is_default)?.id ?? active[0]?.id ?? '');
  const m = useMutation({
    mutationFn: () => api.cash.createRegister({ location_id: Number(locationId), code: code.trim(), name: name.trim() }),
    onSuccess: () => { toast.success('Register created'); void qc.invalidateQueries({ queryKey: ['registers'] }); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title="New cash register" onClose={onClose}>
      <form noValidate className="stack" aria-label="New register" onSubmit={(e) => { e.preventDefault(); setError(null); if (!name.trim() || !code.trim()) return setError('Name and code are required.'); m.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <TextField label="Name" placeholder="Front counter" value={name} onChange={(e) => setName(e.target.value)} />
        <TextField label="Code" placeholder="R1" value={code} onChange={(e) => setCode(e.target.value)} hint="Short, unique" />
        <SelectField label="Location" value={locationId} onChange={(e) => setLoc(e.target.value)}>
          {active.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </SelectField>
        <div className="row" style={{ justifyContent: 'flex-end' }}><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={m.isPending}>Create</Button></div>
      </form>
    </Modal>
  );
}

function SessionHistory() {
  const api = useApi();
  const money = useMoney();
  const moneyIn = useMoneyIn();
  const q = useQuery({ queryKey: ['report', 'cash/sessions'], queryFn: () => api.reports.get('cash/sessions', { limit: 20 }) });
  type Row = Record<string, string | number | null>;
  const rows = (q.data?.items ?? []) as Row[];
  return (
    <Card title="Recent shifts">
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <DataTable caption="Recent shifts" loading={q.isPending} rows={rows} rowKey={(r) => String(r.id)}
          empty={<EmptyState title="No shifts yet" />}
          columns={[
            { key: 'r', header: 'Register', render: (r) => String(r.register_name ?? '') },
            { key: 'o', header: 'Opened', render: (r) => fmtDateTime(r.opened_at as string) },
            { key: 'c', header: 'Closed', render: (r) => (r.closed_at ? fmtDateTime(r.closed_at as string) : <Badge tone="success">Open</Badge>) },
            { key: 's', header: 'Cash sales', align: 'right', render: (r) => money(r.cash_sales as string) },
            { key: 'e', header: 'Expected', align: 'right', render: (r) => money((r.stored_expected_cash ?? r.calculated_expected_cash) as string) },
            { key: 'n', header: 'Counted', align: 'right', render: (r) => (r.closing_cash_count ? money(r.closing_cash_count as string) : '—') },
            { key: 'v', header: 'Difference', align: 'right', render: (r) => (r.cash_variance == null ? '—' : d(r.cash_variance as string).isZero() ? <Badge tone="success">Balanced</Badge> : <Badge tone={d(r.cash_variance as string).isNegative() ? 'danger' : 'warn'}>{money(r.cash_variance as string)}</Badge>) },
            { key: 'o', header: 'Other currencies', render: (r) => ((r.currencies as { currency_code: string; cash_variance: string | null }[] | undefined) ?? []).map((c) => (
              <div key={c.currency_code} className="nowrap">{c.cash_variance == null ? `${c.currency_code}: open` : d(c.cash_variance).isZero() ? `${c.currency_code}: balanced` : `${moneyIn(d(c.cash_variance).abs().toFixed(), c.currency_code)} ${d(c.cash_variance).isNegative() ? 'short' : 'over'}`}</div>
            )) },
          ]} />
      )}
    </Card>
  );
}
