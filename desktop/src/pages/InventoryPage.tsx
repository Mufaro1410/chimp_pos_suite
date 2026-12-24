import { TransfersTab } from './TransfersTab';
import { CountsTab } from './CountsTab';
import { P, d, formatQty, isDecimalString, uuid, type AdjustmentType, type Location, type StockRow, type Variant } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState, type FormEvent } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useLocations } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SearchInput, SelectField, Tabs, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { OfflineStock, useIsOffline } from './OfflineViews';

type Tab = 'stock' | 'movements' | 'transfers' | 'counts' | 'locations';

/** Online: the full page. Offline (desktop app): a read-only look-up from this computer's copy. */
export function InventoryPage() {
  return useIsOffline() ? <OfflineStock /> : <InventoryPageOnline />;
}

function InventoryPageOnline() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('stock');
  const [locationId, setLocationId] = useState('');
  const [variantFilter, setVariantFilter] = useState<{ id: number; label: string } | null>(null);
  const [adjust, setAdjust] = useState<{ row?: StockRow } | null>(null);
  const locations = useLocations();

  return (
    <>
      <PageHeader title="Inventory" subtitle="How much you hold, where, and every change that got it there."
        actions={can(P.inventoryAdjust) && <Button variant="primary" onClick={() => setAdjust({})}>Adjust stock</Button>} />
      <Tabs tabs={[{ id: 'stock', label: 'Stock levels' }, { id: 'movements', label: 'Movements' }, { id: 'transfers', label: 'Transfers' }, { id: 'counts', label: 'Counts' }, { id: 'locations', label: 'Locations' }]} value={tab} onChange={setTab} />
      {tab !== 'locations' && (
        <div className="filters">
          <div className="field">
            <label htmlFor="loc-filter">Location</label>
            <select id="loc-filter" className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All locations</option>
              {(locations.data ?? []).filter((l) => l.is_active).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
          {variantFilter && (
            <div className="row"><Badge tone="info">{variantFilter.label}</Badge><Button small variant="ghost" onClick={() => setVariantFilter(null)}>Clear filter</Button></div>
          )}
        </div>
      )}
      {tab === 'stock' && <StockTab locationId={locationId} variantId={variantFilter?.id} onAdjust={(row) => setAdjust({ row })} onHistory={(row) => { setVariantFilter({ id: row.variant_id, label: `${row.product_name} — ${row.variant_name}` }); setTab('movements'); }} />}
      {tab === 'movements' && <MovementsTab locationId={locationId} variantId={variantFilter?.id} />}
      {tab === 'transfers' && <TransfersTab locationId={locationId} />}
      {tab === 'counts' && <CountsTab locationId={locationId} />}
      {tab === 'locations' && <LocationsTab />}
      {adjust && <AdjustDialog preset={adjust.row} onClose={() => setAdjust(null)} />}
    </>
  );
}

/* ------------------------------------------------------------------- stock */

