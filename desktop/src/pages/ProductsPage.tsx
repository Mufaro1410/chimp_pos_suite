import { ApiError, P, d, formatQty, isDecimalString, type Product, type ProductInput, type Variant, type VariantInput } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { errorMessage } from '../lib/errors';
import { useCategories, useMoney, useUnits } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { ExportButton, ImportDialog } from './ProductImport';
import { Alert, Badge, Button, CheckField, ConfirmDialog, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SearchInput, SelectField, Tabs, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { taxLabel, useTaxMode, useTaxRates } from '../lib/tax';
import { OfflineProducts, useIsOffline } from './OfflineViews';

function TaxSelect({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const rates = useTaxRates();
  const def = (rates.data ?? []).find((r) => r.is_default);
  return (
    <SelectField label="VAT rate" value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} hint="Leave on the shop default unless this item is zero-rated or exempt.">
      <option value="">Shop default{def ? ` (${taxLabel(def)})` : ''}</option>
      {(rates.data ?? []).filter((r) => r.is_active || String(r.id) === value).map((r) => <option key={r.id} value={r.id}>{taxLabel(r)} · {r.name}</option>)}
    </SelectField>
  );
}

/** Online: the full page. Offline (desktop app): a read-only look-up from this computer's copy. */
export function ProductsPage() {
  return useIsOffline() ? <OfflineProducts /> : <ProductsPageOnline />;
}

function ProductsPageOnline() {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const categories = useCategories();
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [importing, setImporting] = useState(false);

  const q = useQuery({
    queryKey: ['products', { search, categoryId, page, pageSize }],
    queryFn: ({ signal }) => api.products.page({ search, categoryId: categoryId ? Number(categoryId) : undefined, page, pageSize, signal }),
    placeholderData: keepPreviousData,
  });
  const onSearch = useCallback((v: string) => { setSearch(v); setPage(0); }, []);
  const catName = useMemo(() => new Map((categories.data ?? []).map((c) => [c.id, c.name])), [categories.data]);

  return (
    <>
      <PageHeader title="Products" subtitle="What you sell. Each product has one or more variants (sizes, flavours…) with their own price and stock."
        actions={<>
          {can(P.productsView) && <ExportButton />}
          {can(P.productsCreate) && <Button onClick={() => setImporting(true)}>Import</Button>}
          {can(P.productsCreate) && <Button variant="primary" onClick={() => setEditing('new')}>New product</Button>}
        </>} />
      <div className="filters">
        <SearchInput value={search} onChange={onSearch} placeholder="Search by name, SKU or barcode" label="Search products" />
        <div className="field">
          <label htmlFor="cat-filter">Category</label>
          <select id="cat-filter" className="input" value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setPage(0); }}>
            <option value="">All categories</option>
            {(categories.data ?? []).filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      </div>
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <>
            <DataTable
              caption="Products"
              loading={q.isPending}
              rows={q.data?.items}
              rowKey={(p) => p.id}
              onRowClick={(p) => setEditing(p.id)}
              empty={<EmptyState title={search || categoryId ? 'No products match your search' : 'No products yet'}>{!search && !categoryId && can(P.productsCreate) && 'Create your first product to start selling.'}</EmptyState>}
              columns={[
                { key: 'name', header: 'Product', render: (p) => <><strong>{p.name}</strong>{p.description && <div className="muted" style={{ fontSize: 12 }}>{p.description}</div>}</> },
                { key: 'cat', header: 'Category', render: (p) => (p.category_id ? catName.get(p.category_id) ?? '—' : '—') },
                { key: 'sku', header: 'SKU', render: (p) => <span className="mono">{defaultVariant(p)?.sku ?? '—'}</span> },
                { key: 'var', header: 'Variants', align: 'right', render: (p) => p.variants.filter((v) => v.is_active).length },
                { key: 'price', header: 'Price', align: 'right', render: (p) => priceRange(p, money) },
                { key: 'trk', header: 'Stock', render: (p) => (p.track_inventory ? <Badge tone="info">Tracked</Badge> : <Badge>Not tracked</Badge>) },
              ]}
            />
            <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(0); }} busy={q.isFetching} />
          </>
        )}
      </div>
      {editing !== null && <ProductDialog productId={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

const defaultVariant = (p: Product): Variant | undefined => p.variants.find((v) => v.is_default) ?? p.variants[0];

function priceRange(p: Product, money: (v: string) => string): string {
  const prices = p.variants.filter((v) => v.is_active).map((v) => d(v.selling_price));
  if (!prices.length) return '—';
  const min = prices.reduce((a, b) => (a.lt(b) ? a : b));
  const max = prices.reduce((a, b) => (a.gt(b) ? a : b));
  return min.eq(max) ? money(min.toFixed()) : `${money(min.toFixed())} – ${money(max.toFixed())}`;
}

/* ------------------------------------------------------------------ dialog */

function ProductDialog({ productId, onClose }: { productId: number | null; onClose: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const [tab, setTab] = useState<'details' | 'variants'>('details');
  const [confirmArchive, setConfirmArchive] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const isNew = productId === null;
  const product = useQuery({ queryKey: ['product', productId], enabled: !isNew, queryFn: () => api.products.get(productId!) });

  const archive = useMutation({
    mutationFn: () => api.products.archive(productId!),
    onSuccess: () => { toast.success('Product archived'); void qc.invalidateQueries({ queryKey: ['products'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const title = isNew ? 'New product' : product.data?.name ?? 'Product';
  return (
    <Modal title={title} onClose={onClose} wide>
      {!isNew && (
        <Tabs tabs={[{ id: 'details', label: 'Details' }, { id: 'variants', label: 'Variants' }]} value={tab} onChange={setTab} />
      )}
      {!isNew && product.isPending && <div className="muted">Loading…</div>}
      {!isNew && product.isError && <ErrorBox message={errorMessage(product.error)} onRetry={() => product.refetch()} />}
      {(isNew || product.data) && tab === 'details' && (
        <ProductForm
          product={product.data}
          readOnly={!isNew && !can(P.productsUpdate)}
          onSaved={() => { void qc.invalidateQueries({ queryKey: ['products'] }); void qc.invalidateQueries({ queryKey: ['product', productId] }); if (isNew) onClose(); }}
          onCancel={onClose}
          extra={!isNew && can(P.productsArchive) ? <Button variant="danger" onClick={() => setConfirmArchive(true)}>Archive product</Button> : null}
        />
      )}
      {product.data && tab === 'variants' && <VariantsPanel product={product.data} />}
      {confirmArchive && (
        <ConfirmDialog title="Archive this product?" danger confirmLabel="Archive" busy={archive.isPending}
          message="Archived products are hidden from lists and can no longer be sold. Existing sales history is kept." onConfirm={() => archive.mutate()} onClose={() => setConfirmArchive(false)} />
      )}
    </Modal>
  );
}

interface FormState { name: string; description: string; categoryId: string; track: boolean; vName: string; sku: string; barcode: string; unitId: string; price: string; cost: string; reorder: string; taxRateId: string }

function ProductForm({ product, readOnly, onSaved, onCancel, extra }: { product?: Product; readOnly: boolean; onSaved: () => void; onCancel: () => void; extra?: React.ReactNode }) {
  const api = useApi();
  const toast = useToast();
  const units = useUnits();
  const categories = useCategories();
  const dv = product ? defaultVariant(product) : undefined;
  const costLabel = useTaxMode().vatRegistered ? 'Cost price (excl. VAT)' : 'Cost price';
  const [f, setF] = useState<FormState>({
    name: product?.name ?? '', description: product?.description ?? '', categoryId: product?.category_id ? String(product.category_id) : '', track: product?.track_inventory ?? true,
    vName: dv?.name ?? 'Default', sku: dv?.sku ?? '', barcode: dv?.barcode ?? '', unitId: dv ? String(dv.unit_id) : '', price: dv ? d(dv.selling_price).toFixed() : '', cost: dv?.cost_price ? d(dv.cost_price).toFixed() : '', reorder: dv?.reorder_level ? d(dv.reorder_level).toFixed() : '', taxRateId: dv?.tax_rate_id ? String(dv.tax_rate_id) : '',
  });
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));

  const save = useMutation({
    mutationFn: async () => {
      const prod: ProductInput = { name: f.name.trim(), description: f.description.trim() || null, category_id: f.categoryId ? Number(f.categoryId) : null, track_inventory: f.track };
      const variant: VariantInput = { name: f.vName.trim(), sku: f.sku.trim() || null, barcode: f.barcode.trim() || null, unit_id: Number(f.unitId), selling_price: d(f.price).toFixed(), cost_price: f.cost.trim() ? d(f.cost).toFixed() : null, tax_rate_id: f.taxRateId ? Number(f.taxRateId) : null, reorder_level: f.reorder.trim() ? d(f.reorder).toFixed() : null };
      return product ? api.products.update(product.id, prod, variant) : api.products.create(prod, variant);
    },
    onSuccess: () => { toast.success(product ? 'Product saved' : 'Product created'); onSaved(); },
    onError: (e) => setFormError(errorMessage(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const er: typeof errors = {};
    if (!f.name.trim()) er.name = 'Required';
    if (!f.vName.trim()) er.vName = 'Required';
    if (!f.unitId) er.unitId = 'Choose a unit';
    if (!isDecimalString(f.price)) er.price = 'Enter a number such as 2.50';
    if (f.cost.trim() && !isDecimalString(f.cost)) er.cost = 'Enter a number such as 1.20';
    if (f.reorder.trim() && !isDecimalString(f.reorder, 4)) er.reorder = 'Enter a number such as 6';
    setErrors(er);
    if (Object.keys(er).length === 0) save.mutate();
  }

  return (
    <form noValidate onSubmit={submit} className="stack" aria-label={product ? 'Edit product' : 'New product'}>
      {formError && <Alert>{formError}</Alert>}
      <div className="form-grid">
        <TextField label="Product name" value={f.name} error={errors.name} onChange={(e) => set('name', e.target.value)} disabled={readOnly} className="full" required />
        <TextAreaField label="Description" value={f.description} onChange={(e) => set('description', e.target.value)} disabled={readOnly} className="full" />
        <SelectField label="Category" value={f.categoryId} onChange={(e) => set('categoryId', e.target.value)} disabled={readOnly}>
          <option value="">None</option>
          {(categories.data ?? []).filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </SelectField>
        <div className="field"><span className="label">Stock</span><CheckField label="Track stock quantities" checked={f.track} onChange={(e) => set('track', e.target.checked)} disabled={readOnly} /></div>
      </div>
      <h3>{product ? 'Default variant' : 'First variant'}</h3>
      <div className="form-grid">
        <TextField label="Variant name" value={f.vName} error={errors.vName} onChange={(e) => set('vName', e.target.value)} disabled={readOnly} hint='e.g. "500 ml" or "Default"' />
        <SelectField label="Unit" value={f.unitId} error={errors.unitId} onChange={(e) => set('unitId', e.target.value)} disabled={readOnly}>
          <option value="">Choose…</option>
          {(units.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.symbol})</option>)}
        </SelectField>
        <TextField label="SKU" value={f.sku} onChange={(e) => set('sku', e.target.value)} disabled={readOnly} className="mono" />
        <TextField label="Barcode" value={f.barcode} onChange={(e) => set('barcode', e.target.value)} disabled={readOnly} className="mono" />
        <TextField label="Selling price" inputMode="decimal" value={f.price} error={errors.price} onChange={(e) => set('price', e.target.value)} disabled={readOnly} />
        <TextField label={costLabel} inputMode="decimal" value={f.cost} error={errors.cost} onChange={(e) => set('cost', e.target.value)} disabled={readOnly} hint={product ? COST_HINT : 'Optional. Deliveries keep it up to date after this.'} />
        <TextField label="Reorder at" inputMode="decimal" value={f.reorder} error={errors.reorder} onChange={(e) => set('reorder', e.target.value)} disabled={readOnly} hint="Optional. At or below this (all locations together) it shows as low on stock." />
        <TaxSelect value={f.taxRateId} onChange={(v) => set('taxRateId', v)} disabled={readOnly} />
      </div>
      {dv && <CostHistory variantId={dv.id} />}
      <div className="spread">
        <div>{extra}</div>
        <div className="row">
          <Button onClick={onCancel}>{readOnly ? 'Close' : 'Cancel'}</Button>
          {!readOnly && <Button variant="primary" type="submit" loading={save.isPending}>{product ? 'Save changes' : 'Create product'}</Button>}
        </div>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- variants */

function VariantsPanel({ product }: { product: Product }) {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const toast = useToast();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Variant | 'new' | null>(null);
  const [removing, setRemoving] = useState<Variant | null>(null);
  const canEdit = can(P.productsUpdate);

  const refresh = () => { void qc.invalidateQueries({ queryKey: ['product', product.id] }); void qc.invalidateQueries({ queryKey: ['products'] }); };
  const deactivate = useMutation({
    mutationFn: (v: Variant) => api.products.variants.deactivate(product.id, v.id),
    onSuccess: () => { toast.success('Variant deactivated'); setRemoving(null); refresh(); },
    onError: (e) => { toast.error(errorMessage(e)); setRemoving(null); },
  });

  return (
    <div className="stack">
      <div className="spread"><p className="muted" style={{ margin: 0 }}>Each variant is sold, priced and counted separately.</p>{canEdit && <Button variant="primary" onClick={() => setEditing('new')}>Add variant</Button>}</div>
      <div className="card">
        <DataTable
          caption="Variants"
          rows={product.variants}
          rowKey={(v) => v.id}
          columns={[
            { key: 'n', header: 'Variant', render: (v) => <>{v.name} {v.is_default && <Badge tone="info">Default</Badge>}</> },
            { key: 'sku', header: 'SKU', render: (v) => <span className="mono">{v.sku ?? '—'}</span> },
            { key: 'bc', header: 'Barcode', render: (v) => <span className="mono">{v.barcode ?? '—'}</span> },
            { key: 'u', header: 'Unit', render: (v) => v.unit_symbol || v.unit_code },
            { key: 'p', header: 'Price', align: 'right', render: (v) => money(v.selling_price) },
            { key: 'c', header: 'Cost', align: 'right', render: (v) => (v.cost_price ? money(v.cost_price) : '—') },
            { key: 's', header: 'Status', render: (v) => (v.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>) },
            { key: 'a', header: '', render: (v) => canEdit && (
              <div className="row">
                <Button small onClick={() => setEditing(v)}>Edit</Button>
                {v.is_active && !v.is_default && <Button small variant="ghost" onClick={() => setRemoving(v)}>Deactivate</Button>}
              </div>
            ) },
          ]}
        />
      </div>
      {editing && <VariantDialog productId={product.id} variant={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
      {removing && <ConfirmDialog title={`Deactivate “${removing.name}”?`} danger confirmLabel="Deactivate" busy={deactivate.isPending} message="It can no longer be sold. Stock history is kept." onConfirm={() => deactivate.mutate(removing)} onClose={() => setRemoving(null)} />}
    </div>
  );
}

function VariantDialog({ productId, variant, onClose, onSaved }: { productId: number; variant: Variant | null; onClose: () => void; onSaved: () => void }) {
  const api = useApi();
  const toast = useToast();
  const units = useUnits();
  const costLabel = useTaxMode().vatRegistered ? 'Cost price (excl. VAT)' : 'Cost price';
  const [f, setF] = useState({ name: variant?.name ?? '', sku: variant?.sku ?? '', barcode: variant?.barcode ?? '', unitId: variant ? String(variant.unit_id) : '', price: variant ? d(variant.selling_price).toFixed() : '', cost: variant?.cost_price ? d(variant.cost_price).toFixed() : '', reorder: variant?.reorder_level ? d(variant.reorder_level).toFixed() : '', taxRateId: variant?.tax_rate_id ? String(variant.tax_rate_id) : '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const v: VariantInput = { name: f.name.trim(), sku: f.sku.trim() || null, barcode: f.barcode.trim() || null, unit_id: Number(f.unitId), selling_price: d(f.price).toFixed(), cost_price: f.cost.trim() ? d(f.cost).toFixed() : null, tax_rate_id: f.taxRateId ? Number(f.taxRateId) : null, reorder_level: f.reorder.trim() ? d(f.reorder).toFixed() : null };
      return variant ? api.products.variants.update(productId, variant.id, { ...v, expected_version: variant.version }) : api.products.variants.create(productId, v);
    },
    onSuccess: () => { toast.success(variant ? 'Variant saved' : 'Variant added'); onSaved(); },
    onError: (e) => setFormError(e instanceof ApiError && e.code === 'ALREADY_EXISTS' ? 'That SKU or barcode is already used by another variant.' : errorMessage(e)),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const er: Record<string, string> = {};
    if (!f.name.trim()) er.name = 'Required';
    if (!f.unitId) er.unitId = 'Choose a unit';
    if (!isDecimalString(f.price)) er.price = 'Enter a number such as 2.50';
    if (f.cost.trim() && !isDecimalString(f.cost)) er.cost = 'Enter a number such as 1.20';
    if (f.reorder.trim() && !isDecimalString(f.reorder, 4)) er.reorder = 'Enter a number such as 6';
    setErrors(er);
    if (!Object.keys(er).length) save.mutate();
  }

  return (
    <Modal title={variant ? `Edit ${variant.name}` : 'Add variant'} onClose={onClose}>
      <form noValidate onSubmit={submit} className="stack" aria-label="Variant">
        {formError && <Alert>{formError}</Alert>}
        <div className="form-grid">
          <TextField label="Variant name" value={f.name} error={errors.name} onChange={(e) => setF({ ...f, name: e.target.value })} className="full" autoFocus />
          <SelectField label="Unit" value={f.unitId} error={errors.unitId} onChange={(e) => setF({ ...f, unitId: e.target.value })}>
            <option value="">Choose…</option>
            {(units.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.symbol})</option>)}
          </SelectField>
          <span />
          <TextField label="SKU" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} className="mono" />
          <TextField label="Barcode" value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} className="mono" />
          <TextField label="Selling price" inputMode="decimal" value={f.price} error={errors.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
          <TextField label={costLabel} inputMode="decimal" value={f.cost} error={errors.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} hint={variant ? COST_HINT : undefined} />
          <TextField label="Reorder at" inputMode="decimal" value={f.reorder} error={errors.reorder} onChange={(e) => setF({ ...f, reorder: e.target.value })} hint="Optional. At or below this it shows as low on stock." />
          <TaxSelect value={f.taxRateId} onChange={(v) => setF({ ...f, taxRateId: v })} />
        </div>
        {variant && <CostHistory variantId={variant.id} />}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" loading={save.isPending}>{variant ? 'Save' : 'Add variant'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export { formatQty };

const COST_HINT = 'The average cost of what is in stock: deliveries and returns update it. Change it only to correct it.';
const WHY: Record<string, string> = {
  delivery: 'Delivery', customer_return: 'Customer return', sale_void: 'Voided sale', manual: 'Changed by hand',
  import: 'Product import', new_product: 'New product',
};

interface CostChange {
  id: number; reason: string; old_cost: string | null; new_cost: string | null; quantity: string | null; unit_cost: string | null;
  on_hand_before: string | null; changed_by_name: string | null; created_at: string;
}

/** How a variant's cost has changed (newest first); only for people who see reports. */
function CostHistory({ variantId }: { variantId: number }) {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['cost-changes', variantId], enabled: open,
    queryFn: async () => (await api.reports.get('inventory/cost-changes', { variant_id: variantId, limit: 20 })) as unknown as { items: CostChange[] },
  });
  if (!can(P.reportsView)) return null;
  return (
    <details className="cost-history" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Cost history</summary>
      {q.isLoading ? <p className="muted">Loading…</p> : q.isError ? <ErrorBox message={errorMessage(q.error)} /> : (
        <DataTable caption="Cost history" rows={q.data?.items ?? []} rowKey={(c) => c.id}
          empty={<EmptyState title="No changes yet" />}
          columns={[
            { key: 'd', header: 'When', render: (c) => new Date(c.created_at).toLocaleString() },
            { key: 'w', header: 'Why', render: (c) => WHY[c.reason] ?? c.reason },
            { key: 'i', header: 'Came in', render: (c) => (c.quantity ? `${formatQty(c.quantity)} at ${money(c.unit_cost ?? '0')}` : '—') },
            { key: 'c', header: 'Cost', align: 'right', render: (c) => `${c.old_cost ? money(c.old_cost) : '—'} → ${c.new_cost ? money(c.new_cost) : '—'}` },
            { key: 'b', header: 'By', render: (c) => c.changed_by_name ?? '—' },
          ]} />
      )}
    </details>
  );
}
