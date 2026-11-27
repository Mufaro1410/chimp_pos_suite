import { P, d, isDecimalString, type TaxRate, type TaxSettings } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { useApi, useAuth, useClient } from '../lib/session';
import { taxLabel, useTaxRates } from '../lib/tax';
import { Alert, Badge, Button, Card, CheckField, DataTable, ErrorBox, Modal, Spinner, TextField } from '../ui';
import { useToast } from '../ui/toast';

/** VAT registration, how prices are entered, and the shop's VAT categories. */
export function TaxSettingsCard() {
  const api = useApi();
  const s = useQuery({ queryKey: ['tax-settings'], queryFn: () => api.tax.settings() });
  if (s.isError) return <ErrorBox message={errorMessage(s.error)} onRetry={() => s.refetch()} />;
  if (!s.data) return <Spinner />;
  return (
    <Card title="VAT">
      <div className="stack">
        <TaxForm key={s.data.version} settings={s.data} />
        <TaxRatesTable />
      </div>
    </Card>
  );
}

function TaxForm({ settings }: { settings: TaxSettings }) {
  const api = useApi();
  const { can } = useAuth();
  const { auth } = useClient();
  const toast = useToast();
  const qc = useQueryClient();
  const canEdit = can(P.settingsManage);
  const [f, setF] = useState({ reg: settings.vat_registered, tin: settings.tin ?? '', vat: settings.vat_number ?? '', incl: settings.prices_include_tax });
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.tax.updateSettings({ expected_version: settings.version, vat_registered: f.reg, tin: f.tin.trim() || null, vat_number: f.vat.trim() || null, prices_include_tax: f.incl }),
    onSuccess: async () => {
      toast.success('VAT settings saved');
      void qc.invalidateQueries({ queryKey: ['tax-settings'] });
      await auth.reloadUser().catch(() => undefined);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  function save() {
    setError(null);
    if (f.tin.trim() && !/^\d{10}$/.test(f.tin.trim())) return setError('The TIN is 10 digits.');
    if (f.vat.trim() && !/^\d{9}$/.test(f.vat.trim())) return setError('The VAT number is 9 digits.');
    if (f.reg && (!f.tin.trim() || !f.vat.trim())) return setError('A VAT-registered shop needs its TIN and VAT number.');
    m.mutate();
  }
  return (
    <div className="stack">
      {error && <Alert>{error}</Alert>}
      <CheckField label="This shop is registered for VAT" checked={f.reg} disabled={!canEdit} onChange={(e) => setF({ ...f, reg: e.target.checked })} />
      <div className="form-grid">
        <TextField label="TIN" className="mono" inputMode="numeric" value={f.tin} disabled={!canEdit} hint="Taxpayer number from ZIMRA, 10 digits" onChange={(e) => setF({ ...f, tin: e.target.value })} />
        <TextField label="VAT number" className="mono" inputMode="numeric" value={f.vat} disabled={!canEdit} hint="9 digits" onChange={(e) => setF({ ...f, vat: e.target.value })} />
      </div>
      <CheckField label="Selling prices already include VAT" checked={f.incl} disabled={!canEdit} onChange={(e) => setF({ ...f, incl: e.target.checked })} />
      <p className="muted" style={{ margin: 0 }}>
        {f.incl ? 'The price on the shelf is what the customer pays; VAT is worked out from it.' : 'VAT is added on top of the selling price at the till.'}
        {!f.reg && ' While the shop is not VAT-registered, no VAT is charged or shown.'}
      </p>
      {canEdit && <div><Button variant="primary" loading={m.isPending} onClick={save}>Save VAT settings</Button></div>}
    </div>
  );
}

function TaxRatesTable() {
  const { can } = useAuth();
  const rates = useTaxRates();
  const [editing, setEditing] = useState<TaxRate | 'new' | null>(null);
  const canEdit = can(P.settingsManage);
  return (
    <div className="stack">
      <div className="spread">
        <h3 style={{ margin: 0 }}>VAT categories</h3>
        {canEdit && <Button small onClick={() => setEditing('new')}>Add category</Button>}
      </div>
      <p className="muted" style={{ margin: 0 }}>Every product uses the default category unless you choose another one on the product.</p>
      <DataTable
        caption="VAT categories"
        rows={rates.data ?? []}
        rowKey={(r) => r.id}
        columns={[
          { key: 'c', header: 'Code', render: (r) => <span className="mono">{r.code}</span> },
          { key: 'n', header: 'Name', render: (r) => <>{r.name} {r.is_default && <Badge tone="info">Default</Badge>}</> },
          { key: 'p', header: 'Rate', render: (r) => (r.percent === null ? 'Exempt' : `${d(r.percent).toFixed()}%`) },
          { key: 's', header: 'Status', render: (r) => (r.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>) },
          { key: 'a', header: '', render: (r) => canEdit && <Button small onClick={() => setEditing(r)}>Edit</Button> },
        ]}
      />
      {editing && <RateDialog rate={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function RateDialog({ rate, onClose }: { rate: TaxRate | null; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({
    code: rate?.code ?? '', name: rate?.name ?? '', exempt: rate ? rate.percent === null : false,
    percent: rate?.percent != null ? d(rate.percent).toFixed() : '', def: rate?.is_default ?? false, active: rate?.is_active ?? true,
  });
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => {
      const percent = f.exempt ? null : d(f.percent).toFixed();
      return rate
        ? api.tax.updateRate(rate.id, { expected_version: rate.version, name: f.name.trim(), percent, is_default: f.def, is_active: f.active })
        : api.tax.createRate({ code: f.code.trim().toUpperCase(), name: f.name.trim(), percent, is_default: f.def });
    },
    onSuccess: () => { toast.success('VAT category saved'); void qc.invalidateQueries({ queryKey: ['tax-rates'] }); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function save() {
    setError(null);
    if (!rate && !/^[A-Za-z0-9]{1,3}$/.test(f.code.trim())) return setError('The code is 1–3 letters or digits, e.g. A.');
    if (!f.name.trim()) return setError('Enter a name.');
    if (!f.exempt && (!isDecimalString(f.percent) || d(f.percent).gt(100))) return setError('Enter the rate as a percentage, e.g. 15.5.');
    m.mutate();
  }
  return (
    <Modal title={rate ? `Edit category ${rate.code}` : 'Add VAT category'} onClose={onClose}>
      <div className="stack" aria-label="VAT category">
        {error && <Alert>{error}</Alert>}
        {rate && <p className="muted" style={{ margin: 0 }}>Changing a rate affects new sales only. Receipts already issued keep the rate they were sold at ({taxLabel(rate)}).</p>}
        <div className="form-grid">
          <TextField label="Code" className="mono" value={f.code} disabled={!!rate} onChange={(e) => setF({ ...f, code: e.target.value })} hint="Printed next to each item" />
          <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <TextField label="Rate %" inputMode="decimal" value={f.exempt ? '' : f.percent} disabled={f.exempt} onChange={(e) => setF({ ...f, percent: e.target.value })} />
          <div className="field"><span className="label">Exempt</span><CheckField label="Exempt from VAT" checked={f.exempt} onChange={(e) => setF({ ...f, exempt: e.target.checked })} /></div>
        </div>
        <CheckField label="Default category for products" checked={f.def} onChange={(e) => setF({ ...f, def: e.target.checked })} />
        {rate && <CheckField label="Active" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={m.isPending} onClick={save}>Save</Button>
        </div>
      </div>
    </Modal>
  );
}
