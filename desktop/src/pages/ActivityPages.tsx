/* Sync issues (offline operations that need a manager) and the audit log. */
import { P, type SyncOperation } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDateTime } from '../lib/hooks';
import { useUserNames } from '../lib/lookup';
import { useApi, useAuth } from '../lib/session';
import { Alert, Badge, Button, CheckField, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SelectField, Tabs, TextAreaField } from '../ui';
import { useToast } from '../ui/toast';

const OP_LABEL: Record<string, string> = {
  'sale.checkout': 'Sale', 'expense.create': 'Expense', 'stock.adjust': 'Stock adjustment', 'customer.payment': 'Customer payment', 'cash.movement': 'Cash in/out', 'quote.create': 'Quote',
};
const STATUS_TONE: Record<string, 'neutral' | 'success' | 'danger' | 'warn' | 'info'> = { rejected: 'danger', applied: 'success', dismissed: 'neutral', processing: 'info' };

export function SyncPage() {
  const api = useApi();
  const { can } = useAuth();
  const users = useUserNames(can(P.usersView));
  const [status, setStatus] = useState<'rejected' | 'applied' | 'dismissed' | 'all'>('rejected');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<SyncOperation | null>(null);
  const q = useQuery({
    queryKey: ['sync-ops', status, page],
    queryFn: ({ signal }) => api.sync.operations({ status: status === 'all' ? undefined : status, page, pageSize: 25, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Sync issues" subtitle="Work done offline (on a phone or tablet) that the server could not apply. Nothing is lost: fix the cause, then retry or dismiss." />
      <Tabs tabs={[{ id: 'rejected', label: 'Needs attention' }, { id: 'applied', label: 'Applied' }, { id: 'dismissed', label: 'Dismissed' }, { id: 'all', label: 'All' }]} value={status} onChange={(s) => { setStatus(s); setPage(0); }} />
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <>
            <DataTable caption="Offline operations" loading={q.isPending} rows={q.data?.items} rowKey={(o) => o.id} onRowClick={setOpen}
              empty={<EmptyState title={status === 'rejected' ? 'No sync problems' : 'Nothing here'}>{status === 'rejected' ? 'Everything recorded offline has reached the server.' : null}</EmptyState>}
              columns={[
                { key: 't', header: 'Done at', render: (o) => fmtDateTime(o.client_created_at ?? o.received_at) },
                { key: 'y', header: 'What', render: (o) => OP_LABEL[o.op_type] ?? o.op_type },
                { key: 'u', header: 'By', render: (o) => users.data?.[o.user_id] ?? '—' },
                { key: 'd', header: 'Device', render: (o) => o.device_id ?? '' },
                { key: 'e', header: 'Problem', render: (o) => o.error_message ?? '' },
                { key: 's', header: 'Status', render: (o) => <Badge tone={STATUS_TONE[o.status] ?? 'neutral'}>{o.status}</Badge> },
              ]} />
            <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
          </>
        )}
      </div>
      {open && <SyncDetail op={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function SyncDetail({ op, onClose }: { op: SyncOperation; onClose: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [asMe, setAsMe] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const done = (msg: string) => { toast.success(msg); void qc.invalidateQueries({ queryKey: ['sync-ops'] }); onClose(); };
  const retry = useMutation({
    mutationFn: () => api.sync.retry(op.id, asMe),
    onSuccess: (r) => (r.status === 'applied' ? done('Applied') : setError(`Still failing: ${r.error_message ?? r.error_code ?? r.status}`)),
    onError: (e) => setError(errorMessage(e)),
  });
  const dismiss = useMutation({ mutationFn: () => api.sync.dismiss(op.id, note.trim()), onSuccess: () => done('Dismissed'), onError: (e) => setError(errorMessage(e)) });
  const manage = can(P.syncManage) && op.status === 'rejected';
  return (
    <Modal title={`${OP_LABEL[op.op_type] ?? op.op_type} from ${op.device_id ?? 'a device'}`} onClose={onClose} wide
      footer={<>{manage && <Button loading={retry.isPending} variant="primary" onClick={() => { setError(null); retry.mutate(); }}>Retry</Button>}
        {manage && <Button variant="danger" loading={dismiss.isPending} onClick={() => { setError(null); if (!note.trim()) return setError('Write a short note saying why you are dismissing it.'); dismiss.mutate(); }}>Dismiss</Button>}
        <Button onClick={onClose}>Close</Button></>}>
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        {op.error_code && <Alert tone="info"><strong>{op.error_code}</strong>: {op.error_message}</Alert>}
        <dl className="dl">
          <dt>Done offline at</dt><dd>{fmtDateTime(op.client_created_at)}</dd>
          <dt>Received</dt><dd>{fmtDateTime(op.received_at)}</dd>
          <dt>Attempts</dt><dd>{op.attempts}</dd>
          {op.resolution_note && <><dt>Note</dt><dd>{op.resolution_note}</dd></>}
        </dl>
        <div className="section-title">What was recorded</div>
        <pre className="mono card card-pad" style={{ margin: 0, overflow: 'auto', maxHeight: 280, fontSize: 12, boxShadow: 'none' }}>{JSON.stringify(op.payload, null, 2)}</pre>
        {manage && (
          <>
            <div className="muted">Fix the cause first (for example adjust the stock for an “insufficient stock” sale), then Retry. If it should never be applied (duplicate, goods never left), Dismiss it with a note.</div>
            <CheckField label="Retry under my authority (approves price/discount differences; the sale is recorded as approved by me)" checked={asMe} onChange={(e) => setAsMe(e.target.checked)} />
            <TextAreaField label="Note (for dismissing)" value={note} onChange={(e) => setNote(e.target.value)} />
          </>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------- audit */

const ACTION: Record<string, string> = { POST: 'Created / did', PUT: 'Changed', PATCH: 'Changed', DELETE: 'Removed' };

/** Turns "/api/v1/sales/12/checkout" into "sales › 12 › checkout". */
function describe(path: string) {
  return path.replace(/^\/api\/v1\//, '').split('/').join(' › ');
}

export function AuditPage() {
  const api = useApi();
  const { can } = useAuth();
  const users = useUserNames(can(P.usersView));
  const [userId, setUserId] = useState('');
  const [page, setPage] = useState(0);
  const q = useQuery({
    queryKey: ['audit', userId, page],
    queryFn: ({ signal }) => api.audit.page({ userId: userId || undefined, page, pageSize: 50, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Audit log" subtitle="Every change made through ChimpPOS: who, what and when. It cannot be edited or deleted." />
      {users.data && (
        <div className="filters">
          <SelectField label="Person" value={userId} onChange={(e) => { setUserId(e.target.value); setPage(0); }}>
            <option value="">Everyone</option>
            {Object.entries(users.data).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </SelectField>
        </div>
      )}
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <>
            <DataTable caption="Audit log" loading={q.isPending} rows={q.data?.items} rowKey={(a) => a.id}
              empty={<EmptyState title="No activity recorded" />}
              columns={[
                { key: 't', header: 'When', render: (a) => <span className="nowrap">{fmtDateTime(a.created_at)}</span> },
                { key: 'u', header: 'Who', render: (a) => (a.user_id ? users.data?.[a.user_id] ?? <span className="mono">{a.user_id.slice(0, 8)}</span> : '—') },
                { key: 'm', header: 'Action', render: (a) => ACTION[a.method] ?? a.method },
                { key: 'p', header: 'What', render: (a) => <span className="mono">{describe(a.path)}</span> },
              ]} />
            <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} busy={q.isFetching} />
          </>
        )}
      </div>
    </>
  );
}
