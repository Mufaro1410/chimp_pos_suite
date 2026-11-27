import { P, d, type FiscalCounter, type FiscalDayReport, type FiscalStatus } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useMoney } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, ErrorBox, Modal, PageHeader, SelectField, Spinner, Tabs, TextField } from '../ui';
import { ZReportView, printZReport } from '../ui/Receipt';
import { useToast } from '../ui/toast';
import { FiscalStatusBadge } from './SalesPage';

const MODE: Record<string, { label: string; tone: 'warn' | 'info' | 'success' }> = {
  simulation: { label: 'Simulation', tone: 'warn' },
  zimra_test: { label: 'ZIMRA test environment', tone: 'info' },
  zimra_production: { label: 'ZIMRA (live)', tone: 'success' },
};

function useFiscalStatus() {
  const api = useApi();
  return useQuery({ queryKey: ['fiscal-status'], queryFn: () => api.fiscal.status(), refetchInterval: 15_000 });
}

function useFiscalAction<T>(fn: (x: T) => Promise<unknown>, done: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast.success(done);
      for (const k of ['fiscal-status', 'fiscal-days', 'fiscal-receipts', 'sale-fiscal']) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export function FiscalPage() {
  const status = useFiscalStatus();
  const [tab, setTab] = useState<'days' | 'receipts'>('days');
  return (
    <>
      <PageHeader title="Fiscalisation" subtitle="Signed tax invoices with a QR code, reported to ZIMRA’s fiscal device system (FDMS)." />
      {status.isError ? <ErrorBox message={errorMessage(status.error)} onRetry={() => status.refetch()} /> : !status.data ? <Spinner /> : (
        <div className="stack">
          {status.data.enabled ? <DeviceCard s={status.data} /> : <SetupCard />}
          {status.data.enabled && (
            <Card>
              <div className="card-pad stack">
                <Tabs tabs={[{ id: 'days', label: 'Fiscal days' }, { id: 'receipts', label: 'Receipts' }]} value={tab} onChange={setTab} />
                {tab === 'days' ? <DaysList /> : <ReceiptsList />}
              </div>
            </Card>
          )}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------- setup */

function SetupCard() {
  const api = useApi();
  const { can } = useAuth();
  const sim = useFiscalAction(() => api.fiscal.setupSimulation(), 'Simulation started');
  const [zimra, setZimra] = useState(false);
  return (
    <Card title="Not set up">
      <div className="stack">
        <p style={{ margin: 0 }}>
          In Zimbabwe, VAT-registered businesses must issue <strong>fiscal tax invoices</strong>: receipts signed by a registered fiscal device,
          reported to ZIMRA, and printed with a verification code and QR code that customers can check.
        </p>
        <div className="grid two">
          <div className="card card-pad stack">
            <h3 style={{ margin: 0 }}>Simulation</h3>
            <p className="muted" style={{ margin: 0 }}>
              See exactly how fiscalisation works without registering anything. ChimpPOS signs every receipt and sends it to a built-in copy of
              the FDMS, which checks it the way ZIMRA does. Receipts print with a QR code and verification code, but are clearly marked
              <strong> SIMULATION – NOT A FISCAL TAX INVOICE</strong>, and their QR codes open a check page on this ChimpPOS server, not ZIMRA’s.
            </p>
            {can(P.fiscalManage) && <div><Button variant="primary" loading={sim.isPending} onClick={() => sim.mutate(undefined)}>Start simulation</Button></div>}
          </div>
          <div className="card card-pad stack">
            <h3 style={{ margin: 0 }}>Connect to ZIMRA</h3>
            <p className="muted" style={{ margin: 0 }}>
              For real fiscal invoices. Apply to ZIMRA for a virtual fiscal device; they give you a device ID and activation key.
              Start in the test environment, then register a production device.
            </p>
            {can(P.fiscalManage) && <div><Button onClick={() => setZimra(true)}>Register a ZIMRA device…</Button></div>}
          </div>
        </div>
        <p className="muted" style={{ margin: 0 }}>Before either: turn on VAT registration and enter the TIN and VAT number in <Link to="/settings">Settings → VAT</Link>.</p>
      </div>
      {zimra && <ZimraDialog onClose={() => setZimra(false)} />}
    </Card>
  );
}

function ZimraDialog({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const [f, setF] = useState({ environment: 'test' as 'test' | 'production', deviceId: '', serial: '', key: '' });
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => api.fiscal.registerZimra({ environment: f.environment, device_id: Number(f.deviceId), serial_no: f.serial.trim(), activation_key: f.key.trim() }),
    onSuccess: () => { toast.success('Device registered with ZIMRA'); void qc.invalidateQueries({ queryKey: ['fiscal-status'] }); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!/^\d{1,10}$/.test(f.deviceId.trim())) return setError('The device ID is a number of up to 10 digits.');
    if (!f.serial.trim()) return setError('Enter the device serial number.');
    if (f.key.trim().length !== 8) return setError('The activation key has 8 characters.');
    m.mutate();
  }
  return (
    <Modal title="Register a ZIMRA fiscal device" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Register</Button></>}>
      <div className="stack" aria-label="ZIMRA registration">
        {error && <Alert>{error}</Alert>}
        <Alert tone="info">
          This connection follows ZIMRA’s published Fiscal Device Gateway API (v7.2) but has not yet been certified by ZIMRA.
          Use the test environment first and check the results with ZIMRA before going live.
        </Alert>
        <div className="form-grid">
          <SelectField label="Environment" value={f.environment} onChange={(e) => setF({ ...f, environment: e.target.value as 'test' | 'production' })}>
            <option value="test">Test (fdmsapitest.zimra.co.zw)</option>
            <option value="production">Production (fdmsapi.zimra.co.zw)</option>
          </SelectField>
          <TextField label="Device ID" className="mono" inputMode="numeric" value={f.deviceId} onChange={(e) => setF({ ...f, deviceId: e.target.value })} />
          <TextField label="Serial number" className="mono" value={f.serial} onChange={(e) => setF({ ...f, serial: e.target.value })} />
          <TextField label="Activation key" className="mono" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} />
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ device */

function DeviceCard({ s }: { s: FiscalStatus }) {
  const api = useApi();
  const { can } = useAuth();
  const sync = useFiscalAction(() => api.fiscal.sync(), 'Sent to the fiscal server');
  const close = useFiscalAction(() => api.fiscal.closeDay(), 'Fiscal day closed');
  const retire = useFiscalAction(() => api.fiscal.retire(), 'Fiscal device retired');
  const [confirm, setConfirm] = useState<'close' | 'retire' | null>(null);
  const mode = MODE[s.mode ?? ''] ?? { label: s.mode ?? '', tone: 'info' as const };
  const day = s.current_day;
  const manage = can(P.fiscalManage);
  return (
    <Card title="Fiscal device" actions={<Badge tone={mode.tone}>{mode.label}</Badge>}>
      <div className="stack">
        {s.simulation && (
          <Alert tone="info">
            Simulation mode: receipts are signed and checked exactly as with ZIMRA, but they are <strong>not fiscal tax invoices</strong> and
            are printed as such. Customers cannot claim VAT with them. Register a ZIMRA device to issue real fiscal invoices.
          </Alert>
        )}
        {s.last_error && <Alert>Last problem talking to the fiscal server: {s.last_error}</Alert>}
        {(s.rejected_receipts ?? 0) > 0 && <Alert>{s.rejected_receipts} receipt(s) were rejected by the fiscal server. See the Receipts tab.</Alert>}
        <div className="grid two">
          <dl className="dl">
            <dt>Taxpayer</dt><dd>{s.taxpayer_name}</dd>
            <dt>TIN / VAT no.</dt><dd className="mono">{s.taxpayer_tin} / {s.vat_number ?? '—'}</dd>
            <dt>Device ID</dt><dd className="mono" data-testid="fiscal-device-id">{s.device_id}</dd>
            <dt>Serial no.</dt><dd className="mono">{s.serial_no}</dd>
            <dt>Receipts issued</dt><dd>{s.receipt_global_no}</dd>
            <dt>Waiting to send</dt><dd data-testid="fiscal-pending">{s.pending_receipts ?? 0}</dd>
          </dl>
          <dl className="dl">
            <dt>Fiscal day</dt>
            <dd data-testid="fiscal-day">{day ? <>Day {day.fiscal_day_no} <Badge tone={day.status === 'open' ? 'success' : 'warn'}>{day.status.replace('_', ' ')}</Badge></> : 'No day open (one opens with the next sale)'}</dd>
            {day && <><dt>Opened</dt><dd>{fmtDateTime(day.opened_at)}</dd><dt>Receipts today</dt><dd>{day.receipt_count}</dd></>}
            {day?.close_error && <><dt>Close problem</dt><dd style={{ color: 'var(--danger)' }}>{day.close_error}</dd></>}
          </dl>
        </div>
        {day && day.hours_open >= 24 && <Alert>This fiscal day has been open for {Math.floor(day.hours_open)} hours. ZIMRA expects every fiscal day to be closed within 24 hours: close it now.</Alert>}
        {manage && (
          <div className="row wrap">
            {day && day.status !== 'closed' && <Button variant="primary" loading={close.isPending} onClick={() => setConfirm('close')}>Close fiscal day (Z report)</Button>}
            <Button loading={sync.isPending} onClick={() => sync.mutate(undefined)}>Send now</Button>
            <Button variant="ghost" onClick={() => setConfirm('retire')}>Retire device</Button>
          </div>
        )}
      </div>
      {confirm === 'close' && (
        <ConfirmDialog title={`Close fiscal day ${day?.fiscal_day_no}?`} confirmLabel="Close day" busy={close.isPending}
          message="All of today’s receipts are totalled, signed and reported. The next sale opens a new fiscal day. Do this at the end of each trading day."
          onConfirm={() => close.mutate(undefined, { onSettled: () => setConfirm(null) })} onClose={() => setConfirm(null)} />
      )}
      {confirm === 'retire' && (
        <ConfirmDialog title="Retire this fiscal device?" danger confirmLabel="Retire" busy={retire.isPending}
          message={s.simulation ? 'Simulation ends. Sales are no longer fiscalised until you set up a device again. Past simulated receipts stay in the history.' : 'Sales are no longer fiscalised until another device is registered. Close the fiscal day first.'}
          onConfirm={() => retire.mutate(undefined, { onSettled: () => setConfirm(null) })} onClose={() => setConfirm(null)} />
      )}
    </Card>
  );
}

/* -------------------------------------------------------------------- days */

function DaysList() {
  const api = useApi();
  const money = useMoney();
  const days = useQuery({ queryKey: ['fiscal-days'], queryFn: () => api.fiscal.days({ limit: 60 }) });
  const [open, setOpen] = useState<number | null>(null);
  if (days.isError) return <ErrorBox message={errorMessage(days.error)} onRetry={() => days.refetch()} />;
  if (!days.data) return <Spinner />;
  if (!days.data.length) return <EmptyState title="No fiscal days yet">The first sale opens fiscal day 1.</EmptyState>;
  return (
    <>
      <DataTable caption="Fiscal days" rows={days.data} rowKey={(x) => x.id} columns={[
        { key: 'n', header: 'Day', render: (x) => <strong>{x.fiscal_day_no}</strong> },
        { key: 'o', header: 'Opened', render: (x) => fmtDateTime(x.opened_at) },
        { key: 'c', header: 'Closed', render: (x) => (x.closed_at ? fmtDateTime(x.closed_at) : '—') },
        { key: 's', header: 'Status', render: (x) => <Badge tone={x.status === 'closed' ? 'success' : x.status === 'close_failed' ? 'danger' : 'info'}>{x.status.replace('_', ' ')}</Badge> },
        { key: 'r', header: 'Receipts', align: 'right', render: (x) => x.receipt_count },
        { key: 't', header: 'Sales', align: 'right', render: (x) => money(x.sales_total) },
        { key: 'k', header: 'Credit notes', align: 'right', render: (x) => (d(x.credit_notes_total).isZero() ? '' : money(x.credit_notes_total)) },
        { key: 'a', header: '', render: (x) => <Button small onClick={() => setOpen(x.id)}>{x.status === 'closed' ? 'Z report' : 'X report'}</Button> },
      ]} />
      {open && <DayReportDialog id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function DayReportDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const q = useQuery({ queryKey: ['fiscal-days', id], queryFn: () => api.fiscal.day(id) });
  return (
    <Modal title={q.data ? `Fiscal day ${q.data.fiscal_day_no}` : 'Fiscal day'} onClose={onClose}
      footer={<><Button disabled={!q.data} onClick={() => q.data && printZReport(q.data).catch((e) => toast.error(errorMessage(e)))}>Print</Button><Button variant="primary" onClick={onClose}>Close</Button></>}>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} /> : !q.data ? <Spinner /> : <ZReportView r={q.data} />}
    </Modal>
  );
}

/* ---------------------------------------------------------------- receipts */

function ReceiptsList() {
  const api = useApi();
  const money = useMoney();
  const [status, setStatus] = useState('');
  const q = useQuery({ queryKey: ['fiscal-receipts', status], queryFn: () => api.fiscal.receipts({ status: status || undefined, limit: 200 }) });
  return (
    <div className="stack">
      <div className="row">
        <SelectField label="Show" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All receipts</option>
          <option value="pending">Waiting to send</option>
          <option value="submitted">Accepted</option>
          <option value="rejected">Rejected</option>
        </SelectField>
      </div>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : !q.data ? <Spinner /> : !q.data.length ? <EmptyState title="No receipts">Fiscal receipts appear here as sales are made.</EmptyState> : (
        <DataTable caption="Fiscal receipts" rows={q.data} rowKey={(r) => r.id} columns={[
          { key: 'd', header: 'Date', render: (r) => r.receipt_date.replace('T', ' ') },
          { key: 'n', header: 'Invoice no.', render: (r) => <span className="mono">{r.fiscal_day_no}/{r.receipt_counter} · {r.receipt_global_no}</span> },
          { key: 't', header: 'Type', render: (r) => (r.receipt_type === 'CREDITNOTE' ? `Credit note (${r.source_type})` : 'Tax invoice') },
          { key: 's', header: 'Sale', render: (r) => `#${r.sale_number}` },
          { key: 'v', header: 'Verification code', render: (r) => <span className="mono">{r.verification_code}</span> },
          { key: 'a', header: 'Total', align: 'right', render: (r) => money(r.receipt_total) },
          { key: 'x', header: 'Status', render: (r) => (
            <>
              <FiscalStatusBadge status={r.status} error={r.error_message} />
              {r.validation_errors?.length ? <div className="muted" style={{ fontSize: 12 }}>{r.validation_errors.map((e) => `${e.errorCode}: ${e.errorMessage}`).join('; ')}</div> : null}
              {r.status !== 'submitted' && r.error_message && !r.validation_errors?.length && <div className="muted" style={{ fontSize: 12 }}>{r.error_message}</div>}
            </>
          ) },
        ]} />
      )}
    </div>
  );
}
