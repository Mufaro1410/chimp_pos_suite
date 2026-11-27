import { P, d, isDecimalString, type AcceptedCurrency } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { rateText, useCurrencies } from '../lib/currency';
import { errorMessage } from '../lib/errors';
import { fmtDateTime } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, Card, DataTable, Modal, Spinner, TextField } from '../ui';
import { useToast } from '../ui/toast';

const KNOWN: Record<string, string> = { ZWG: 'Zimbabwe Gold (ZiG)', USD: 'US dollar', ZAR: 'South African rand', BWP: 'Botswana pula' };

/** Other currencies the shop takes, and their exchange rates. */
export function CurrencySettingsCard() {
  const api = useApi();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const cur = useCurrencies();
  const manage = can(P.currenciesManage);
  const [rateFor, setRateFor] = useState<AcceptedCurrency | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['currencies'] });
  const toggle = useMutation({
    mutationFn: (c: AcceptedCurrency) => api.currencies.setActive(c.currency_code, !c.is_active),
    onSuccess: (_, c) => { toast.success(c.is_active ? `${c.currency_code} turned off` : `${c.currency_code} turned on`); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rows = (cur.data?.currencies ?? []).filter((c) => !c.is_base);
  return (
    <Card title="Currencies" actions={manage && <Button small onClick={() => setAdding(true)}>Accept another currency</Button>}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          Prices, customer accounts and reports are in <strong>{cur.base}</strong>. To also sell in another currency (for example ZiG), add it and set
          the day’s rate: the till then converts each price at that rate. Each sale is in one currency, and the tills count each currency’s cash separately.
        </p>
        {cur.isPending ? <Spinner /> : !rows.length ? <p className="muted" style={{ margin: 0 }}>Only {cur.base} is accepted.</p> : (
          <DataTable caption="Accepted currencies" rows={rows} rowKey={(c) => c.currency_code} columns={[
            { key: 'c', header: 'Currency', render: (c) => <><strong className="mono">{c.currency_code}</strong> <span className="muted">{KNOWN[c.currency_code] ?? ''}</span></> },
            { key: 'r', header: 'Rate', render: (c) => (c.rate ? <span data-testid={`rate-${c.currency_code}`}>{rateText(cur.base, c.currency_code, c.rate)}</span> : <Badge tone="warn">No rate yet</Badge>) },
            { key: 'w', header: 'Set', render: (c) => (c.rate_effective_at ? fmtDateTime(c.rate_effective_at) : '—') },
            { key: 's', header: 'Status', render: (c) => (c.is_active ? <Badge tone="success">Accepted</Badge> : <Badge>Off</Badge>) },
            { key: 'a', header: '', render: (c) => (
              <div className="row">
                {manage && <Button small variant="primary" onClick={() => setRateFor(c)}>Set rate</Button>}
                <Button small onClick={() => setHistory(c.currency_code)}>History</Button>
                {manage && <Button small variant="ghost" loading={toggle.isPending} onClick={() => toggle.mutate(c)}>{c.is_active ? 'Turn off' : 'Turn on'}</Button>}
              </div>
            ) },
          ]} />
        )}
      </div>
      {adding && <AddCurrencyDialog base={cur.base} onClose={() => setAdding(false)} onDone={refresh} />}
      {rateFor && <RateDialog base={cur.base} currency={rateFor} onClose={() => setRateFor(null)} onDone={refresh} />}
      {history && <RateHistory base={cur.base} code={history} onClose={() => setHistory(null)} />}
    </Card>
  );
}

const validRate = (v: string) => isDecimalString(v, 6) && d(v).gt(0) && d(v).lt(1_000_000);

function AddCurrencyDialog({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: () => void }) {
  const api = useApi();
  const toast = useToast();
  const [code, setCode] = useState('ZWG');
  const [rate, setRate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.currencies.add({ currency_code: code.trim().toUpperCase(), rate: rate.trim() ? d(rate).toFixed() : null }),
    onSuccess: () => { toast.success(`${code.toUpperCase()} added`); onDone(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function save() {
    setError(null);
    if (!/^[A-Za-z]{3}$/.test(code.trim())) return setError('Use the three-letter currency code, e.g. ZWG for ZiG.');
    if (code.trim().toUpperCase() === base) return setError(`${base} is already the shop's own currency.`);
    if (rate.trim() && !validRate(rate.trim())) return setError('Enter the rate as a positive number, e.g. 26.75.');
    m.mutate();
  }
  return (
    <Modal title="Accept another currency" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={save}>Add</Button></>}>
      <div className="stack" aria-label="Add currency">
        {error && <Alert>{error}</Alert>}
        <div className="form-grid">
          <TextField label="Currency code" className="mono" value={code} onChange={(e) => setCode(e.target.value)} hint="ZWG is ZiG (Zimbabwe Gold)" />
          <TextField label={`Rate (per 1 ${base})`} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} hint="Optional now; needed before selling" />
        </div>
      </div>
    </Modal>
  );
}

function RateDialog({ base, currency, onClose, onDone }: { base: string; currency: AcceptedCurrency; onClose: () => void; onDone: () => void }) {
  const api = useApi();
  const toast = useToast();
  const [rate, setRate] = useState(currency.rate ? d(currency.rate).toFixed() : '');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.currencies.addRate(currency.currency_code, { rate: d(rate).toFixed(), notes: notes.trim() || null }),
    onSuccess: () => { toast.success(`${currency.currency_code} rate set to ${d(rate).toFixed()}`); onDone(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  const change = currency.rate && validRate(rate) ? d(rate).minus(d(currency.rate)).div(d(currency.rate)).times(100) : null;
  function save() {
    setError(null);
    if (!validRate(rate.trim())) return setError('Enter the rate as a positive number with at most 6 decimals, e.g. 26.75.');
    m.mutate();
  }
  return (
    <Modal title={`${currency.currency_code} exchange rate`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={save}>Set rate</Button></>}>
      <div className="stack" aria-label="Exchange rate">
        {error && <Alert>{error}</Alert>}
        <TextField label={`${currency.currency_code} per 1 ${base}`} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} autoFocus />
        <TextField label="Source or note" value={notes} placeholder="e.g. RBZ interbank rate" onChange={(e) => setNotes(e.target.value)} />
        {change && change.abs().gt(5) && <Alert tone="info">That is a {change.toFixed(1)}% change from the current rate ({d(currency.rate).toFixed()}). Check it before saving.</Alert>}
        <p className="muted" style={{ margin: 0 }}>New sales use this rate straight away. Sales already made keep the rate they were sold at; a parked sale is re-priced when it is resumed.</p>
      </div>
    </Modal>
  );
}

function RateHistory({ base, code, onClose }: { base: string; code: string; onClose: () => void }) {
  const api = useApi();
  const q = useQuery({ queryKey: ['currency-rates', code], queryFn: () => api.currencies.rates(code) });
  return (
    <Modal title={`${code} rate history`} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
      {q.isPending ? <Spinner /> : (
        <DataTable caption="Rate history" rows={q.data ?? []} rowKey={(r) => r.id} columns={[
          { key: 'w', header: 'From', render: (r) => fmtDateTime(r.effective_at) },
          { key: 'r', header: 'Rate', render: (r) => rateText(base, code, r.rate) },
          { key: 'b', header: 'Set by', render: (r) => r.created_by_name ?? '' },
          { key: 'n', header: 'Note', render: (r) => r.notes ?? '' },
        ]} />
      )}
    </Modal>
  );
}
