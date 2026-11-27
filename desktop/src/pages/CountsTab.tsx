import { d, formatQty } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useMoney } from '../lib/hooks';
import { useApi } from '../lib/session';
import { Alert, Badge, Button, DataTable, EmptyState, ErrorBox, Modal, Spinner } from '../ui';

/** Stock counts posted (from the phone app): what was counted, what differed, and its value at cost. */
export function CountsTab({ locationId }: { locationId: string }) {
  const api = useApi();
  const money = useMoney();
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ['counts', locationId],
    queryFn: () => api.inventory.counts({ locationId: locationId ? Number(locationId) : undefined, limit: 200 }),
  });
  return (
    <div className="stack">
      <Alert tone="info">Stock counts are done with the ChimpPOS phone app (Stock → Count stock): scan the shelves, check the differences, post.</Alert>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <DataTable caption="Stock counts" loading={q.isPending} rows={q.data} rowKey={(c) => c.id} onRowClick={(c) => setOpen(c.id)}
          empty={<EmptyState title="No stock counts yet">Counts posted from the phone app appear here.</EmptyState>}
          columns={[
            { key: 'n', header: 'Count', render: (c) => <strong>#{c.count_number}</strong> },
            { key: 'w', header: 'Posted', render: (c) => <span className="nowrap">{fmtDateTime(c.posted_at)}</span> },
            { key: 'l', header: 'Location', render: (c) => c.location_name },
            { key: 'b', header: 'Counted by', render: (c) => c.counted_by_name ?? '—' },
            { key: 'i', header: 'Products', align: 'right', render: (c) => c.item_count },
            { key: 'v', header: 'Differed', align: 'right', render: (c) => (c.items_with_variance ? <Badge tone="warn">{c.items_with_variance}</Badge> : <Badge tone="success">0</Badge>) },
            { key: 'x', header: 'Difference at cost', align: 'right', render: (c) => <span style={d(c.variance_value).lt(0) ? { color: 'var(--danger)' } : undefined}>{money(c.variance_value)}</span> },
          ]} />
      )}
      {open && <CountDetail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function CountDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const api = useApi();
  const money = useMoney();
  const q = useQuery({ queryKey: ['count', id], queryFn: () => api.inventory.count(id) });
  const c = q.data;
  return (
    <Modal title={c ? `Stock count #${c.count_number}` : 'Stock count'} onClose={onClose} wide footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} /> : !c ? <Spinner /> : (
        <div className="stack" aria-label="Stock count">
          <dl className="dl">
            <dt>Location</dt><dd>{c.location_name}</dd>
            <dt>Posted</dt><dd>{fmtDateTime(c.posted_at)}{c.counted_by_name ? ` by ${c.counted_by_name}` : ''}</dd>
            {c.notes && <><dt>Notes</dt><dd>{c.notes}</dd></>}
            <dt>Difference at cost</dt><dd>{money(c.variance_value)}</dd>
          </dl>
          <DataTable caption="Counted products" rows={c.items} rowKey={(i) => i.id} columns={[
            { key: 'n', header: 'Product', render: (i) => <><strong>{i.product_name}</strong> <span className="muted">{i.variant_name !== 'Default' ? i.variant_name : ''}</span></> },
            { key: 's', header: 'System', align: 'right', render: (i) => `${formatQty(i.system_quantity)} ${i.unit_code}` },
            { key: 'c', header: 'Counted', align: 'right', render: (i) => `${formatQty(i.counted_quantity)} ${i.unit_code}` },
            { key: 'v', header: 'Difference', align: 'right', render: (i) => (d(i.variance).isZero() ? <Badge tone="success">OK</Badge> : <Badge tone="warn">{d(i.variance).gt(0) ? '+' : ''}{formatQty(i.variance)}</Badge>) },
            { key: 'a', header: 'Stock after', align: 'right', render: (i) => `${formatQty(i.quantity_after)} ${i.unit_code}` },
          ]} />
          <p className="muted" style={{ margin: 0 }}>Stock changed by each difference, applied to the stock at posting time, so sales made during the count were kept.</p>
        </div>
      )}
    </Modal>
  );
}
