/** Products → Import and Export: bring a product list in from Excel/CSV, or take it out in the same layout. */
import { P, type ProductImportReport, type ProductImportRow, type ProductImportRowResult } from '@chimppos/core';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/errors';
import { useLocations } from '../lib/hooks';
import { exportGrid, exportWidths, readRows, templateGrid, COLUMNS } from '../lib/productImport';
import { useApi, useAuth } from '../lib/session';
import { XLSX_TYPE, downloadFile, readSheetFile, toCsv, writeXlsx } from '../lib/sheet';
import { Alert, Badge, Button, CheckField, DataTable, Modal, SelectField } from '../ui';
import { useToast } from '../ui/toast';

const today = () => new Date().toISOString().slice(0, 10);
const n = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;

export function ExportButton() {
  const api = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const { items } = await api.products.export();
      const where = await downloadFile(writeXlsx(exportGrid(items), { sheet: 'Products', widths: exportWidths() }), `products-${today()}.xlsx`, XLSX_TYPE);
      toast.success(`${n(items.length, 'item')} exported${where ? ` to ${where}` : ''}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return <Button onClick={run} loading={busy}>Export</Button>;
}

const ACTION: Record<ProductImportRowResult['action'], { label: string; tone: 'success' | 'info' | 'danger' | 'neutral' }> = {
  new_product: { label: 'New', tone: 'success' },
  new_variant: { label: 'New variant', tone: 'success' },
  update: { label: 'Update', tone: 'info' },
  unchanged: { label: 'No change', tone: 'neutral' },
  error: { label: 'Error', tone: 'danger' },
};

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  async function saveTemplate(data: Uint8Array | string, name: string, type: string) {
    try {
      const where = await downloadFile(data, name, type);
      if (where) toast.success(`Template saved to ${where}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  const locations = useLocations();
  const branches = (locations.data ?? []).filter((l) => l.is_active);
  const fileRef = useRef<HTMLInputElement>(null);
  const [locationId, setLocationId] = useState('');
  const [file, setFile] = useState<{ name: string; rows: ProductImportRow[]; ignored: string[]; hadOnHand: boolean } | null>(null);
  const [report, setReport] = useState<ProductImportReport | null>(null);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [busy, setBusy] = useState<'read' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const branch = locationId || (branches.length === 1 ? String(branches[0]!.id) : '');

  async function validate(rows: ProductImportRow[], loc: string) {
    return api.products.import({ mode: 'validate', rows, location_id: loc ? Number(loc) : undefined });
  }

  async function choose(f: File | undefined) {
    if (!f) return;
    setError(null);
    setReport(null);
    setBusy('read');
    try {
      const read = readRows(await readSheetFile(f));
      setFile({ name: f.name, ...read });
      setReport(await validate(read.rows, branch));
      setProblemsOnly(false);
    } catch (e) {
      setFile(null);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function changeBranch(v: string) {
    setLocationId(v);
    if (!file) return;
    setBusy('read');
    try { setReport(await validate(file.rows, v)); } catch (e) { setError(errorMessage(e)); } finally { setBusy(null); }
  }

  async function apply() {
    if (!file) return;
    setBusy('apply');
    setError(null);
    try {
      const r = await api.products.import({ mode: 'apply', rows: file.rows, location_id: branch ? Number(branch) : undefined });
      if (!r.applied) { setReport(r); setError('Nothing was imported: some rows have errors.'); return; }
      await Promise.all(['products', 'categories', 'stock', 'catalog'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      const s = r.summary;
      const parts = [s.new_products && n(s.new_products, 'new product'), s.new_variants && n(s.new_variants, 'new variant'), s.updated && `${s.updated} updated`].filter(Boolean);
      toast.success(parts.length ? `Imported: ${parts.join(', ')}` : 'Nothing needed changing');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const s = report?.summary;
  const toSave = s ? s.new_products + s.new_variants + s.updated : 0;
  const shown = useMemo(() => (report?.rows ?? []).filter((r) => !problemsOnly || r.errors.length || r.warnings.length), [report, problemsOnly]);
  const hasStock = !!file?.rows.some((r) => r.opening_stock);

  return (
    <Modal title="Import products" onClose={onClose} wide
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        {report && <Button variant="primary" onClick={apply} loading={busy === 'apply'} disabled={!!s?.errors || !toSave || busy === 'read'}>
          {s?.errors ? 'Fix the errors first' : toSave ? `Import ${toSave} ${toSave === 1 ? 'item' : 'items'}` : 'Nothing to import'}
        </Button>}
      </>}>
      <div className="stack import-dialog">
        {!report && (
          <div className="stack">
            <p style={{ margin: 0 }}>
              Put your products in a spreadsheet with these columns, one row per item (a size or colour is a row of its
              own, with the product name repeated):
            </p>
            <p className="mono import-columns">{COLUMNS.map((c) => c.heading).join(' · ')}</p>
            <ul className="muted import-rules">
              <li>Only <strong>Product</strong> and <strong>Price</strong> are needed for a new item. Unit is <em>each</em> unless you say <em>kg</em>, <em>l</em>, <em>m</em>…</li>
              <li>A row whose SKU, barcode or name is already in the shop <strong>updates</strong> that item; empty cells leave it as it is.</li>
              <li>Categories that don’t exist yet are created. Cost is excluding VAT. VAT is the tax code (A, B, C…), blank for the usual rate.</li>
              <li>Opening stock is only for new items. You see every change before anything is saved.</li>
            </ul>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Button onClick={() => void saveTemplate(writeXlsx(templateGrid(), { sheet: 'Products', widths: COLUMNS.map((c) => c.width) }), 'chimppos-products-template.xlsx', XLSX_TYPE)}>Download template (Excel)</Button>
              <Button small variant="ghost" onClick={() => void saveTemplate(toCsv(templateGrid()), 'chimppos-products-template.csv', 'text/csv;charset=utf-8')}>or CSV</Button>
            </div>
          </div>
        )}

        <div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div className="field">
            <label htmlFor="import-file">Spreadsheet</label>
            <input id="import-file" ref={fileRef} type="file" accept=".xlsx,.xlsm,.csv,.txt,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => void choose(e.target.files?.[0])} disabled={!!busy} />
          </div>
          {(branches.length > 1 || hasStock) && can(P.inventoryAdjust) && (
            <SelectField label="Opening stock goes into" value={branch} onChange={(e) => void changeBranch(e.target.value)} disabled={!!busy || branches.length < 2}>
              {branches.length > 1 && <option value="">Choose the branch…</option>}
              {branches.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SelectField>
          )}
        </div>
        {busy === 'read' && <p className="muted" role="status">Checking {file?.name ?? 'the file'}…</p>}
        {error && <Alert>{error}</Alert>}

        {report && s && file && (
          <>
            <div className="import-summary" role="status" aria-label="Import summary">
              <strong>{file.name}</strong> · {file.rows.length} rows:
              {s.new_products > 0 && <Badge tone="success">{n(s.new_products, 'new product')}</Badge>}
              {s.new_variants > 0 && <Badge tone="success">{n(s.new_variants, 'new variant')}</Badge>}
              {s.updated > 0 && <Badge tone="info">{n(s.updated, 'update')}</Badge>}
              {s.unchanged > 0 && <Badge>{s.unchanged} unchanged</Badge>}
              {s.errors > 0 && <Badge tone="danger">{s.errors} with {s.errors === 1 ? 'an error' : 'errors'}</Badge>}
              {s.warnings > 0 && <Badge tone="warn">{s.warnings} with {s.warnings === 1 ? 'a note' : 'notes'}</Badge>}
            </div>
            {s.categories_created.length > 0 && <p className="muted" style={{ margin: 0 }}>New categories: {s.categories_created.join(', ')}</p>}
            {file.ignored.length > 0 && <p className="muted" style={{ margin: 0 }}>Columns ignored (not understood): {file.ignored.join(', ')}</p>}
            {file.hadOnHand && <p className="muted" style={{ margin: 0 }}>The “On hand” column is for reading only: stock is not changed by it.</p>}
            {s.errors > 0 && <Alert>Nothing is saved while a row has an error. Fix those rows in your spreadsheet, save it, and choose it again.</Alert>}
            {(s.errors > 0 || s.warnings > 0) && <CheckField label="Show only rows with errors or notes" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} />}
            <div className="import-preview">
              <DataTable caption="What the import will do" rows={shown.slice(0, 500)} rowKey={(r) => String(r.line)}
                columns={[
                  { key: 'l', header: 'Row', align: 'right', render: (r) => r.line },
                  { key: 'a', header: '', render: (r) => <Badge tone={ACTION[r.action].tone}>{ACTION[r.action].label}</Badge> },
                  { key: 'p', header: 'Item', render: (r) => <>{r.product}{r.variant && <span className="muted"> · {r.variant}</span>}</> },
                  { key: 'd', header: 'Details', render: (r) => (
                    <div className="import-notes">
                      {r.errors.map((m, i) => <div key={'e' + i} className="err">{m}</div>)}
                      {r.warnings.map((m, i) => <div key={'w' + i} className="warn">{m}</div>)}
                      {r.changes.length > 0 && <div className="muted">{r.changes.join(' · ')}</div>}
                    </div>
                  ) },
                ]} />
              {shown.length > 500 && <p className="muted">Showing the first 500 of {shown.length} rows.</p>}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
