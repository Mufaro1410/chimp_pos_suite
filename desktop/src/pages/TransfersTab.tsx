import { P, d, formatQty, isDecimalString, uuid, type StockTransfer, type StockTransferSummary, type TransferStatus, type Variant } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useLocations, useUnits } from '../lib/hooks';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, CheckField, DataTable, EmptyState, ErrorBox, Modal, SearchInput, SelectField, Spinner, TextAreaField } from '../ui';
import { useToast } from '../ui/toast';

const STATUS: Record<TransferStatus, { label: string; tone: 'info' | 'success' | 'neutral' }> = {
  in_transit: { label: 'In transit', tone: 'info' },
  received: { label: 'Received', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

function useTransferInvalidate() {
  const qc = useQueryClient();
  return () => { for (const k of ['transfers', 'transfer', 'stock', 'stock-one', 'movements', 'dashboard', 'pos-products', 'stock-at']) void qc.invalidateQueries({ queryKey: [k] }); };
}

/** Stock moved between locations: storeroom → shop floor, branch → branch. */
export function TransfersTab({ locationId }: { locationId: string }) {
  const api = useApi();
  const { can } = useAuth();
  const locations = useLocations();
  const [status, setStatus] = useState<'' | TransferStatus>('');
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ['transfers', status, locationId],
    queryFn: () => api.inventory.transfers({ status: status || undefined, locationId: locationId ? Number(locationId) : undefined, limit: 200 }),
  });
  const active = (locations.data ?? []).filter((l) => l.is_active);
  return (
    <div className="stack">
      <div className="spread">
        <SelectField label="Show" value={status} onChange={(e) => setStatus(e.target.value as '' | TransferStatus)}>
          <option value="">All transfers</option>
          <option value="in_transit">In transit</option>
          <option value="received">Received</option>
          <option value="cancelled">Cancelled</option>
        </SelectField>
        {can(P.inventoryTransfer) && (
          <Button variant="primary" disabled={active.length < 2} title={active.length < 2 ? 'Add a second location first (Locations tab)' : undefined} onClick={() => setCreating(true)}>New transfer</Button>
        )}
      </div>
      {active.length < 2 && <Alert tone="info">Transfers move stock between two locations. Add another location (for example a storeroom or a second branch) on the Locations tab.</Alert>}
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <DataTable caption="Stock transfers" loading={q.isPending} rows={q.data} rowKey={(t) => t.id} onRowClick={(t) => setOpen(t.id)}
          empty={<EmptyState title="No transfers yet">Send stock from one location to another with “New transfer”.</EmptyState>}
          columns={[
            { key: 'n', header: 'Transfer', render: (t) => <strong>#{t.transfer_number}</strong> },
            { key: 'w', header: 'Sent', render: (t) => <span className="nowrap">{fmtDateTime(t.sent_at)}</span> },
            { key: 'r', header: 'From → to', render: (t) => <>{t.from_location_name} → {t.to_location_name}</> },
            { key: 'i', header: 'Lines', align: 'right', render: (t) => t.item_count },
            { key: 's', header: 'Status', render: (t) => <TransferBadge t={t} /> },
          ]} />
      )}
      {creating && <NewTransferDialog onClose={() => setCreating(false)} onSent={(t) => { setCreating(false); setOpen(t.id); }} />}
      {open && <TransferDetail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function TransferBadge({ t }: { t: StockTransferSummary }) {
  const s = STATUS[t.status] ?? { label: t.status, tone: 'neutral' as const };
  return <span className="nowrap"><Badge tone={s.tone}>{s.label}</Badge>{t.status === 'received' && d(t.quantity_short).gt(0) && <> <Badge tone="warn">{formatQty(t.quantity_short)} short</Badge></>}</span>;
}

interface Line { variantId: number; name: string; unit: string; allowsDecimal: boolean; qty: string }

function NewTransferDialog({ onClose, onSent }: { onClose: () => void; onSent: (t: StockTransfer) => void }) {
  const api = useApi();
  const toast = useToast();
  const invalidate = useTransferInvalidate();
  const locations = useLocations();
  const units = useUnits();
  const active = (locations.data ?? []).filter((l) => l.is_active);
  // stock can be sent to any branch, also one this person doesn't work at
  const everywhere = useQuery({ queryKey: ['locations', 'all'], queryFn: () => api.locations.listAll() });
  const destinations = (everywhere.data ?? locations.data ?? []).filter((l) => l.is_active);
  const [from, setFrom] = useState(() => String(active.find((l) => l.location_type === 'warehouse')?.id ?? active.find((l) => !l.is_default)?.id ?? ''));
  const [to, setTo] = useState(() => String(active.find((l) => l.is_default)?.id ?? ''));
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [now, setNow] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid); // one key per dialog: a retry after a lost response cannot send twice
  // what the source location holds, to show next to each line
  const stockAt = useQuery({
    queryKey: ['stock-at', from],
    enabled: !!from,
    staleTime: 0,
    queryFn: () => api.inventory.stockPage({ locationId: Number(from), pageSize: 1000 }),
  });
  const available = useMemo(() => new Map((stockAt.data?.items ?? []).map((r) => [r.variant_id, d(r.available_quantity)])), [stockAt.data]);
  const allowsDecimal = (unitId: number) => (units.data ?? []).find((u) => u.id === unitId)?.allows_decimal ?? true;

  const send = useMutation({
    mutationFn: () => api.inventory.sendTransfer({
      from_location_id: Number(from), to_location_id: Number(to), notes: notes.trim() || null, receive_now: now, idempotency_key: key,
      items: lines.map((l) => ({ variant_id: l.variantId, quantity: d(l.qty).toFixed() })),
    }),
    onSuccess: (t) => { toast.success(now ? `Transfer #${t.transfer_number} moved` : `Transfer #${t.transfer_number} sent`); invalidate(); onSent(t); },
    onError: (e) => setError(errorMessage(e)),
  });

  function add(v: Variant, productName: string) {
    setPicking(false);
    if (lines.some((l) => l.variantId === v.id)) return;
    setLines([...lines, { variantId: v.id, name: `${productName}${v.name && v.name !== 'Default' ? ` ${v.name}` : ''}`, unit: v.unit_symbol || v.unit_code, allowsDecimal: allowsDecimal(v.unit_id), qty: '' }]);
  }
  function submit() {
    setError(null);
    if (!from || !to) return setError('Choose where the stock comes from and where it goes.');
    if (from === to) return setError('Choose two different locations.');
    if (!lines.length) return setError('Add at least one product.');
    for (const l of lines) {
      if (!isDecimalString(l.qty, l.allowsDecimal ? 4 : 0) || d(l.qty).lte(0)) return setError(`Enter a quantity for ${l.name}${l.allowsDecimal ? '' : ' (whole units)'}.`);
      const have = available.get(l.variantId) ?? d(0);
      if (d(l.qty).gt(have)) return setError(`Only ${formatQty(have.toFixed())} ${l.unit} of ${l.name} at the source.`);
    }
    send.mutate();
  }
  return (
    <Modal title="New stock transfer" onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={send.isPending} onClick={submit}>{now ? 'Move stock' : 'Send stock'}</Button></>}>
      <div className="stack" aria-label="New transfer">
        {error && <Alert>{error}</Alert>}
        <div className="form-grid">
          <SelectField label="From" value={from} onChange={(e) => { setFrom(e.target.value); }}>
            <option value="">Choose…</option>
            {active.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </SelectField>
          <SelectField label="To" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {destinations.filter((l) => String(l.id) !== from).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </SelectField>
        </div>
        <DataTable caption="Products to transfer" rows={lines} rowKey={(l) => l.variantId}
          empty={<EmptyState title="No products yet">Add the products you are moving.</EmptyState>}
          columns={[
            { key: 'n', header: 'Product', render: (l) => <strong>{l.name}</strong> },
            { key: 'a', header: 'Available at source', align: 'right', render: (l) => (stockAt.isPending ? '…' : `${formatQty((available.get(l.variantId) ?? d(0)).toFixed())} ${l.unit}`) },
            { key: 'q', header: 'Quantity', render: (l) => (
              <input className="input qty-input" aria-label={`Quantity of ${l.name}`} inputMode="decimal" value={l.qty}
                onChange={(e) => setLines(lines.map((x) => (x.variantId === l.variantId ? { ...x, qty: e.target.value } : x)))} />
            ) },
            { key: 'x', header: '', render: (l) => <Button small variant="ghost" aria-label={`Remove ${l.name}`} onClick={() => setLines(lines.filter((x) => x.variantId !== l.variantId))}>Remove</Button> },
          ]} />
        <div><Button disabled={!from} onClick={() => setPicking(true)}>Add product</Button></div>
        <TextAreaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} hint="e.g. vehicle, driver, or why the stock is moving" />
        <CheckField label="Moved already (same building): receive it now" checked={now} onChange={(e) => setNow(e.target.checked)} />
        <p className="muted" style={{ margin: 0 }}>
          {now ? 'The stock moves at once.' : 'The stock leaves the source now and shows as in transit until the destination receives it.'}
        </p>
      </div>
      {picking && <StockPicker locationId={from} onPick={add} onClose={() => setPicking(false)} />}
    </Modal>
  );
}

function StockPicker({ locationId, onPick, onClose }: { locationId: string; onPick: (v: Variant, productName: string) => void; onClose: () => void }) {
  const api = useApi();
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['variant-picker', search, 'transfer'], queryFn: ({ signal }) => api.products.page({ search: search || undefined, pageSize: 20, signal }) });
  const stock = useQuery({ queryKey: ['stock-at', locationId], queryFn: () => api.inventory.stockPage({ locationId: Number(locationId), pageSize: 1000 }) });
  const have = new Map((stock.data?.items ?? []).map((r) => [r.variant_id, r.available_quantity]));
  const rows = (q.data?.items ?? []).filter((p) => p.is_active && p.track_inventory !== false).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ p, v })));
  return (
    <Modal title="Add product" onClose={onClose}>
      <div className="stack">
        <SearchInput value={search} onChange={setSearch} label="Find a product" placeholder="Name, SKU or barcode" />
        <DataTable caption="Products" loading={q.isPending} rows={rows} rowKey={(r) => r.v.id} onRowClick={(r) => onPick(r.v, r.p.name)}
          empty={<EmptyState title="No matching products" />}
          columns={[
            { key: 'n', header: 'Product', render: (r) => <><strong>{r.p.name}</strong> <span className="muted">{r.v.name}</span></> },
            { key: 's', header: 'SKU', render: (r) => <span className="mono">{r.v.sku ?? ''}</span> },
            { key: 'h', header: 'At source', align: 'right', render: (r) => formatQty(have.get(r.v.id) ?? '0') },
          ]} />
      </div>
    </Modal>
  );
}

function TransferDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['transfer', id], queryFn: () => api.inventory.transfer(id) });
  const [action, setAction] = useState<'receive' | 'cancel' | null>(null);
  const t = q.data;
  return (
    <Modal title={t ? `Transfer #${t.transfer_number}` : 'Transfer'} onClose={onClose} wide
      footer={t?.status === 'in_transit' ? (
        <>
          {can(P.inventoryTransfer) && <Button variant="ghost" onClick={() => setAction('cancel')}>Cancel transfer</Button>}
          {can(P.inventoryReceive) && <Button variant="primary" onClick={() => setAction('receive')}>Receive at {t.to_location_name}</Button>}
        </>
      ) : <Button variant="primary" onClick={onClose}>Close</Button>}>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} /> : !t ? <Spinner /> : (
        <div className="stack" aria-label="Transfer">
          <div className="spread"><div><strong>{t.from_location_name}</strong> → <strong>{t.to_location_name}</strong></div><TransferBadge t={t} /></div>
          <dl className="dl">
            <dt>Sent</dt><dd>{fmtDateTime(t.sent_at)}{t.sent_by_name ? ` by ${t.sent_by_name}` : ''}</dd>
            {t.notes && <><dt>Notes</dt><dd>{t.notes}</dd></>}
            {t.received_at && <><dt>Received</dt><dd>{fmtDateTime(t.received_at)}{t.received_by_name ? ` by ${t.received_by_name}` : ''}</dd></>}
            {t.receive_notes && <><dt>On arrival</dt><dd>{t.receive_notes}</dd></>}
            {t.cancelled_at && <><dt>Cancelled</dt><dd>{fmtDateTime(t.cancelled_at)}{t.cancelled_by_name ? ` by ${t.cancelled_by_name}` : ''}: {t.cancel_reason}</dd></>}
          </dl>
          <DataTable caption="Transferred products" rows={t.items} rowKey={(i) => i.id} columns={[
            { key: 'n', header: 'Product', render: (i) => <><strong>{i.product_name}</strong> <span className="muted">{i.variant_name !== 'Default' ? i.variant_name : ''}</span></> },
            { key: 's', header: 'Sent', align: 'right', render: (i) => `${formatQty(i.quantity_sent)} ${i.unit_code}` },
            { key: 'r', header: 'Received', align: 'right', render: (i) => (i.quantity_received == null ? '—' : `${formatQty(i.quantity_received)} ${i.unit_code}`) },
            { key: 'd', header: '', render: (i) => (i.quantity_received != null && d(i.quantity_received).lt(d(i.quantity_sent)) ? <Badge tone="warn">{formatQty(d(i.quantity_sent).minus(d(i.quantity_received)).toFixed())} short</Badge> : null) },
          ]} />
          {t.status === 'cancelled' && <Alert tone="info">Cancelled: the stock went back to {t.from_location_name}.</Alert>}
        </div>
      )}
      {t && action === 'receive' && <ReceiveDialog t={t} onClose={() => setAction(null)} />}
      {t && action === 'cancel' && <CancelDialog t={t} onClose={() => setAction(null)} />}
    </Modal>
  );
}

