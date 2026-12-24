/**
 * Quotes: priced offers to a customer, valid until a date. Printed or saved as PDF on A4; when the
 * customer accepts, "Turn into a sale" keeps the quoted prices or uses today's, makes a draft sale
 * and opens it at the till to take payment (or put it on the customer's account).
 */
import { P, cents, d, isDecimalString, lineVat, localCustomers, searchCatalog, taxFor, uuid, type Catalog, type Customer, type OutboxOp, type Product, type Quote, type QuoteItem, type QuoteSummary, type Variant } from '@chimppos/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorMessage } from '../lib/errors';
import { fmtDate, useLocations, useMoney, useShopBasics, useUnits } from '../lib/hooks';
import { useCustomer } from '../lib/lookup';
import { useApi, useAuth, useOffline } from '../lib/session';
import { useTaxMode } from '../lib/tax';
import { useShopLogo } from '../layout/Brand';
import { A4Preview, QuoteDocument } from '../ui/A4';
import { Alert, Badge, Button, ConfirmDialog, DataTable, EmptyState, ErrorBox, Modal, PageHeader, Pager, SearchInput, SelectField, Spinner, Tabs, TextAreaField, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { CustomerPicker } from './PosPage';

type Filter = 'open' | 'expired' | 'accepted' | 'cancelled' | 'all';
export const quoteNo = (n: number) => `Q-${String(n).padStart(4, '0')}`;
const isoDay = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
const inDays = (n: number) => { const t = new Date(); t.setDate(t.getDate() + n); return isoDay(t); };

export function QuoteStatusBadge({ q }: { q: QuoteSummary }) {
  if (q.status === 'accepted') return <Badge tone="success">{q.sale_status === 'completed' ? `Sold · #${q.sale_number}` : q.sale_status === 'cancelled' ? 'Sale cancelled' : `Accepted · draft #${q.sale_number}`}</Badge>;
  if (q.status === 'cancelled') return <Badge tone="neutral">Cancelled</Badge>;
  if (q.expired) return <Badge tone="warn">Expired</Badge>;
  return <Badge tone="info">Open</Badge>;
}

export function QuotesPage() {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const [filter, setFilter] = useState<Filter>('open');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const off = useOffline();
  const offline = off.capable && !off.online;
  const mine = off.outbox.filter((o) => o.op_type === 'quote.create');
  const [printing, setPrinting] = useState<OutboxOp | null>(null);
  const shop = useShopBasics();
  const logo = useShopLogo();
  const q = useQuery({
    queryKey: ['quotes', { filter, search, page, pageSize }],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => api.quotes.page({ status: filter === 'all' ? undefined : filter, search: search || undefined, page, pageSize, signal }),
  });
  return (
    <>
      <PageHeader title="Quotes" subtitle="Prices for a customer, valid until a date. Print them or save as PDF; turn one into a sale when the customer accepts."
        actions={can(P.salesCreate) && <Button variant="primary" onClick={() => setOpen('new')}>New quote</Button>} />
      {mine.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-pad stack">
            <strong>Made on this computer{offline ? ' while offline' : ''}</strong>
            <DataTable caption="Quotes made on this computer" rows={mine} rowKey={(o) => o.client_op_id} onRowClick={setPrinting}
              columns={[
                { key: 'n', header: 'Quote', render: (o) => <strong>{localQuoteNumber(o)}</strong> },
                { key: 'c', header: 'Customer', render: (o) => o.customer_name ?? <span className="muted">—</span> },
                { key: 'd', header: 'Made', render: (o) => fmtDate(o.client_created_at ?? '') },
                { key: 't', header: 'Total', align: 'right', render: (o) => money(o.total) },
                { key: 's', header: 'Status', render: (o) => (o.status === 'done' ? <Badge tone="success">Sent</Badge> : o.status === 'rejected' ? <Badge tone="danger">Refused: {o.error?.message}</Badge> : <Badge tone="warn">Waiting to be sent</Badge>) },
                { key: 'p', header: '', render: (o) => <Button small onClick={(e) => { e.stopPropagation(); setPrinting(o); }}>Print / PDF</Button> },
              ]} />
          </div>
        </div>
      )}
      {offline && <Alert tone="info">Offline: the quotes list needs the connection. New quotes can still be made and printed: they are saved on this computer and get their number when the connection is back.</Alert>}
      <div className="card" hidden={offline}>
        <div className="card-pad stack">
          <div className="spread wrap" style={{ gap: 12 }}>
            <Tabs<Filter> value={filter} onChange={(f) => { setFilter(f); setPage(0); }}
              tabs={[{ id: 'open', label: 'Open' }, { id: 'expired', label: 'Expired' }, { id: 'accepted', label: 'Accepted' }, { id: 'cancelled', label: 'Cancelled' }, { id: 'all', label: 'All' }]} />
            <div style={{ minWidth: 260 }}><SearchInput value={search} onChange={(v) => { setSearch(v); setPage(0); }} label="Find a quote" placeholder="Quote number or customer" /></div>
          </div>
          {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
            <DataTable caption="Quotes" loading={q.isPending} rows={q.data?.items} rowKey={(x) => x.id} onRowClick={(x) => setOpen(x.id)}
              empty={<EmptyState title={filter === 'open' ? 'No open quotes' : 'No quotes here'}>{can(P.salesCreate) ? 'Use “New quote” to price items for a customer.' : null}</EmptyState>}
              columns={[
                { key: 'n', header: 'Quote', render: (x) => <strong>{quoteNo(x.quote_number)}</strong> },
                { key: 'c', header: 'Customer', render: (x) => x.customer_name ?? <span className="muted">—</span> },
                { key: 'd', header: 'Date', render: (x) => fmtDate(x.created_at) },
                { key: 'v', header: 'Valid until', render: (x) => fmtDate(x.valid_until) },
                { key: 't', header: 'Total', align: 'right', render: (x) => money(x.total_amount) },
                { key: 's', header: 'Status', render: (x) => <QuoteStatusBadge q={x} /> },
              ]} />
          )}
          {q.data && <Pager page={page} hasMore={q.data.hasMore} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(0); }} busy={q.isFetching} />}
        </div>
      </div>
      {open === 'new' && <QuoteEditor onClose={() => setOpen(null)} onSaved={(x) => setOpen(x.id)} onSavedHere={(o) => { setOpen(null); setPrinting(o); }} />}
      {printing && <A4Preview title={`Quote ${localQuoteNumber(printing)}`} onClose={() => setPrinting(null)}
        doc={<QuoteDocument quote={localQuote(printing)} customer={localCustomerOf(off.engine.getCatalog(), printing)} lh={{ shop, logo }} money={money} number={localQuoteNumber(printing)} />} />}
      {typeof open === 'number' && <QuoteView id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

interface Line { key: string; variantId: number; name: string; productName?: string; variantName?: string; taxRateId?: number | null; sku: string | null; unit: string; allowsDecimal: boolean; listPrice: string; qty: string; price: string; discount: string }
let seq = 0;
const lineAmount = (l: Line) => (isDecimalString(l.qty, 4) && isDecimalString(l.price, 4) ? cents(d(l.qty).times(d(l.price))).minus(isDecimalString(l.discount || '0', 2) ? cents(d(l.discount || 0)) : 0) : d(0));

/** What a quote made on this computer needs for printing before the server has it. */
interface LocalQuoteMeta {
  valid_until: string; notes: string | null; tax_inclusive: boolean; vat: boolean;
  lines: { name: string; variant_name: string; sku: string | null; unit: string; tax: { code: string; percent: string; exempt: boolean } | null }[];
}

const localCustomerOf = (c: Catalog, o: OutboxOp) => {
  const id = (o.payload as { customer_id?: number | null }).customer_id;
  return id ? localCustomers(c).find((x) => x.id === id) ?? null : null;
};

export function localQuoteNumber(o: OutboxOp): string {
  const n = (o.result as { quote_number?: number } | null)?.quote_number;
  return n ? quoteNo(n) : `Draft ${o.local_number}`;
}

/** A quote made on this computer, shaped like the server's (VAT worked out the same way), for the A4 page. */
export function localQuote(o: OutboxOp): Quote {
  const p = o.payload as { location_id: number; customer_id: number | null; customer_name: string | null; valid_until: string; notes: string | null; items: { variant_id: number; quantity: string; unit_price: string; discount_amount: string | null }[] };
  const m = (o.meta ?? {}) as unknown as LocalQuoteMeta;
  let subtotal = d(0), discounts = d(0), taxes = d(0), total = d(0);
  const items: QuoteItem[] = p.items.map((i, n) => {
    const line = m.lines?.[n];
    const sub = cents(d(i.quantity).times(d(i.unit_price)));
    const disc = cents(d(i.discount_amount ?? 0));
    const t = m.vat && line?.tax ? { code: line.tax.code, percent: d(line.tax.percent), exempt: line.tax.exempt } : null;
    const r = lineVat(sub.minus(disc), t, m.tax_inclusive);
    subtotal = subtotal.plus(sub); discounts = discounts.plus(disc); taxes = taxes.plus(r.tax); total = total.plus(r.total);
    return {
      id: n + 1, line_no: n + 1, variant_id: i.variant_id, product_name: line?.name ?? 'Item', variant_name: line?.variant_name ?? '', sku: line?.sku ?? null,
      unit_code: line?.unit ?? 'each', quantity: i.quantity, unit_price: i.unit_price, discount_amount: disc.toFixed(), tax_rate: t ? t.percent.toFixed() : '0',
      tax_code: t?.code ?? null, tax_exempt: !!t?.exempt, tax_amount: r.tax.toFixed(), line_subtotal: sub.toFixed(), line_total: r.total.toFixed(), current_price: null,
    };
  });
  const number = (o.result as { quote_number?: number } | null)?.quote_number ?? 0;
  return {
    id: (o.result as { quote_id?: number } | null)?.quote_id ?? 0, quote_number: number, location_id: p.location_id, location_name: '', customer_id: p.customer_id,
    customer_name: o.customer_name ?? p.customer_name, status: 'open', expired: false, valid_until: p.valid_until, currency_code: o.currency, total_amount: total.toFixed(),
    sale_id: null, sale_number: null, sale_status: null, created_at: o.client_created_at ?? new Date().toISOString(), notes: p.notes, subtotal: subtotal.toFixed(),
    discount_total: discounts.toFixed(), tax_total: taxes.toFixed(), tax_inclusive: m.tax_inclusive, accepted_at: null, cancelled_at: null, created_by: o.user_id,
    created_by_name: o.user_name, updated_at: o.client_created_at ?? '', version: 0, items,
  };
}

function QuoteEditor({ quote, onClose, onSaved, onSavedHere }: { quote?: Quote; onClose: () => void; onSaved: (q: Quote) => void; onSavedHere?: (o: OutboxOp) => void }) {
  const api = useApi();
  const off = useOffline();
  const offline = off.capable && !off.online && !quote;
  const copy = off.engine.getCatalog();
  const { user } = useAuth();
  const taxMode = useTaxMode();
  const money = useMoney();
  const toast = useToast();
  const qc = useQueryClient();
  const units = useUnits();
  const locations = useLocations();
  const existingCustomer = useCustomer(quote?.customer_id);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [typedName, setTypedName] = useState(quote && !quote.customer_id ? quote.customer_name ?? '' : '');
  const [picking, setPicking] = useState(false);
  const [dropped, setDropped] = useState(false);
  const unitList = units.data ?? (offline ? copy.units : []);
  const active = (locations.data ?? (offline ? Object.values(copy.locations) : [])).filter((l) => l.is_active);
  const [locationId, setLocationId] = useState<number | null>(quote?.location_id ?? null);
  const loc = locationId ?? (active.find((l) => l.is_default) ?? active[0])?.id ?? null;
  const [validUntil, setValidUntil] = useState(quote?.valid_until ?? inDays(14));
  const [notes, setNotes] = useState(quote?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(() => (quote?.items ?? []).map((i) => ({
    key: `l${seq++}`, variantId: i.variant_id, name: `${i.product_name}${i.variant_name && !/^(default|each)$/i.test(i.variant_name) ? ` (${i.variant_name})` : ''}`,
    sku: i.sku, unit: i.unit_code, allowsDecimal: true, listPrice: i.current_price ?? i.unit_price, qty: d(i.quantity).toFixed(), price: d(i.unit_price).toFixed(),
    discount: d(i.discount_amount).isZero() ? '' : d(i.discount_amount).toFixed(),
  })));
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const products = useQuery({
    queryKey: ['quote-products', search],
    enabled: search.trim().length > 0 && !offline,
    queryFn: ({ signal }) => api.products.page({ search: search.trim(), pageSize: 20, signal }),
  });
  const chosen = customer ?? (quote?.customer_id && !dropped ? existingCustomer.data ?? null : null);
  const add = (p: Product, v: Variant) => {
    const unit = unitList.find((u) => u.id === v.unit_id);
    setLines((ls) => {
      const i = ls.findIndex((l) => l.variantId === v.id);
      if (i >= 0) return ls.map((l, n) => (n === i ? { ...l, qty: d(l.qty || 0).plus(1).toFixed() } : l));
      return [...ls, {
        key: `l${seq++}`, variantId: v.id, name: `${p.name}${v.name && !/^(default|each)$/i.test(v.name) ? ` (${v.name})` : ''}`, productName: p.name, variantName: v.name, taxRateId: v.tax_rate_id ?? null, sku: v.sku ?? null,
        unit: unit?.code ?? 'each', allowsDecimal: unit?.allows_decimal ?? true, listPrice: d(v.selling_price).toFixed(), qty: '1', price: d(v.selling_price).toFixed(), discount: '',
      }];
    });
    setSearch('');
  };
  const set = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce((a, l) => a.plus(lineAmount(l)), d(0));

  const saveHere = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error('Not signed in.');
      const body = {
        location_id: loc!, customer_id: chosen?.id ?? null, customer_name: chosen ? null : typedName.trim() || null, valid_until: validUntil, notes: notes.trim() || null,
        items: lines.map((l) => ({ variant_id: l.variantId, quantity: d(l.qty).toFixed(), unit_price: d(l.price).toFixed(), discount_amount: l.discount ? d(l.discount).toFixed() : null })),
      };
      const meta: LocalQuoteMeta = {
        valid_until: validUntil, notes: body.notes, tax_inclusive: taxMode.inclusive, vat: taxMode.vatRegistered,
        lines: lines.map((l) => {
          const t = taxFor(copy.taxRates, l.taxRateId ?? null);
          return { name: l.productName ?? l.name, variant_name: l.variantName ?? '', sku: l.sku, unit: l.unit, tax: t ? { code: t.code, percent: t.percent.toFixed(), exempt: t.exempt } : null };
        }),
      };
      const op: OutboxOp = {
        client_op_id: uuid(), op_type: 'quote.create', client_created_at: new Date().toISOString(), payload: body,
        user_id: user.user_id, user_name: user.name, local_number: await off.engine.nextNumber(), total: '0', currency: copy.currency,
        customer_name: chosen?.name ?? (typedName.trim() || null), meta: meta as unknown as Record<string, unknown>, status: 'pending', attempts: 0,
      };
      op.total = d(localQuote(op).total_amount).toFixed(2);
      await off.engine.record(op);
      return op;
    },
    onSuccess: (op) => { toast.success('Quote saved on this computer: it gets its number when the connection is back'); onSavedHere?.(op); },
    onError: (e) => setError(errorMessage(e)),
  });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        location_id: loc!, customer_id: chosen?.id ?? null, customer_name: chosen ? null : typedName.trim() || null, valid_until: validUntil, notes: notes.trim() || null,
        items: lines.map((l) => ({ variant_id: l.variantId, quantity: d(l.qty).toFixed(), unit_price: d(l.price).toFixed(), discount_amount: l.discount ? d(l.discount).toFixed() : null })),
      };
      return quote ? api.quotes.update(quote.id, { ...body, expected_version: quote.version }) : api.quotes.create(body);
    },
    onSuccess: (q) => {
      toast.success(quote ? `${quoteNo(q.quote_number)} saved` : `${quoteNo(q.quote_number)} created`);
      void qc.invalidateQueries({ queryKey: ['quotes'] });
      void qc.invalidateQueries({ queryKey: ['quote', q.id] });
      onSaved(q);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (!loc) return setError('No branch is set up.');
    if (!lines.length) return setError('Add at least one item.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) return setError('Choose the date the prices are valid until.');
    for (const l of lines) {
      if (!isDecimalString(l.qty, l.allowsDecimal ? 4 : 0) || d(l.qty).lte(0)) return setError(`Check the quantity of ${l.name}${l.allowsDecimal ? '' : ' (whole numbers only)'}.`);
      if (!isDecimalString(l.price, 4)) return setError(`Check the price of ${l.name}.`);
      if (l.discount && (!isDecimalString(l.discount, 2) || d(l.discount).gt(cents(d(l.qty).times(d(l.price)))))) return setError(`The discount on ${l.name} is more than the line.`);
    }
    if (offline) saveHere.mutate();
    else save.mutate();
  }

  if (picking) return <CustomerPicker onPick={(c) => { setCustomer(c); setTypedName(''); setPicking(false); }} onClose={() => setPicking(false)} />;
  return (
    <Modal title={quote ? `Edit ${quoteNo(quote.quote_number)}` : 'New quote'} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending || saveHere.isPending} onClick={submit}>{quote ? 'Save quote' : offline ? 'Save quote offline' : 'Create quote'}</Button></>}>
      <div className="stack" aria-label="Quote">
        {error && <Alert>{error}</Alert>}
        {offline && <Alert tone="info">Offline: products and customers come from this computer’s copy. The quote is saved here, can be printed straight away, and gets its number when the connection is back.</Alert>}
        <div className="form-grid">
          <div className="field full">
            <span className="label">Customer</span>
            <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
              {chosen ? <strong data-testid="quote-customer">{chosen.name}</strong> : <span className="muted">Not on the customer list: type a name below, or choose a customer</span>}
              <Button small onClick={() => setPicking(true)}>{chosen ? 'Change' : 'Choose customer'}</Button>
              {chosen && <Button small variant="ghost" onClick={() => { setCustomer(null); setDropped(true); }}>Remove</Button>}
            </div>
          </div>
          {!chosen && <TextField label="Name on the quote" value={typedName} onChange={(e) => setTypedName(e.target.value)} placeholder="e.g. Tendai Moyo" />}
          {active.length > 1 && (
            <SelectField label="Branch" value={loc ?? ''} onChange={(e) => setLocationId(Number(e.target.value))}>
              {active.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SelectField>
          )}
          <TextField label="Valid until" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
        </div>

        <div>
          <SearchInput value={search} onChange={setSearch} label="Add items" placeholder="Search products by name, SKU or barcode" delay={250} />
          {search.trim() && (
            <div className="quote-pick" aria-label="Matching products">
              {!offline && products.isPending ? <Spinner /> : (
                <DataTable caption="Matching products" rows={offline ? searchCatalog(off.engine.products(), search, 20) : (products.data?.items ?? []).filter((p) => p.is_active).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ p, v })))}
                  rowKey={(r) => r.v.id} onRowClick={(r) => add(r.p, r.v)} empty={<EmptyState title="No matching products" />}
                  columns={[
                    { key: 'n', header: 'Product', render: (r) => <span>{r.p.name}{r.v.name && !/^(default|each)$/i.test(r.v.name) ? <span className="muted"> · {r.v.name}</span> : null}</span> },
                    { key: 's', header: 'SKU', render: (r) => r.v.sku ?? '' },
                    { key: 'p', header: 'Price', align: 'right', render: (r) => money(r.v.selling_price) },
                  ]} />
              )}
            </div>
          )}
        </div>

        {lines.length === 0 ? <EmptyState title="No items yet">Search above and click a product to add it.</EmptyState> : (
          <div className="table-wrap">
            <table className="table quote-lines" aria-label="Quote lines">
              <thead><tr><th>Item</th><th style={{ width: 90 }}>Qty</th><th style={{ width: 110 }}>Unit price</th><th style={{ width: 100 }}>Discount</th><th className="num">Amount</th><th /></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key}>
                    <td>{l.name}{l.sku ? <div className="muted" style={{ fontSize: 12 }}>{l.sku}</div> : null}
                      {isDecimalString(l.price, 4) && d(l.price).lt(d(l.listPrice)) && <div className="muted" style={{ fontSize: 12 }}>Usual price {money(l.listPrice)}</div>}</td>
                    <td><input className="input" aria-label={`Quantity of ${l.name}`} inputMode="decimal" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} /></td>
                    <td><input className="input" aria-label={`Price of ${l.name}`} inputMode="decimal" value={l.price} onChange={(e) => set(l.key, { price: e.target.value })} /></td>
                    <td><input className="input" aria-label={`Discount on ${l.name}`} inputMode="decimal" value={l.discount} placeholder="0.00" onChange={(e) => set(l.key, { discount: e.target.value })} /></td>
                    <td className="num">{money(lineAmount(l).toFixed())}</td>
                    <td><Button small variant="ghost" aria-label={`Remove ${l.name}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>✕</Button></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={4} style={{ textAlign: 'right' }}><strong>Total</strong></td><td className="num"><strong data-testid="quote-editor-total">{money(total.toFixed())}</strong></td><td /></tr></tfoot>
            </table>
          </div>
        )}
        <TextAreaField label="Notes on the quote" value={notes} onChange={(e) => setNotes(e.target.value)} hint="e.g. delivery, payment terms, lead time. Printed on the quote." />
        <div className="muted" style={{ fontSize: 13 }}>VAT is worked out per item as on a sale when you save. Quoting does not reserve stock.</div>
      </div>
    </Modal>
  );
}

function QuoteView({ id, onClose }: { id: number; onClose: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const shop = useShopBasics();
  const logo = useShopLogo();
  const q = useQuery({ queryKey: ['quote', id], queryFn: () => api.quotes.get(id) });
  const customer = useCustomer(q.data?.customer_id);
  const [mode, setMode] = useState<'edit' | 'print' | 'cancel' | 'convert' | null>(null);
  const cancel = useMutation({
    mutationFn: () => api.quotes.cancel(id, q.data!.version),
    onSuccess: () => { toast.success('Quote cancelled'); void qc.invalidateQueries({ queryKey: ['quotes'] }); void qc.invalidateQueries({ queryKey: ['quote', id] }); setMode(null); },
    onError: (e) => { toast.error(errorMessage(e)); setMode(null); },
  });
  const x = q.data;
  if (mode === 'edit' && x) return <QuoteEditor quote={x} onClose={() => setMode(null)} onSaved={() => setMode(null)} />;
  if (mode === 'print' && x) return <A4Preview title={`${quoteNo(x.quote_number)}`} onClose={() => setMode(null)} doc={<QuoteDocument quote={x} customer={customer.data} lh={{ shop, logo }} money={money} />} />;
  if (mode === 'convert' && x) return <ConvertDialog quote={x} onClose={() => setMode(null)} onDone={(saleId) => navigate('/pos', { state: { resumeSaleId: saleId } })} />;
  const convertible = !!x && (x.status === 'open' || (x.status === 'accepted' && x.sale_status === 'cancelled'));
  return (
    <Modal title={x ? `Quote ${quoteNo(x.quote_number)}` : 'Quote'} onClose={onClose} wide
      footer={x && (
        <div className="row wrap" style={{ width: '100%', justifyContent: 'space-between' }}>
          <div className="row wrap">
            <Button onClick={() => setMode('print')}>Print / PDF</Button>
            {x.status === 'open' && can(P.salesCreate) && <Button onClick={() => setMode('edit')}>Edit</Button>}
            {x.status === 'open' && can(P.salesCreate) && <Button variant="danger" onClick={() => setMode('cancel')}>Cancel quote</Button>}
            {x.status === 'accepted' && x.sale_status === 'draft' && can(P.salesCreate) && <Button onClick={() => navigate('/pos', { state: { resumeSaleId: x.sale_id } })}>Finish the sale at the till</Button>}
          </div>
          <div className="row">
            <Button onClick={onClose}>Close</Button>
            {convertible && can(P.salesCreate) && <Button variant="primary" onClick={() => setMode('convert')}>Turn into a sale</Button>}
          </div>
        </div>
      )}>
      {q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : !x ? <Spinner /> : (
        <div className="stack">
          <div className="grid two">
            <dl className="dl">
              <dt>Status</dt><dd><QuoteStatusBadge q={x} /></dd>
              <dt>Customer</dt><dd>{x.customer_name ?? '—'}</dd>
              <dt>Date</dt><dd>{fmtDate(x.created_at)}{x.created_by_name ? ` · by ${x.created_by_name}` : ''}</dd>
              <dt>Valid until</dt><dd>{fmtDate(x.valid_until)}</dd>
              {x.notes && <><dt>Notes</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{x.notes}</dd></>}
            </dl>
            <div className="totals">
              <span>Subtotal</span><span className="right">{money(x.subtotal)}</span>
              {d(x.discount_total).gt(0) && <><span>Discounts</span><span className="right">−{money(x.discount_total)}</span></>}
              {d(x.tax_total).gt(0) && <><span>{x.tax_inclusive ? 'Includes VAT' : 'VAT'}</span><span className="right">{money(d(x.tax_total).toDecimalPlaces(2).toFixed())}</span></>}
              <span className="grand">Total</span><span className="grand right" data-testid="quote-total">{money(x.total_amount)}</span>
            </div>
          </div>
          {x.expired && <Alert tone="info">This quote expired on {fmtDate(x.valid_until)}. You can still turn it into a sale: check the prices first.</Alert>}
          <DataTable caption="Items" rows={x.items} rowKey={(i) => i.id}
            columns={[
              { key: 'n', header: 'Item', render: (i) => <>{i.product_name}{i.variant_name && !/^(default|each)$/i.test(i.variant_name) ? <span className="muted"> · {i.variant_name}</span> : null}</> },
              { key: 'q', header: 'Qty', align: 'right', render: (i) => d(i.quantity).toFixed() },
              { key: 'p', header: 'Quoted price', align: 'right', render: (i) => money(i.unit_price) },
              { key: 'c', header: 'Price today', align: 'right', render: (i) => (i.current_price === null ? <Badge tone="warn">Not sold now</Badge> : d(i.current_price).eq(d(i.unit_price)) ? <span className="muted">same</span> : money(i.current_price)) },
              { key: 'd', header: 'Discount', align: 'right', render: (i) => (d(i.discount_amount).gt(0) ? `−${money(i.discount_amount)}` : '') },
              { key: 't', header: 'Amount', align: 'right', render: (i) => money(i.line_total) },
            ]} />
        </div>
      )}
      {mode === 'cancel' && <ConfirmDialog title="Cancel this quote?" message="The quote stays in the list, marked cancelled. It cannot be turned into a sale after that." confirmLabel="Cancel quote" danger busy={cancel.isPending} onConfirm={() => cancel.mutate()} onClose={() => setMode(null)} />}
    </Modal>
  );
}

function ConvertDialog({ quote, onClose, onDone }: { quote: Quote; onClose: () => void; onDone: (saleId: number) => void }) {
  const api = useApi();
  const { can } = useAuth();
  const money = useMoney();
  const toast = useToast();
  const qc = useQueryClient();
  const [use, setUse] = useState<'quoted' | 'today'>(quote.expired ? 'today' : 'quoted');
  const pick = (u: 'quoted' | 'today') => Object.fromEntries(quote.items.map((i) => [i.line_no, d(u === 'today' && i.current_price !== null ? i.current_price : i.unit_price).toFixed()]));
  const [prices, setPrices] = useState<Record<number, string>>(() => pick(use));
  const [error, setError] = useState<string | null>(null);
  const gone = quote.items.filter((i) => i.current_price === null);
  const below = quote.items.filter((i) => i.current_price !== null && isDecimalString(prices[i.line_no] ?? '', 4) && d(prices[i.line_no]!).lt(d(i.current_price)));
  const choose = (u: 'quoted' | 'today') => { setUse(u); setPrices(pick(u)); };
  const amount = (i: Quote['items'][number]) => {
    const p = prices[i.line_no] ?? '';
    if (!isDecimalString(p, 4)) return null;
    const sub = cents(d(i.quantity).times(d(p)));
    return sub.minus(d(i.discount_amount).gt(sub) ? sub : d(i.discount_amount));
  };
  const total = quote.items.reduce((a, i) => a.plus(amount(i) ?? 0), d(0));
  const go = useMutation({
    mutationFn: () => api.quotes.convert(quote.id, {
      expected_version: quote.version,
      lines: quote.items.map((i) => {
        const sub = cents(d(i.quantity).times(d(prices[i.line_no]!)));
        return { line_no: i.line_no, unit_price: d(prices[i.line_no]!).toFixed(), discount_amount: d(i.discount_amount).gt(0) ? (d(i.discount_amount).gt(sub) ? sub : d(i.discount_amount)).toFixed() : null };
      }),
    }),
    onSuccess: (out) => {
      toast.success(`${quoteNo(quote.quote_number)} is now draft sale #${out.sale.sale_number}: take payment at the till`);
      void qc.invalidateQueries({ queryKey: ['quotes'] });
      void qc.invalidateQueries({ queryKey: ['quote', quote.id] });
      void qc.invalidateQueries({ queryKey: ['sales'] });
      onDone(out.sale.id);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit() {
    setError(null);
    if (gone.length) return setError(`${gone.map((i) => i.product_name).join(', ')} ${gone.length === 1 ? 'is' : 'are'} no longer sold: edit the quote and remove ${gone.length === 1 ? 'it' : 'them'} first.`);
    for (const i of quote.items) {
      const p = prices[i.line_no] ?? '';
      if (!isDecimalString(p, 4)) return setError(`Check the price of ${i.product_name}.`);
      if (i.current_price !== null && d(p).gt(d(i.current_price))) return setError(`${i.product_name}: a sale cannot be above today's price (${money(i.current_price)}). Use today's price or lower.`);
    }
    if (below.length && !can(P.salesDiscount)) return setError('Some prices are below today’s prices, which needs a manager (permission to give discounts). Use today’s prices, or ask a manager to do this.');
    go.mutate();
  }
  return (
    <Modal title={`Turn ${quoteNo(quote.quote_number)} into a sale`} onClose={onClose} wide
      footer={<><Button onClick={onClose}>Back</Button><Button variant="primary" loading={go.isPending} onClick={submit}>Make the sale ({money(total.toFixed())})</Button></>}>
      <div className="stack" aria-label="Turn into a sale">
        {error && <Alert>{error}</Alert>}
        <div className="row wrap" role="group" aria-label="Prices" style={{ gap: 8 }}>
          <Button aria-pressed={use === 'quoted'} onClick={() => choose('quoted')}>Keep the quoted prices</Button>
          <Button aria-pressed={use === 'today'} onClick={() => choose('today')}>Use today’s prices</Button>
        </div>
        {quote.expired && <Alert tone="info">The quote expired on {fmtDate(quote.valid_until)}, so today’s prices are suggested. You can change any price below.</Alert>}
        <div className="table-wrap">
          <table className="table quote-lines" aria-label="Sale prices">
            <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Quoted</th><th className="num">Today</th><th style={{ width: 120 }}>Sell at</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {quote.items.map((i) => {
                const a = amount(i);
                return (
                  <tr key={i.line_no}>
                    <td>{i.product_name}{d(i.discount_amount).gt(0) && <div className="muted" style={{ fontSize: 12 }}>Discount −{money(i.discount_amount)} kept</div>}</td>
                    <td className="num">{d(i.quantity).toFixed()}</td>
                    <td className="num">{money(i.unit_price)}</td>
                    <td className="num">{i.current_price === null ? <Badge tone="warn">Not sold now</Badge> : money(i.current_price)}</td>
                    <td><input className="input" aria-label={`Sale price of ${i.product_name}`} inputMode="decimal" value={prices[i.line_no] ?? ''} onChange={(e) => setPrices({ ...prices, [i.line_no]: e.target.value })} /></td>
                    <td className="num">{a ? money(a.toFixed()) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {below.length > 0 && <div className="muted" style={{ fontSize: 13 }}>{below.length} {below.length === 1 ? 'price is' : 'prices are'} below today’s price: that counts as a discount{can(P.salesDiscount) ? '.' : ', which needs a manager.'}</div>}
        <div className="muted" style={{ fontSize: 13 }}>This makes a draft sale{quote.customer_id ? ` for ${quote.customer_name}` : ''} and opens it at the till, where you take payment{quote.customer_id ? ' or put it on their account' : ''}. Stock leaves when the sale is completed.</div>
      </div>
    </Modal>
  );
}
