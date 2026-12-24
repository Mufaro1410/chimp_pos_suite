import { P, d, formatQty, isDecimalString, uuid, type ItemCondition, type PaymentMethod, type Sale, type SaleReturn } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useMoney, useShopBasics } from '../lib/hooks';
import { SALE_STATUS, payLabel } from '../lib/labels';
import { useCustomer, useUserNames } from '../lib/lookup';
import { useApi, useAuth } from '../lib/session';
import { useOpenSession, useTill } from '../lib/till';
import { Alert, Badge, Button, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SelectField, Spinner, Tabs, TextAreaField, TextField } from '../ui';
import { printCreditNote, printReceipt } from '../ui/Receipt';
import { InvoiceButton } from './Invoice';
import { useSaleInvoice } from '../lib/fiscal';
import { useMoneyIn } from '../lib/currency';
import { useToast } from '../ui/toast';
import { OfflineSales, useIsOffline } from './OfflineViews';

type Filter = 'completed' | 'draft' | 'cancelled' | 'all';

/** Online: the full page. Offline (desktop app): a read-only look-up from this computer's copy. */
export function SalesPage() {
  return useIsOffline() ? <OfflineSales /> : <SalesPageOnline />;
}

function SalesPageOnline() {
  const api = useApi();
  const money = useMoney();
  const moneyIn = useMoneyIn();
  const [filter, setFilter] = useState<Filter>('completed');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ['sales', { filter, page, pageSize }],
    queryFn: ({ signal }) => api.sales.page({ status: filter === 'all' ? undefined : filter, page, pageSize, signal }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Sales" subtitle="Every sale, with returns, refunds and voids." />
      <Tabs tabs={[{ id: 'completed', label: 'Completed' }, { id: 'draft', label: 'Parked / drafts' }, { id: 'cancelled', label: 'Cancelled & voided' }, { id: 'all', label: 'All' }]}
        value={filter} onChange={(f) => { setFilter(f); setPage(0); }} />
      <div className="card">
        {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <>
            <DataTable caption="Sales" loading={q.isPending} rows={q.data?.items} rowKey={(s) => s.id} onRowClick={(s) => setOpen(s.id)}
              empty={<EmptyState title="No sales here" />}
              columns={[
                { key: 'n', header: 'Sale', render: (s) => <strong>#{s.sale_number}</strong> },
                { key: 't', header: 'When', render: (s) => <span className="nowrap">{fmtDateTime(s.completed_at ?? s.created_at)}</span> },
                { key: 'i', header: 'Items', render: (s) => <span className="muted">{s.items.length === 1 ? `${formatQty(s.items[0]!.quantity)} × ${s.items[0]!.product_name}` : `${s.items.length} lines`}</span> },
                { key: 'p', header: 'Paid by', render: (s) => [...new Set(s.payments.map((p) => payLabel(p.payment_method)))].join(', ') || '—' },
                { key: 's', header: 'Status', render: (s) => <Badge tone={SALE_STATUS[s.status]?.tone ?? 'neutral'}>{SALE_STATUS[s.status]?.label ?? s.status}</Badge> },
                { key: 'a', header: 'Total', align: 'right', render: (s) => moneyIn(s.total_amount, s.currency_code) },
              ]} />
            <Pager page={page} hasMore={q.data?.hasMore ?? false} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(0); }} busy={q.isFetching} />
          </>
        )}
      </div>
      {open !== null && <SaleDetail id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function useSaleInvalidate() {
  const qc = useQueryClient();
  return () => { for (const k of ['sales', 'sale', 'sale-returns', 'sale-refunds', 'sale-account', 'sale-void', 'sale-fiscal', 'fiscal-status', 'stock', 'movements', 'dashboard', 'session-summary', 'report', 'customer-account', 'party-account', 'party-outstanding', 'party-statement']) void qc.invalidateQueries({ queryKey: [k] }); };
}

function SaleDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const moneyIn = useMoneyIn();
  const shop = useShopBasics();
  const toast = useToast();
  const invalidate = useSaleInvalidate();
  const sale = useQuery({ queryKey: ['sale', id], queryFn: () => api.sales.get(id) });
  const s = sale.data;
  // every amount on a sale is in the sale's own currency
  const money = (v: string | number | null | undefined) => moneyIn(v, s?.currency_code);
  const completed = s?.status === 'completed';
  const returns = useQuery({ queryKey: ['sale-returns', id], enabled: !!s && s.status !== 'draft', queryFn: () => api.sales.returns(id) });
  const refunds = useQuery({ queryKey: ['sale-refunds', id], enabled: !!s && s.status !== 'draft', queryFn: () => api.sales.refunds(id) });
  const voided = useQuery({
    queryKey: ['sale-void', id], enabled: s?.status === 'cancelled',
    queryFn: async () => { try { return await api.sales.getVoid(id); } catch { return null; } },
  });
  const customer = useCustomer(s?.customer_id);
  // a sale with a customer: a return comes off what they owe before any money goes back
  const account = useQuery({ queryKey: ['sale-account', id], enabled: !!s?.customer_id && s.status !== 'draft', queryFn: () => api.sales.account(id) });
  const moneyDue = account.data?.on_account ? d(account.data.money_due) : null;
  const fiscal = useSaleInvoice(s && s.status !== 'draft' ? id : null);
  const users = useUserNames(can(P.usersView));
  const [dialog, setDialog] = useState<'return' | 'void' | { refund: SaleReturn } | null>(null);
  const cancel = useMutation({
    mutationFn: () => api.sales.cancel(id),
    onSuccess: () => { toast.success('Draft cancelled'); invalidate(); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const returnedBy: Record<number, ReturnType<typeof d>> = {};
  for (const r of returns.data ?? []) for (const i of r.items) returnedBy[i.sale_item_id] = (returnedBy[i.sale_item_id] ?? d(0)).plus(d(i.quantity));
  const refundedFor = (returnId: number) => (refunds.data ?? []).filter((r) => r.return_id === returnId).reduce((a, r) => a.plus(d(r.amount)), d(0));
  /** money still to pay back for a return (on account: never more than the sale's money due) */
  const refundLeft = (r: SaleReturn) => {
    const left = r.items.reduce((a, i) => a.plus(d(i.refundable_amount)), d(0)).minus(refundedFor(r.id));
    return moneyDue && left.gt(moneyDue) ? moneyDue : left;
  };
  const paid = (s?.payments ?? []).reduce((a, p) => a.plus(d(p.amount)), d(0));
  const anyReturnable = !!s && s.items.some((i) => d(i.quantity).gt(returnedBy[i.id] ?? 0));
  const hasReturns = (returns.data?.length ?? 0) > 0 || (refunds.data?.length ?? 0) > 0;

  return (
    <Modal title={s ? `Sale #${s.sale_number}` : 'Sale'} onClose={onClose} wide
      footer={s && (
        <div className="row wrap" style={{ width: '100%', justifyContent: 'space-between' }}>
          <div className="row wrap">
            {s.status !== 'draft' && <Button onClick={() => printReceipt({ sale: s, shop: { name: shop?.name ?? '', currency: shop?.default_currency ?? 'USD', locale: shop?.locale?.replace('_', '-') }, customerName: customer.data?.name, cashier: users.data?.[s.completed_by ?? ''], fiscal: fiscal.invoice }).catch((e) => toast.error(errorMessage(e)))} disabled={fiscal.isLoading}>Print receipt</Button>}
            {completed && <InvoiceButton sale={s} />}
            {completed && can(P.salesReturn) && anyReturnable && <Button onClick={() => setDialog('return')}>Return items</Button>}
            {completed && can(P.salesVoid) && !hasReturns && <Button variant="danger" onClick={() => setDialog('void')}>Void sale</Button>}
            {s.status === 'draft' && can(P.salesCancel) && <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel draft</Button>}
          </div>
          <Button onClick={onClose}>Close</Button>
        </div>
      )}>
      {sale.isError ? <ErrorBox message={errorMessage(sale.error)} onRetry={() => sale.refetch()} /> : !s ? <Spinner /> : (
        <div className="stack">
          <div className="grid two">
            <dl className="dl">
              <dt>Status</dt><dd><Badge tone={SALE_STATUS[s.status]?.tone ?? 'neutral'}>{voided.data ? 'Voided' : SALE_STATUS[s.status]?.label ?? s.status}</Badge></dd>
              <dt>{s.completed_at ? 'Completed' : 'Started'}</dt><dd>{fmtDateTime(s.completed_at ?? s.created_at)}</dd>
              <dt>Customer</dt><dd>{s.customer_id ? customer.data?.name ?? '…' : 'Walk-in'}</dd>
              {users.data && <><dt>Served by</dt><dd>{users.data[s.completed_by ?? s.created_by] ?? '—'}</dd></>}
            </dl>
            <div className="totals">
              <span>Subtotal</span><span className="right">{money(s.subtotal)}</span>
              {d(s.discount_total).gt(0) && <><span>Discounts</span><span className="right">−{money(s.discount_total)}</span></>}
              {d(s.tax_total).gt(0) && <><span>{s.tax_inclusive ? 'Includes VAT' : 'VAT'}</span><span className="right">{money(d(s.tax_total).toDecimalPlaces(2).toFixed())}</span></>}
              <span className="grand">Total</span><span className="grand right">{money(s.total_amount)}</span>
              {s.currency_code !== shop?.default_currency && s.exchange_rate && <><span className="muted">Exchange rate</span><span className="right muted" data-testid="sale-rate">1 {shop?.default_currency} = {d(s.exchange_rate).toFixed()} {s.currency_code}</span></>}
              {completed && paid.lt(d(s.total_amount)) && <><span>On account</span><span className="right" style={{ color: 'var(--warn)' }}>{money(d(s.total_amount).minus(paid).toFixed())}</span></>}
              {completed && account.data?.on_account && (d(account.data.returned_amount).gt(0) || d(account.data.paid_amount).gt(paid) || d(account.data.credited_amount).gt(0)) && (
                <><span>Still owed on this sale</span><span className="right">{money(account.data.outstanding_amount)}</span></>
              )}
            </div>
          </div>
          {voided.data && <Alert tone="info">Voided {fmtDateTime(voided.data.created_at)}: {voided.data.reason}</Alert>}
          <div>
            <div className="section-title">Items</div>
            <DataTable caption="Items" rows={s.items} rowKey={(i) => i.id} columns={[
              { key: 'p', header: 'Product', render: (i) => <><strong>{i.product_name}</strong> <span className="muted">{i.variant_name}</span></> },
              { key: 'q', header: 'Qty', align: 'right', render: (i) => <>{formatQty(i.quantity)}{returnedBy[i.id] ? <div className="muted" style={{ fontSize: 12 }}>{formatQty(returnedBy[i.id]!.toFixed())} returned</div> : null}</> },
              { key: 'u', header: 'Price', align: 'right', render: (i) => money(i.unit_price) },
              { key: 'x', header: 'Discount', align: 'right', render: (i) => (d(i.discount_amount).gt(0) ? `−${money(i.discount_amount)}` : '') },
              { key: 'v', header: 'VAT', render: (i) => (i.tax_code ? <span className="mono">{i.tax_code}{i.tax_exempt ? ' exempt' : ` ${d(i.tax_rate).toFixed()}%`}</span> : '') },
              { key: 't', header: 'Total', align: 'right', render: (i) => money(i.line_total) },
            ]} />
          </div>
          {s.payments.length > 0 && (
            <div>
              <div className="section-title">Payments</div>
              <DataTable caption="Payments" rows={s.payments} rowKey={(p) => p.id} columns={[
                { key: 'm', header: 'Method', render: (p) => payLabel(p.payment_method) },
                { key: 'r', header: 'Reference', render: (p) => p.reference ?? '' },
                { key: 'g', header: 'Given', align: 'right', render: (p) => money(p.tendered_amount) },
                { key: 'c', header: 'Change', align: 'right', render: (p) => (d(p.change_given).gt(0) ? money(p.change_given) : '') },
                { key: 'a', header: 'Amount', align: 'right', render: (p) => money(p.amount) },
              ]} />
            </div>
          )}
          {(returns.data?.length ?? 0) > 0 && (
            <div>
              <div className="section-title">Returns</div>
              <DataTable caption="Returns" rows={returns.data} rowKey={(r) => r.id} columns={[
                { key: 't', header: 'When', render: (r) => fmtDateTime(r.created_at) },
                { key: 'i', header: 'Items', render: (r) => r.items.map((i) => `${formatQty(i.quantity)} × ${i.product_name} (${i.item_condition})`).join(', ') },
                { key: 'w', header: 'Reason', render: (r) => r.reason },
                { key: 'v', header: 'Value', align: 'right', render: (r) => money(r.items.reduce((a, i) => a.plus(d(i.refundable_amount)), d(0)).toFixed()) },
                { key: 'f', header: 'Refunded', align: 'right', render: (r) => {
                  const done = refundedFor(r.id);
                  const left = refundLeft(r);
                  if (left.lte(0)) return done.gt(0) ? <Badge tone="success">{money(done.toFixed())}</Badge> : <Badge tone="info">Off the account</Badge>;
                  return can(P.salesRefund) ? <Button small onClick={() => setDialog({ refund: r })}>Refund {money(left.toFixed())}</Button> : money(done.toFixed());
                } },
              ]} />
            </div>
          )}
          {fiscal.docs.length > 0 && (
            <div>
              <div className="section-title">Fiscal receipts</div>
              <DataTable caption="Fiscal receipts" rows={fiscal.docs} rowKey={(f) => f.id} columns={[
                { key: 't', header: 'Document', render: (f) => <>{f.title}{f.simulation && <> <Badge tone="warn">Simulation</Badge></>}</> },
                { key: 'n', header: 'Invoice no.', render: (f) => <span className="mono">{f.fiscal_day_no}/{f.receipt_counter} · {f.receipt_global_no}</span> },
                { key: 'c', header: 'Verification code', render: (f) => <span className="mono">{f.verification_code}</span> },
                { key: 's', header: 'Status', render: (f) => <FiscalStatusBadge status={f.status} error={f.error_message} /> },
                { key: 'a', header: 'Total', align: 'right', render: (f) => money(f.total) },
                { key: 'p', header: '', render: (f) => (f.source_type === 'sale'
                  ? null
                  : <Button small onClick={() => printCreditNote(f, { name: shop?.name ?? '', currency: shop?.default_currency ?? 'USD', locale: shop?.locale?.replace('_', '-') }).catch((e) => toast.error(errorMessage(e)))}>Print credit note</Button>) },
              ]} />
            </div>
          )}
          {(refunds.data?.length ?? 0) > 0 && (
            <div>
              <div className="section-title">Refunds paid</div>
              <DataTable caption="Refunds" rows={refunds.data} rowKey={(r) => r.id} columns={[
                { key: 't', header: 'When', render: (r) => fmtDateTime(r.created_at) },
                { key: 'm', header: 'Method', render: (r) => payLabel(r.payment_method) },
                { key: 'k', header: 'For', render: (r) => (r.void_id ? 'Void' : 'Return') },
                { key: 'a', header: 'Amount', align: 'right', render: (r) => money(r.amount) },
              ]} />
            </div>
          )}
        </div>
      )}
      {dialog === 'return' && s && <ReturnDialog sale={s} returned={returnedBy} onClose={() => setDialog(null)} onReturned={(r) => {
        if (!s.customer_id) return setDialog({ refund: r });
        // on a customer's account: money goes back only if they had paid more than the goods they kept
        void api.sales.account(s.id).then((acc) => {
          const left = r.items.reduce((a, i) => a.plus(d(i.refundable_amount)), d(0));
          if (acc.on_account && d(acc.money_due).lte(0)) {
            toast.success(`Return recorded: ${money(left.toFixed())} came off ${customer.data?.name ?? 'the customer'}’s account`);
            setDialog(null);
          } else setDialog({ refund: r });
        }).catch(() => setDialog({ refund: r }));
      }} />}
      {dialog === 'void' && s && <VoidDialog sale={s} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && s && <RefundDialog sale={s} ret={dialog.refund} maxDue={moneyDue?.toFixed() ?? null} already={refundedFor(dialog.refund.id).toFixed()} onClose={() => setDialog(null)} />}
    </Modal>
  );
}

/* ------------------------------------------------------------------ returns */

const CONDITIONS: { id: ItemCondition; label: string }[] = [
  { id: 'resellable', label: 'Resellable: back into stock' },
  { id: 'damaged', label: 'Damaged: not back into stock' },
  { id: 'unsellable', label: 'Unsellable: not back into stock' },
];

function ReturnDialog({ sale, returned, onClose, onReturned }: { sale: Sale; returned: Record<number, ReturnType<typeof d>>; onClose: () => void; onReturned: (r: SaleReturn) => void }) {
  const api = useApi();
  const toast = useToast();
  const invalidate = useSaleInvalidate();
  const [qty, setQty] = useState<Record<number, string>>({});
  const [cond, setCond] = useState<Record<number, ItemCondition>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const left = (id: number, sold: string) => d(sold).minus(returned[id] ?? 0);
  const chosen = sale.items.filter((i) => qty[i.id] && d(qty[i.id]).gt(0));
  const m = useMutation({
    mutationFn: () => api.sales.createReturn(sale.id, {
      reason: reason.trim(), idempotency_key: key,
      items: chosen.map((i) => ({ sale_item_id: i.id, quantity: d(qty[i.id]).toFixed(), item_condition: cond[i.id] ?? 'resellable' })),
    }),
    onSuccess: (r) => { toast.success('Return recorded'); invalidate(); onReturned(r); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    for (const i of sale.items) {
      const v = qty[i.id];
      if (!v) continue;
      if (!isDecimalString(v)) return setError(`Enter a valid quantity for ${i.product_name}.`);
      if (d(v).gt(left(i.id, i.quantity))) return setError(`Only ${formatQty(left(i.id, i.quantity).toFixed())} of ${i.product_name} can still be returned.`);
    }
    if (!chosen.length) return setError('Enter the quantity coming back for at least one item.');
    if (!reason.trim()) return setError('Give a reason for the return.');
    m.mutate();
  }
  return (
    <Modal title={`Return items from sale #${sale.sale_number}`} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Record return</Button></>}>
      <div className="stack" aria-label="Return items">
        {error && <Alert>{error}</Alert>}
        <DataTable caption="Items to return" rows={sale.items.filter((i) => left(i.id, i.quantity).gt(0))} rowKey={(i) => i.id} columns={[
          { key: 'p', header: 'Product', render: (i) => <><strong>{i.product_name}</strong> <span className="muted">{i.variant_name}</span></> },
          { key: 'l', header: 'Can return', align: 'right', render: (i) => formatQty(left(i.id, i.quantity).toFixed()) },
          { key: 'q', header: 'Returning', render: (i) => <input className="input qty-input" aria-label={`Return quantity of ${i.product_name}`} inputMode="decimal" placeholder="0" value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} /> },
          { key: 'c', header: 'Condition', render: (i) => (
            <select className="input" aria-label={`Condition of ${i.product_name}`} value={cond[i.id] ?? 'resellable'} onChange={(e) => setCond({ ...cond, [i.id]: e.target.value as ItemCondition })}>
              {CONDITIONS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          ) },
        ]} />
        <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="muted">After recording the return you can pay the refund.</div>
      </div>
    </Modal>
  );
}

function useRefundRegister() {
  const { registerId } = useTill();
  const session = useOpenSession(registerId);
  return { registerId: session.data ? registerId : null, pending: session.isPending && !!registerId };
}

function RefundDialog({ sale, ret, already, maxDue, onClose }: { sale: Sale; ret: SaleReturn; already: string; maxDue: string | null; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const moneyIn = useMoneyIn();
  const money = (v: string | number | null | undefined) => moneyIn(v, sale.currency_code);
  const invalidate = useSaleInvalidate();
  const value = ret.items.reduce((a, i) => a.plus(d(i.refundable_amount)), d(0)).minus(d(already));
  // on a customer's account the return first comes off what they owe
  const due = maxDue !== null && value.gt(d(maxDue)) ? d(maxDue) : value;
  const [method, setMethod] = useState<PaymentMethod>((sale.payments[0]?.payment_method as PaymentMethod) ?? 'cash');
  const [amount, setAmount] = useState(due.toDecimalPlaces(2).toFixed(2));
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const till = useRefundRegister();
  const m = useMutation({
    mutationFn: () => api.sales.refundReturn(ret.id, { idempotency_key: key, payment_method: method, amount: d(amount).toFixed(), register_id: method === 'cash' ? till.registerId : null, reference: reference.trim() || null }),
    onSuccess: () => { toast.success('Refund recorded'); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!isDecimalString(amount) || d(amount).lte(0)) return setError('Enter the refund amount.');
    if (d(amount).gt(due)) return setError(`At most ${money(due.toFixed())} can be refunded for this return.`);
    if (method === 'cash' && !till.registerId) return setError('To refund cash, this computer needs an open cash register (Cash registers page).');
    m.mutate();
  }
  return (
    <Modal title="Refund the customer" onClose={onClose}
      footer={<><Button onClick={onClose}>Not now</Button><Button variant="primary" loading={m.isPending} onClick={submit}>Pay refund</Button></>}>
      <div className="stack" aria-label="Refund">
        {error && <Alert>{error}</Alert>}
        {due.lt(value) && <Alert tone="info">This sale was partly on the customer’s account: {money(value.minus(due).toFixed())} of the return came off what they owe.</Alert>}
        <div>Refund due: <strong>{money(due.toFixed())}</strong></div>
        <SelectField label="Refund by" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
          {(['cash', 'card', 'mobile_money', 'other'] as PaymentMethod[]).map((m2) => <option key={m2} value={m2}>{payLabel(m2)}</option>)}
        </SelectField>
        <TextField label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {method !== 'cash' && <TextField label="Reference" value={reference} onChange={(e) => setReference(e.target.value)} />}
      </div>
    </Modal>
  );
}

/* --------------------------------------------------------------------- void */

function VoidDialog({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const moneyIn = useMoneyIn();
  const money = (v: string | number | null | undefined) => moneyIn(v, sale.currency_code);
  const invalidate = useSaleInvalidate();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const till = useRefundRegister();
  const paid = sale.payments.reduce((a, p) => a.plus(d(p.amount)), d(0));
  const onAccount = d(sale.total_amount).minus(paid);
  const hasCash = sale.payments.some((p) => p.payment_method === 'cash');
  const m = useMutation({
    mutationFn: () => api.sales.void(sale.id, {
      idempotency_key: key, reason: reason.trim(), register_id: hasCash ? till.registerId : null,
      refunds: sale.payments.map((p) => ({ payment_method: p.payment_method as PaymentMethod, amount: d(p.amount).toFixed(), reference: p.reference })),
    }),
    onSuccess: () => { toast.success(`Sale #${sale.sale_number} voided`); invalidate(); onClose(); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!reason.trim()) return setError('Give a reason for voiding.');
    if (hasCash && !till.registerId) return setError('This sale was paid in cash: the cash goes back from an open register on this computer (Cash registers page).');
    m.mutate();
  }
  return (
    <Modal title={`Void sale #${sale.sale_number}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Keep the sale</Button><Button variant="danger" loading={m.isPending} onClick={submit}>{sale.payments.length ? 'Void and refund' : 'Void'}</Button></>}>
      <div className="stack" aria-label="Void sale">
        {error && <Alert>{error}</Alert>}
        <div>Voiding cancels the whole sale and puts the items back into stock.{sale.payments.length ? ' It refunds what was paid at the till:' : ''}</div>
        {sale.payments.length > 0 && <ul style={{ margin: 0 }}>{sale.payments.map((p) => <li key={p.id}>{payLabel(p.payment_method)}: {money(p.amount)}</li>)}</ul>}
        {onAccount.gt(0) && <Alert tone="info">{money(onAccount.toFixed())} went on the customer’s account: that is cancelled, so they no longer owe it. Anything they already paid towards it stays on their account as credit.</Alert>}
        <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}

export function FiscalStatusBadge({ status, error }: { status: string; error?: string | null }) {
  if (status === 'submitted') return <Badge tone="success">Accepted</Badge>;
  if (status === 'rejected') return <span title={error ?? ''}><Badge tone="danger">Rejected</Badge></span>;
  return <span title={error ?? ''}><Badge tone="warn">{error ? 'Waiting (retrying)' : 'Sending'}</Badge></span>;
}