function ReceiveDialog({ t, onClose }: { t: StockTransfer; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const invalidate = useTransferInvalidate();
  const [got, setGot] = useState<Record<number, string>>(() => Object.fromEntries(t.items.map((i) => [i.id, d(i.quantity_sent).toFixed()])));
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const short = t.items.some((i) => isDecimalString(got[i.id] ?? '') && d(got[i.id]).lt(d(i.quantity_sent)));
  const m = useMutation({
    mutationFn: () => api.inventory.receiveTransfer(t.id, { expected_version: t.version, notes: notes.trim() || null, items: t.items.map((i) => ({ item_id: i.id, quantity_received: d(got[i.id]).toFixed() })) }),
    onSuccess: (r) => { toast.success(`Transfer #${r.transfer_number} received`); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    for (const i of t.items) {
      const v = (got[i.id] ?? '').trim();
      if (!isDecimalString(v) || d(v).gt(d(i.quantity_sent))) return setError(`Enter what arrived of ${i.product_name}: between 0 and ${formatQty(i.quantity_sent)}.`);
    }
    if (short && !notes.trim()) return setError('Something is short: say what happened in the notes.');
    m.mutate();
  }
  return (
    <Modal title={`Receive transfer #${t.transfer_number}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Back</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Receive</Button></>}>
      <div className="stack" aria-label="Receive transfer">
        {error && <Alert>{error}</Alert>}
        <p className="muted" style={{ margin: 0 }}>Count what arrived at {t.to_location_name}. Anything short is recorded as lost on the way.</p>
        <DataTable caption="Arrived" rows={t.items} rowKey={(i) => i.id} columns={[
          { key: 'n', header: 'Product', render: (i) => i.product_name },
          { key: 's', header: 'Sent', align: 'right', render: (i) => formatQty(i.quantity_sent) },
          { key: 'g', header: 'Arrived', render: (i) => <input className="input qty-input" aria-label={`Arrived of ${i.product_name}`} inputMode="decimal" value={got[i.id] ?? ''} onChange={(e) => setGot({ ...got, [i.id]: e.target.value })} /> },
        ]} />
        <TextAreaField label={short ? 'What happened to the missing stock?' : 'Notes'} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  );
}

function CancelDialog({ t, onClose }: { t: StockTransfer; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const invalidate = useTransferInvalidate();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.inventory.cancelTransfer(t.id, { expected_version: t.version, reason: reason.trim() }),
    onSuccess: () => { toast.success(`Transfer #${t.transfer_number} cancelled`); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Modal title={`Cancel transfer #${t.transfer_number}?`} onClose={onClose}
      footer={<><Button onClick={onClose}>Keep it</Button><Button variant="danger" loading={m.isPending} onClick={() => { setError(null); if (!reason.trim()) return setError('Give a reason.'); m.mutate(); }}>Cancel transfer</Button></>}>
      <div className="stack" aria-label="Cancel transfer">
        {error && <Alert>{error}</Alert>}
        <p style={{ margin: 0 }}>The stock goes back to {t.from_location_name}.</p>
        <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}