function StockTab({ locationId, variantId, onAdjust, onHistory }: { locationId: string; variantId?: number; onAdjust: (r: StockRow) => void; onHistory: (r: StockRow) => void }) {
  const api = useApi();
  const { can } = useAuth();
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const q = useQuery({
    queryKey: ['stock', { locationId, variantId, page, pageSize }],
    queryFn: ({ signal }) => api.inventory.stockPage({ locationId: locationId ? Number(locationId) : undefined, variantId, page, pageSize, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="card">
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <>
          <DataTable
            caption="Stock levels"
            loading={q.isPending}
            rows={q.data?.items}
            rowKey={(r) => `${r.location_id}-${r.variant_id}`}
            empty={<EmptyState title="No stock records">Products that track stock appear here once they exist.</EmptyState>}
            columns={[
              { key: 'p', header: 'Product', render: (r) => <><strong>{r.product_name}</strong><div className="muted" style={{ fontSize: 12 }}>{r.variant_name}{r.sku ? ` · ${r.sku}` : ''}</div></> },
              { key: 'l', header: 'Location', render: (r) => r.location_name },
              { key: 'h', header: 'On hand', align: 'right', render: (r) => `${formatQty(r.quantity_on_hand)} ${r.unit_code}` },
              { key: 'r', header: 'Reserved', align: 'right', render: (r) => formatQty(r.reserved_quantity) },
              { key: 'a', header: 'Available', align: 'right', render: (r) => (d(r.available_quantity).lte(0) ? <Badge tone="danger">{formatQty(r.available_quantity)} · out</Badge> : formatQty(r.available_quantity)) },
              { key: 'x', header: '', render: (r) => (
                <div className="row">
                  <Button small variant="ghost" onClick={() => onHistory(r)}>History</Button>
                  {can(P.inventoryAdjust) && <Button small onClick={() => onAdjust(r)}>Adjust</Button>}
                </div>
              ) },
            ]}
          />
          <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(0); }} busy={q.isFetching} />
        </>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- movements */

const MOVEMENT_LABEL: Record<string, string> = {
  opening_balance: 'Opening balance', purchase_receipt: 'Goods received', sale: 'Sale', sale_return: 'Customer return', purchase_return: 'Return to supplier',
  adjustment_in: 'Stock added', adjustment_out: 'Stock removed', transfer_in: 'Transfer in', transfer_out: 'Transfer out', count_adjustment: 'Stock count',
};

function MovementsTab({ locationId, variantId }: { locationId: string; variantId?: number }) {
  const api = useApi();
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const q = useQuery({
    queryKey: ['movements', { locationId, variantId, page, pageSize }],
    queryFn: ({ signal }) => api.inventory.movementsPage({ locationId: locationId ? Number(locationId) : undefined, variantId, page, pageSize, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="card">
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <>
          <DataTable
            caption="Stock movements"
            loading={q.isPending}
            rows={q.data?.items}
            rowKey={(m) => m.id}
            empty={<EmptyState title="No movements yet" />}
            columns={[
              { key: 't', header: 'When', render: (m) => <span className="nowrap">{fmtDateTime(m.created_at)}</span> },
              { key: 'y', header: 'What happened', render: (m) => MOVEMENT_LABEL[m.movement_type] ?? m.movement_type },
              { key: 'p', header: 'Product', render: (m) => (m.product_name ? <><strong>{m.product_name}</strong><div className="muted" style={{ fontSize: 12 }}>{m.variant_name}{m.sku ? ` · ${m.sku}` : ''}</div></> : `Variant #${m.variant_id}`) },
              { key: 'l', header: 'Location', render: (m) => m.location_name ?? `#${m.location_id}` },
              { key: 'q', header: 'Change', align: 'right', render: (m) => <strong style={{ color: d(m.quantity_delta).isNegative() ? 'var(--danger)' : 'var(--success)' }}>{d(m.quantity_delta).gt(0) ? '+' : ''}{formatQty(m.quantity_delta)}</strong> },
              { key: 'n', header: 'Note', render: (m) => m.notes ?? '' },
              { key: 'b', header: 'By', render: (m) => m.created_by_name ?? '—' },
            ]}
          />
          <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(0); }} busy={q.isFetching} />
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- adjustment */

function VariantPicker({ onPick }: { onPick: (v: { id: number; label: string }) => void }) {
  const api = useApi();
  const [search, setSearch] = useState('');
  const onSearch = useCallback((v: string) => setSearch(v), []);
  const q = useQuery({
    queryKey: ['variant-picker', search],
    enabled: search.trim().length >= 1,
    queryFn: ({ signal }) => api.products.page({ search, pageSize: 8, signal }),
  });
  const options: { v: Variant; name: string }[] = (q.data?.items ?? []).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ v, name: p.name })));
  return (
    <div className="stack">
      <SearchInput value={search} onChange={onSearch} label="Find a product" placeholder="Type a product name, SKU or barcode" delay={250} />
      {search && q.isFetching && <span className="muted">Searching…</span>}
      {search && !q.isFetching && options.length === 0 && <span className="muted">No matching products.</span>}
      <div className="stack" style={{ gap: 6 }} role="listbox" aria-label="Matching products">
        {options.map(({ v, name }) => (
          <button key={v.id} role="option" aria-selected={false} className="btn" style={{ justifyContent: 'space-between' }} onClick={() => onPick({ id: v.id, label: `${name} — ${v.name}` })}>
            <span>{name} — {v.name}</span><span className="muted mono">{v.sku ?? ''}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const ADJUST_OPTIONS: { id: 'in' | 'out' | 'count'; label: string }[] = [
  { id: 'in', label: 'Add stock (found, received outside a purchase order)' },
  { id: 'out', label: 'Remove stock (damaged, expired, lost)' },
  { id: 'count', label: 'Set counted quantity (stock take)' },
];

function AdjustDialog({ preset, onClose }: { preset?: StockRow; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const locations = useLocations();
  const [variant, setVariant] = useState<{ id: number; label: string } | null>(preset ? { id: preset.variant_id, label: `${preset.product_name} — ${preset.variant_name}` } : null);
  const [locationId, setLocationId] = useState(preset ? String(preset.location_id) : '');
  const [kind, setKind] = useState<'in' | 'out' | 'count'>('in');
  const [qty, setQty] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [idem] = useState(uuid); // one key per dialog: a double click can never apply twice

  const effectiveLocation = locationId || String((locations.data ?? []).find((l) => l.is_default)?.id ?? '');
  // Never trust a cached quantity: a stock count derives its change from this number.
  const current = useQuery({
    queryKey: ['stock-one', variant?.id, effectiveLocation],
    enabled: !!variant && !!effectiveLocation,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    queryFn: () => api.inventory.stockPage({ variantId: variant!.id, locationId: Number(effectiveLocation), pageSize: 1 }),
  });
  const onHand = current.data?.items[0] ? d(current.data.items[0].quantity_on_hand) : d(0);

  const deltaFor = (onHandNow: ReturnType<typeof d>) => {
    if (!isDecimalString(qty)) return null;
    const q = d(qty);
    if (kind === 'in') return q;
    if (kind === 'out') return q.negated();
    return q.minus(onHandNow);
  };
  const delta = deltaFor(onHand);

  const save = useMutation({
    mutationFn: (deltaText: string) => {
      const type: AdjustmentType = kind === 'in' ? 'adjustment_in' : kind === 'out' ? 'adjustment_out' : 'count_adjustment';
      return api.inventory.adjust({ location_id: Number(effectiveLocation), variant_id: variant!.id, movement_type: type, quantity_delta: deltaText, notes: notes.trim() || null, idempotency_key: idem });
    },
    onSuccess: () => {
      toast.success('Stock updated');
      for (const k of ['stock', 'stock-one', 'movements', 'dashboard']) void qc.invalidateQueries({ queryKey: [k] });
      onClose();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const [checking, setChecking] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!variant) return setError('Choose a product.');
    if (!effectiveLocation) return setError('Choose a location.');
    if (!isDecimalString(qty)) return setError('Enter a quantity such as 12 or 2.5.');

    // Re-read the stock at the moment of submitting: someone else may have sold or adjusted it meanwhile.
    setChecking(true);
    let fresh;
    try {
      const page = await api.inventory.stockPage({ variantId: variant.id, locationId: Number(effectiveLocation), pageSize: 1 });
      fresh = page.items[0] ? d(page.items[0].quantity_on_hand) : d(0);
    } catch (err) {
      setChecking(false);
      return setError(errorMessage(err));
    }
    setChecking(false);
    if (!fresh.eq(onHand)) {
      void current.refetch();
      return setError(`The stock changed while this window was open: it is now ${formatQty(fresh.toFixed())}. Please review and apply again.`);
    }
    const dl = deltaFor(fresh);
    if (!dl || dl.isZero()) return setError(kind === 'count' ? 'The counted quantity equals the current stock: nothing to change.' : 'The quantity must be greater than zero.');
    if (fresh.plus(dl).isNegative()) return setError(`You only have ${formatQty(fresh.toFixed())} on hand.`);
    save.mutate(dl.toFixed());
  }

  return (
    <Modal title="Adjust stock" onClose={onClose}>
      <form noValidate className="stack" onSubmit={submit} aria-label="Adjust stock">
        {error && <Alert>{error}</Alert>}
        {variant ? (
          <div className="spread"><div><div className="muted" style={{ fontSize: 12 }}>Product</div><strong>{variant.label}</strong></div>{!preset && <Button small variant="ghost" onClick={() => setVariant(null)}>Change</Button>}</div>
        ) : <VariantPicker onPick={setVariant} />}
        {variant && (
          <>
            <SelectField label="Location" value={effectiveLocation} onChange={(e) => setLocationId(e.target.value)} disabled={!!preset}>
              {(locations.data ?? []).filter((l) => l.is_active).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SelectField>
            <SelectField label="What are you doing?" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              {ADJUST_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </SelectField>
            <div className="muted">Currently on hand: <strong>{current.isPending ? '…' : formatQty(onHand.toFixed())}</strong></div>
            <TextField label={kind === 'count' ? 'Counted quantity' : 'Quantity'} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
            {delta && !delta.isZero() && onHand.plus(delta).isNegative() && <Alert tone="error">You only have <strong>{formatQty(onHand.toFixed())}</strong> on hand, so you cannot remove {formatQty(delta.abs().toFixed())}.</Alert>}
            {delta && !delta.isZero() && !onHand.plus(delta).isNegative() && <Alert tone="info">This will {delta.gt(0) ? 'add' : 'remove'} <strong>{formatQty(delta.abs().toFixed())}</strong>; new total <strong>{formatQty(onHand.plus(delta).toFixed())}</strong>.</Alert>}
            <TextAreaField label="Reason / notes" value={notes} onChange={(e) => setNotes(e.target.value)} hint="Recorded in the movement history" />
          </>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" loading={save.isPending || checking} disabled={!variant}>Apply adjustment</Button>
        </div>
      </form>
    </Modal>
  );
}

/* --------------------------------------------------------------- locations */

function LocationsTab() {
  const { can } = useAuth();
  const q = useLocations();
  const [editing, setEditing] = useState<Location | 'new' | null>(null);
  const canManage = can(P.settingsManage);
  return (
    <>
      {canManage && <div style={{ marginBottom: 12 }}><Button variant="primary" onClick={() => setEditing('new')}>New location</Button></div>}
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <DataTable caption="Locations" loading={q.isPending} rows={q.data} rowKey={(l) => l.id} onRowClick={canManage ? (l) => setEditing(l) : undefined}
            columns={[
              { key: 'n', header: 'Name', render: (l) => <>{l.name} {l.is_default && <Badge tone="info">Default</Badge>}</> },
              { key: 'c', header: 'Code', render: (l) => <span className="mono">{l.code}</span> },
              { key: 't', header: 'Type', render: (l) => l.location_type },
              { key: 's', header: 'Status', render: (l) => (l.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>) },
            ]} />
        )}
      </div>
      {editing && <LocationDialog location={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function LocationDialog({ location, onClose }: { location: Location | null; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState(location?.name ?? '');
  const [code, setCode] = useState(location?.code ?? '');
  const [type, setType] = useState(location?.location_type ?? 'store');
  const [address, setAddress] = useState(location?.address ?? '');
  const [active, setActive] = useState(location?.is_active ?? true);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => location
      ? api.locations.update(location.id, { expected_version: location.version, name: name.trim(), location_type: type, address: address.trim() || null, is_active: active })
      : api.locations.create({ name: name.trim(), code: code.trim(), location_type: type, address: address.trim() || null }),
    onSuccess: () => { toast.success('Location saved'); void qc.invalidateQueries({ queryKey: ['locations'] }); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title={location ? `Edit ${location.name}` : 'New location'} onClose={onClose}>
      <form noValidate className="stack" aria-label="Location" onSubmit={(e) => { e.preventDefault(); setError(null); if (!name.trim() || (!location && !code.trim())) return setError('Name and code are required.'); save.mutate(); }}>
        {error && <Alert>{error}</Alert>}
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <TextField label="Code" value={code} onChange={(e) => setCode(e.target.value)} disabled={!!location} hint="Short and unique, e.g. WH1. Cannot be changed later." className="mono" />
        <SelectField label="Type" value={type} onChange={(e) => setType(e.target.value)}><option value="store">Store</option><option value="warehouse">Warehouse</option></SelectField>
        <TextAreaField label="Address" value={address} onChange={(e) => setAddress(e.target.value)} />
        {location && (
          <label className="check"><input type="checkbox" checked={active} disabled={location.is_default} onChange={(e) => setActive(e.target.checked)} /> Active {location.is_default && <span className="muted">(the default location cannot be deactivated)</span>}</label>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" loading={save.isPending}>Save</Button></div>
      </form>
    </Modal>
  );
}
