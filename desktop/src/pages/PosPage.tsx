import { ApiError, NetworkError, P, addCustomerAtTill, searchCustomers, uuid as newKey, type ParkedCart, browseCatalog, canAddCustomerAtTill, catalogAllowsDecimal, cents, d, findLocal, formatQty, isDecimalString, offlineReceipt, uuid, type Customer, type PaymentMethod, type Product, type ReceiptDoc, type Sale, type SaleLineInput, type SalePaymentInput, type Variant } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { errorMessage } from '../lib/errors';
import { fmtDateTime, useLocations, useMoney, useShopBasics, useUnits } from '../lib/hooks';
import { payLabel } from '../lib/labels';
import { findCustomer } from '../lib/lookup';
import { useApi, useAuth, useOffline } from '../lib/session';
import { useOpenSession, useRegisters, useTill } from '../lib/till';
import { Alert, Badge, Button, DataTable, EmptyState, ErrorBox, Modal, SearchInput, Spinner, TextField } from '../ui';
import { Receipt, ReceiptView, printDocument, printReceipt } from '../ui/Receipt';
import { NewLaybyDialog, SlipDialog } from './LaybysPage';
import { InvoiceButton } from './Invoice';
import { loadPrinter, openCashDrawer, targetOf } from '../lib/printer';
import { useSaleInvoice } from '../lib/fiscal';
import { convertPrice, rateText, useCurrencies, useMoneyIn } from '../lib/currency';
import { lineVat, taxFor, useTaxMode, useTaxRates, type LineTaxInfo } from '../lib/tax';
import type { Layby, TaxRate } from '@chimppos/core';
import { useToast } from '../ui/toast';

/** A cart parked on this computer (offline, or kept here): restored as it was. */
interface LocalCart {
  lines: Line[];
  customer: Customer | null;
  currency: string | null;
  rate: string | null;
}

interface Line {
  key: string;
  variantId: number;
  name: string;
  variantName: string;
  sku: string | null;
  unit: string;
  allowsDecimal: boolean;
  /** list price in the shop's own currency */
  basePrice: string;
  /** list and charged price in the sale's currency */
  listPrice: string;
  unitPrice: string;
  qty: string;
  discount: string;
  taxRateId?: number | null;
  /** set when resumed from a draft: the category the server applied */
  taxCode?: string | null;
}
interface Draft { id: number; version: number; number: number }

/** Line amount in whole cents, as the server works it out (0.75 kg × 1.10 = 0.83). */
const lineTotal = (l: Line) => cents(d(l.qty).times(d(l.unitPrice))).minus(cents(l.discount || 0));
function lineTax(rates: TaxRate[] | undefined, l: Line): LineTaxInfo | null {
  if (l.taxCode) {
    const r = (rates ?? []).find((x) => x.code === l.taxCode);
    if (r) return taxFor([r], r.id);
  }
  return taxFor(rates, l.taxRateId);
}
const validQty = (l: Line) => isDecimalString(l.qty, l.allowsDecimal ? 4 : 0) && d(l.qty).gt(0);
const validPrice = (l: Line) => isDecimalString(l.unitPrice, 4) && d(l.unitPrice).lte(d(l.listPrice));
const validDiscount = (l: Line) => !l.discount || (isDecimalString(l.discount, 2) && d(l.discount).lte(cents(d(l.qty).times(d(l.unitPrice)))));

export function PosPage() {
  const api = useApi();
  const { can, user } = useAuth();
  const taxMode = useTaxMode();
  const taxRates = useTaxRates(taxMode.vatRegistered);
  const toast = useToast();
  const qc = useQueryClient();
  const baseMoney = useMoney();
  const moneyIn = useMoneyIn();
  const cur = useCurrencies();
  // the sale's currency (null = the shop's own) and the rate it converts at
  const [currency, setCurrency] = useState<string | null>(null);
  const rate = cur.rateOf(currency);
  const saleCurrency = currency ?? cur.base;
  const money = (v: string | number | null | undefined) => moneyIn(v, saleCurrency);
  const units = useUnits();
  const locations = useLocations();
  const registers = useRegisters(can(P.cashView));
  const { registerId } = useTill();
  // Without a connection the till sells from this computer's copy of the products (see useOffline).
  const off = useOffline();
  const offline = off.capable && !off.online;
  const copy = off.engine.getCatalog();
  const copyRegister = registerId ? copy.registers[String(registerId)] : undefined;
  // Online, only the registers the server lists count (a person who works at some branches sees only
  // theirs); this computer's copy stands in when the list can't be fetched.
  const register = (registers.data ?? []).find((r) => r.id === registerId && r.is_active)
    ?? (!registers.data && copyRegister?.is_active ? { id: copyRegister.id, name: copyRegister.name, location_id: copyRegister.location_id } : null);
  const session = useOpenSession(offline ? undefined : register?.id);
  // remember whether the shift is open, so cash can still be taken offline
  useEffect(() => {
    if (register && !offline && !session.isPending && !session.isError) off.engine.noteShift(register.id, !!session.data, session.data?.id ?? null);
  }, [register?.id, offline, session.isPending, session.isError, session.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const shiftOpen = offline ? !!(register && off.shifts[register.id]) : !!session.data;

  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [paying, setPaying] = useState(false);
  const [picking, setPicking] = useState<'customer' | 'drafts' | 'cash' | null>(null);
  const [laybying, setLaybying] = useState(false);
  const [laybyDone, setLaybyDone] = useState<Layby | null>(null);
  const [done, setDone] = useState<{ sale: Sale; customerName: string | null } | null>(null);
  const [offlineDone, setOfflineDone] = useState<{ number: string; doc: ReceiptDoc; cash: boolean; change: string | null } | null>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const focusSearch = () => searchRef.current?.querySelector('input')?.focus();

  // The register's branch; else the default branch, or the first one this person works at.
  const listed = locations.data?.filter((l) => l.is_active);
  const copied = Object.values(copy.locations).filter((l) => l.is_active);
  const locationId = register?.location_id
    ?? (listed ? (listed.find((l) => l.is_default) ?? listed[0])?.id : (copied.find((l) => l.is_default) ?? copied[0])?.id);
  const allowsDecimal = useCallback(
    (unitId: number) => (units.data ? units.data.find((u) => u.id === unitId)?.allows_decimal ?? true : catalogAllowsDecimal(copy, unitId)),
    [units.data, copy],
  );

  const results = useQuery({
    queryKey: ['pos-products', search],
    enabled: !offline,
    queryFn: ({ signal }) => api.products.page({ search: search.trim() || undefined, pageSize: 40, signal }),
    staleTime: 30_000,
  });
  const tiles = useMemo(
    () => (offline
      ? browseCatalog(off.engine.products(), search, 40)
      : (results.data?.items ?? []).filter((p) => p.is_active).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ p, v })))),
    [results.data, offline, search, off.engine, off.catalogAt],
  );

  const add = useCallback((p: Product, v: Variant) => {
    setLines((ls) => {
      const price = convertPrice(v.selling_price, rate ?? '1');
      const i = ls.findIndex((l) => l.variantId === v.id && d(l.unitPrice).eq(d(price)) && !l.discount);
      if (i >= 0) {
        const copy = [...ls];
        copy[i] = { ...copy[i]!, qty: d(copy[i]!.qty).plus(1).toFixed() };
        return copy;
      }
      return [...ls, {
        key: uuid(), variantId: v.id, name: p.name, variantName: v.name, sku: v.sku, unit: v.unit_symbol || v.unit_code,
        allowsDecimal: allowsDecimal(v.unit_id), basePrice: d(v.selling_price).toFixed(), listPrice: price, unitPrice: price, qty: '1', discount: '', taxRateId: v.tax_rate_id ?? null,
      }];
    });
  }, [allowsDecimal, rate]);

  /** Re-prices every line from its own-currency price at `r` (price changes and discounts are cleared). */
  const reprice = useCallback((r: string) => {
    setLines((ls) => ls.map((l) => {
      const price = convertPrice(l.basePrice, r);
      return { ...l, listPrice: price, unitPrice: price, discount: '' };
    }));
  }, []);

  function switchCurrency(code: string | null) {
    const r = cur.rateOf(code);
    if (r === null) return;
    setCurrency(code === cur.base ? null : code);
    if (lines.length) {
      reprice(r);
      toast.success(code && code !== cur.base ? `Prices now in ${code} at ${rateText(cur.base, code, r)}` : `Prices back in ${cur.base}`);
    }
  }

  // A manager set a new rate while a sale in that currency is open: re-price the cart.
  const lastRate = useRef(rate);
  useEffect(() => {
    if (currency && rate && lastRate.current && rate !== lastRate.current && lines.length) {
      reprice(rate);
      toast.success(`The ${currency} rate changed to ${d(rate).toFixed()}: prices updated`);
    }
    if (currency && rate === null) {
      setCurrency(null);
      reprice('1');
      toast.error(`${currency} is no longer accepted: the sale is back in ${cur.base}`);
    }
    lastRate.current = rate;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate, currency]);

  // Offline, a sale in another currency uses the rate last seen online (the server accepts it at that
  // rate later); without a known rate the currency simply cannot be chosen.

  /** Enter in the search box: an exact barcode/SKU match (scanner) or a single result goes straight into the cart. */
  async function onSearchKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Enter') return;
    const term = (e.target as HTMLInputElement).value.trim();
    if (!term) return;
    e.preventDefault();
    const input = e.target as HTMLInputElement;
    if (offline) {
      const pick = findLocal(off.engine.products(), term);
      if (pick) {
        add(pick.p, pick.v);
        setSearch('');
        input.value = '';
        input.select();
      } else {
        setSearch(term);
        if (!browseCatalog(off.engine.products(), term, 1).length) toast.error(off.catalogAt ? `Nothing in this computer's copy matches “${term}”` : 'Offline, and this computer has no copy of the products yet.');
      }
      return;
    }
    try {
      const page = await api.products.page({ search: term, pageSize: 10 });
      const all = page.items.filter((p) => p.is_active).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ p, v })));
      const exact = all.filter(({ v }) => v.barcode === term || v.sku?.toLowerCase() === term.toLowerCase());
      const pick = exact.length === 1 ? exact[0] : all.length === 1 ? all[0] : null;
      if (pick) {
        add(pick.p, pick.v);
        setSearch('');
        (e.target as HTMLInputElement).value = '';
        (e.target as HTMLInputElement).select();
      } else {
        setSearch(term);
        if (!all.length) toast.error(`Nothing matches “${term}”`);
      }
    } catch (err) {
      if (err instanceof NetworkError && off.capable) {
        off.engine.markOffline(err.message);
        const pick = findLocal(off.engine.products(), term);
        if (pick) {
          add(pick.p, pick.v);
          setSearch('');
          input.value = '';
          return;
        }
      }
      toast.error(errorMessage(err));
    }
  }

  const update = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));

  const itemsValid = lines.length > 0 && lines.every((l) => validQty(l) && validPrice(l) && validDiscount(l));
  const vat = lines.reduce(
    (a, l) => {
      if (!(validQty(l) && validPrice(l) && validDiscount(l))) return a;
      const amount = lineTotal(l);
      const r = taxMode.vatRegistered ? lineVat(amount, lineTax(taxRates.data ?? (copy.taxRates.length ? copy.taxRates : undefined), l), taxMode.inclusive) : { tax: d(0), total: amount };
      return { net: a.net.plus(amount), tax: a.tax.plus(r.tax), total: a.total.plus(r.total) };
    },
    { net: d(0), tax: d(0), total: d(0) },
  );
  const total = vat.total;
  const items: SaleLineInput[] = lines.map((l) => ({
    variant_id: l.variantId, quantity: d(l.qty).toFixed(), unit_price: d(l.unitPrice).toFixed(),
    discount_amount: l.discount ? d(l.discount).toFixed() : null,
  }));

  function reset() {
    setLines([]);
    setCustomer(null);
    setDraft(null);
    setCurrency(null);
    setTimeout(focusSearch, 0);
  }

  /** Creates the draft sale, or brings an existing draft up to date with the cart. */
  async function saveDraft(): Promise<Draft> {
    if (!locationId) throw new Error('No stock location is set up.');
    // the rate the cart is priced at: the server refuses the sale if a new rate has been set since
    const body = { location_id: locationId, customer_id: customer?.id ?? null, currency_code: currency, exchange_rate: currency ? rate : null, items };
    const sale = draft ? await api.sales.update(draft.id, { ...body, expected_version: draft.version }) : await api.sales.create(body);
    const next = { id: sale.id, version: sale.version, number: sale.sale_number };
    setDraft(next);
    return next;
  }

  /**
   * Keeps the sale on this computer and sends it as soon as the server can be reached. `key` is the
   * payment dialog's checkout key: if an online attempt had in fact gone through, the server answers
   * with that sale instead of recording it twice.
   */
  async function saveOffline(payments: SalePaymentInput[], key: string) {
    if (!locationId) throw new Error('No stock location is known on this computer yet. Connect once so it can copy the shop’s details.');
    if (!user) throw new Error('Not signed in.');
    const number = await off.engine.nextNumber();
    const at = new Date().toISOString();
    const cash = payments.some((p) => p.payment_method === 'cash');
    const changes = payments.map((p) => (p.payment_method === 'cash' ? d(p.tendered_amount ?? p.amount).minus(d(p.amount)) : d(0)));
    const change = changes.reduce((a, c) => a.plus(c), d(0));
    await off.engine.record({
      client_op_id: key, op_type: 'sale.checkout', client_created_at: at,
      payload: {
        location_id: locationId, register_id: cash ? register?.id ?? null : null, customer_id: customer?.id ?? null,
        currency_code: currency, exchange_rate: currency ? rate : null,
        notes: `Sold offline: receipt ${number}`, items, payments,
      },
      user_id: user.user_id, user_name: user.name, local_number: number, total: total.toFixed(2), currency: saleCurrency,
      customer_name: customer?.name ?? null,
      draft_sale_id: draft?.id ?? null, status: 'pending', attempts: 0,
    });
    const doc = offlineReceipt({
      shop: { name: shop?.name ?? '', currency: saleCurrency, locale: shop?.locale?.replace('_', '-') }, number, at, cashier: user.name,
      customer: customer?.name ?? null, onAccount: total.minus(payments.reduce((a, p) => a.plus(d(p.amount)), d(0))).toFixed(2),
      lines: lines.map((l) => ({ name: `${l.name}${l.variantName && l.variantName !== 'Default' ? ` ${l.variantName}` : ''}`, quantity: d(l.qty).toFixed(), unitPrice: d(l.unitPrice).toFixed(), total: lineTotal(l).toFixed(2) })),
      total: total.toFixed(2), vat: taxMode.vatRegistered ? { inclusive: taxMode.inclusive, amount: vat.tax.toFixed(4) } : null,
      payments: payments.map((p, i) => ({ method: p.payment_method, amount: p.amount, tendered: p.tendered_amount ?? p.amount, change: changes[i]!.toFixed(2), reference: p.reference })),
    });
    setPaying(false);
    setOfflineDone({ number, doc, cash, change: change.gt(0) ? change.toFixed(2) : null });
    reset();
  }

  const park = useMutation({
    mutationFn: async (): Promise<string> => {
      if (offline) {
        if (draft) throw new Error('This sale is a draft on the server: park it again when the connection is back, or finish it now.');
        const n = lines.length;
        await off.engine.park({
          user_name: user?.name ?? '', total: total.toFixed(2), currency: saleCurrency,
          label: `${n} item${n === 1 ? '' : 's'}${customer ? ` · ${customer.name}` : ''}`,
          cart: { lines, customer, currency, rate } satisfies LocalCart,
        });
        return 'Sale parked on this computer';
      }
      const dr = await saveDraft();
      return `Sale parked as draft #${dr.number}`;
    },
    onSuccess: (msg) => { toast.success(msg); void qc.invalidateQueries({ queryKey: ['sales'] }); reset(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  /** Takes up a sale parked on this computer. A sale in another currency whose rate moved goes back to the shop's own. */
  function resumeLocal(p: ParkedCart) {
    const c = p.cart as LocalCart;
    const r = c.currency ? cur.rateOf(c.currency) : '1';
    const same = !c.currency || r === c.rate;
    setLines(same ? c.lines : c.lines.map((l) => ({ ...l, listPrice: l.basePrice, unitPrice: l.basePrice })));
    setCustomer(c.customer);
    setCurrency(same ? c.currency : null);
    lastRate.current = same ? r : '1';
    setDraft(null);
    setPicking(null);
    void off.engine.unpark(p.id);
    if (!same) toast.error(`The ${c.currency} rate has changed since this sale was parked: it is back in ${cur.base}`);
    setTimeout(focusSearch, 0);
  }

  const cancelDraft = useMutation({
    mutationFn: () => api.sales.cancel(draft!.id),
    onSuccess: () => { toast.success('Draft cancelled'); void qc.invalidateQueries({ queryKey: ['sales'] }); reset(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  async function resume(s: Sale, c: Customer | null) {
    const other = s.currency_code !== cur.base;
    const r = other ? cur.rateOf(s.currency_code) : '1';
    if (other && r === null) {
      toast.error(`This sale is in ${s.currency_code}, which has no rate now. Set the rate in Settings → Currencies first.`);
      return;
    }
    // A sale in another currency is re-priced at today's rate from each product's current price.
    const basePrices = new Map<number, string>();
    if (other) {
      for (const i of s.items) {
        try {
          const page = await api.products.page({ search: i.sku ?? i.product_name, pageSize: 20 });
          const v = page.items.flatMap((p) => p.variants).find((x) => x.id === i.variant_id);
          if (v) basePrices.set(i.variant_id, d(v.selling_price).toFixed());
        } catch { /* fall back below */ }
      }
    }
    setCurrency(other ? s.currency_code : null);
    lastRate.current = r;
    setLines(s.items.map((i) => {
      const base = basePrices.get(i.variant_id) ?? d(i.unit_price).div(d(s.exchange_rate ?? 1)).toDecimalPlaces(4).toFixed();
      const list = other ? convertPrice(base, r!) : d(i.unit_price).toFixed();
      return {
        key: uuid(), variantId: i.variant_id, name: i.product_name, variantName: i.variant_name, sku: i.sku, unit: i.unit_code,
        allowsDecimal: true, basePrice: other ? base : d(i.unit_price).toFixed(), listPrice: list, unitPrice: list,
        qty: d(i.quantity).toFixed(), discount: other || d(i.discount_amount).isZero() ? '' : d(i.discount_amount).toFixed(), taxCode: i.tax_code,
      };
    }));
    setCustomer(c);
    setDraft({ id: s.id, version: s.version, number: s.sale_number });
    setPicking(null);
    if (other && d(r!).toFixed() !== d(s.exchange_rate ?? 1).toFixed()) toast.success(`Re-priced at today's ${s.currency_code} rate (${d(r!).toFixed()})`);
  }

  // Opened from a quote ("Turn into a sale"): load that draft sale into the till.
  const routeState = useLocation().state as { resumeSaleId?: number } | null;
  const navigate = useNavigate();
  const resumeId = routeState?.resumeSaleId;
  useEffect(() => {
    if (!resumeId || offline) return;
    let live = true;
    void (async () => {
      try {
        const s = await api.sales.get(resumeId);
        const c = s.customer_id ? await findCustomer(api, s.customer_id) : null;
        if (live && s.status === 'draft') await resume(s, c);
      } catch (e) {
        if (live) toast.error(errorMessage(e));
      } finally {
        if (live) navigate('/pos', { replace: true, state: null });
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeId, offline]);

  // F2 focuses the search box, F9 opens payment: quick for keyboard and scanner users.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'F2') { e.preventDefault(); focusSearch(); }
      if (e.key === 'F9' && itemsValid && can(P.salesCheckout)) { e.preventDefault(); setPaying(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [itemsValid, can]);

  const canDiscount = can(P.salesDiscount);
  const shop = useShopBasics();

  return (
    <div className="pos-page">
      <div className="spread" style={{ marginBottom: 12 }}>
        <h1>Sell</h1>
        <div className="row wrap">
          {register ? (
            shiftOpen ? <Badge tone="success">{register.name}: open</Badge>
              : !offline && session.isPending ? <Spinner /> : <Badge tone="warn">{register.name}: closed</Badge>
          ) : <Badge tone="warn">No register chosen for this computer</Badge>}
          {can(P.cashView) && !offline && <Link to="/cash" className="btn small ghost">Cash registers</Link>}
          {offline && register && off.sessions[register.id] && can(P.cashMovement) && <Button small onClick={() => setPicking('cash')}>Cash in / out</Button>}
          <Button small onClick={() => setPicking('drafts')}>Parked sales{off.parked.length ? ` (${off.parked.length} here)` : ''}</Button>
        </div>
      </div>
      {offline && (
        <div style={{ marginBottom: 12 }} data-testid="pos-offline">
          <Alert tone="info">
            {off.catalogAt
              ? `Selling offline from this computer’s copy of the products and customers. Sales are saved here and sent when the connection is back.`
              : 'Offline, and this computer has no copy of the products yet: connect once so it can make one.'}
          </Alert>
        </div>
      )}
      {register && !offline && !session.isPending && !session.data && (
        <div style={{ marginBottom: 12 }}><Alert tone="info">{register.name} is closed. Card and mobile-money sales still work; to take cash, open the shift on the <Link to="/cash">Cash registers</Link> page.</Alert></div>
      )}
      {!register && can(P.cashView) && (
        <div style={{ marginBottom: 12 }}><Alert tone="info">To take cash, choose which register this computer is on the <Link to="/cash">Cash registers</Link> page.</Alert></div>
      )}
      <div className="pos">
        <div className="pos-left card">
          <div className="card-pad" style={{ paddingBottom: 8 }} ref={searchRef} onKeyDown={onSearchKey}>
            <SearchInput value={search} onChange={setSearch} label="Find or scan a product" placeholder="Search or scan a barcode (F2), Enter adds it" delay={250} />
          </div>
          <div className="pos-results card-pad" style={{ paddingTop: 4 }} aria-label="Products">
            {!offline && results.isError ? <ErrorBox message={errorMessage(results.error)} onRetry={() => results.refetch()} />
              : !offline && results.isPending ? <Spinner />
              : tiles.length === 0 ? <EmptyState title={offline && !off.catalogAt ? 'No copy of the products on this computer yet' : search ? 'No matching products' : 'No products yet'} />
              : tiles.map(({ p, v }) => (
                <button key={v.id} className="pos-tile" onClick={() => { add(p, v); focusSearch(); }} aria-label={`Add ${p.name} ${v.name}`}>
                  <strong>{p.name}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>{v.name}{v.sku ? ` · ${v.sku}` : ''}</span>
                  <span className="price">{money(convertPrice(v.selling_price, rate ?? '1'))}</span>
                </button>
              ))}
          </div>
        </div>

        <div className="pos-right card" aria-label="Current sale">
          {cur.sellable.length > 0 && (
            <div className="spread card-pad" style={{ borderBottom: '1px solid var(--border)', paddingTop: 8, paddingBottom: 8 }}>
              <div className="pay-methods" role="group" aria-label="Sale currency">
                {[cur.base, ...cur.sellable.map((c) => c.currency_code)].map((code) => (
                  <Button key={code} small aria-pressed={saleCurrency === code} onClick={() => switchCurrency(code)}>{code}</Button>
                ))}
              </div>
              {currency && rate && <span className="muted" style={{ fontSize: 12 }} data-testid="sale-rate">{rateText(cur.base, currency, rate)}</span>}
            </div>
          )}
          <div className="spread card-pad" style={{ borderBottom: '1px solid var(--border)' }}>
            <div>
              <div className="muted" style={{ fontSize: 12 }}>{draft ? `Draft #${draft.number}` : 'New sale'}</div>
              {customer ? <strong>{customer.name}</strong> : <span className="muted">Walk-in customer</span>}
            </div>
            <div className="row">
              {customer && <Button small variant="ghost" onClick={() => setCustomer(null)} aria-label="Remove customer">✕</Button>}
              {can(P.customersView) && <Button small onClick={() => setPicking('customer')}>{customer ? 'Change' : 'Customer'}</Button>}
            </div>
          </div>
          <div className="pos-cart">
            {lines.length === 0 ? <EmptyState title="The cart is empty">Click a product or scan a barcode.</EmptyState> : lines.map((l) => (
              <div className="cart-line" key={l.key} data-testid="cart-line">
                <div><strong>{l.name}</strong> <span className="muted">{l.variantName}</span></div>
                <strong className="right">{validQty(l) && validPrice(l) && validDiscount(l) ? money(lineTotal(l).toFixed()) : '—'}</strong>
                <div className="controls">
                  <Button small variant="ghost" aria-label={`One less ${l.name}`} onClick={() => (d(l.qty).lte(1) ? remove(l.key) : update(l.key, { qty: d(l.qty).minus(1).toFixed() }))}>−</Button>
                  <input className="input qty-input" aria-label={`Quantity of ${l.name}`} inputMode="decimal" value={l.qty} aria-invalid={!validQty(l)} onChange={(e) => update(l.key, { qty: e.target.value })} />
                  <Button small variant="ghost" aria-label={`One more ${l.name}`} onClick={() => update(l.key, { qty: d(l.qty).plus(1).toFixed() })}>+</Button>
                  <span className="muted">×</span>
                  {canDiscount ? (
                    <input className="input money-input" aria-label={`Price of ${l.name}`} inputMode="decimal" value={l.unitPrice} aria-invalid={!validPrice(l)} onChange={(e) => update(l.key, { unitPrice: e.target.value })} />
                  ) : <span>{money(l.unitPrice)}</span>}
                  {canDiscount && <input className="input money-input" aria-label={`Discount on ${l.name}`} placeholder="Discount" inputMode="decimal" value={l.discount} aria-invalid={!validDiscount(l)} onChange={(e) => update(l.key, { discount: e.target.value })} />}
                  <Button small variant="ghost" aria-label={`Remove ${l.name}`} onClick={() => remove(l.key)}>🗑</Button>
                </div>
                {!validQty(l) && <span className="muted" style={{ color: 'var(--danger)', gridColumn: '1 / -1', fontSize: 12 }}>{l.allowsDecimal ? 'Enter a quantity above zero.' : `Whole numbers only for this unit (${l.unit}).`}</span>}
                {!validPrice(l) && <span style={{ color: 'var(--danger)', gridColumn: '1 / -1', fontSize: 12 }}>Price cannot be above the list price of {money(l.listPrice)}.</span>}
                {!validDiscount(l) && <span style={{ color: 'var(--danger)', gridColumn: '1 / -1', fontSize: 12 }}>Enter the discount in dollars and cents (e.g. 0.50), no more than the line value.</span>}
              </div>
            ))}
          </div>
          <div className="pos-foot">
            {taxMode.vatRegistered && vat.tax.gt(0) && (
              <div className="spread muted" data-testid="cart-vat">
                <span>{taxMode.inclusive ? 'Includes VAT' : `Subtotal ${money(vat.net.toFixed())} + VAT`}</span>
                <span>{money(vat.tax.toDecimalPlaces(2).toFixed())}</span>
              </div>
            )}
            <div className="spread"><span className="muted">{lines.length} line{lines.length === 1 ? '' : 's'}</span><span style={{ fontSize: 24, fontWeight: 700 }} data-testid="cart-total">{money(total.toFixed())}</span></div>
            <Button variant="primary" className="charge" disabled={!itemsValid || !can(P.salesCheckout)} onClick={() => setPaying(true)}>Charge {money(total.toFixed())} (F9)</Button>
            <div className="row">
              {!offline && can(P.salesCreate) && saleCurrency === cur.base && (
                <Button className="grow" disabled={!itemsValid} onClick={() => setLaybying(true)}>Lay-by</Button>
              )}
              <Button className="grow" disabled={!itemsValid || park.isPending} loading={park.isPending} onClick={() => park.mutate()}>Park sale</Button>
              {draft && can(P.salesCancel) && !offline ? (
                <Button className="grow" variant="ghost" loading={cancelDraft.isPending} onClick={() => cancelDraft.mutate()}>Cancel draft</Button>
              ) : <Button className="grow" variant="ghost" disabled={!lines.length && !customer} onClick={reset}>Clear</Button>}
            </div>
          </div>
        </div>
      </div>

      {paying && (
        <PaymentDialog total={total.toFixed()} currency={saleCurrency} baseCurrency={cur.base} customer={customer} registerId={shiftOpen ? register?.id ?? null : null}
          offline={offline} canSaveOffline={off.capable && !!off.catalogAt} saveOffline={saveOffline}
          onRateChanged={() => void qc.invalidateQueries({ queryKey: ['currencies'] })}
          registerName={register?.name ?? null}
          onClose={() => setPaying(false)}
          prepare={saveDraft}
          onPaid={(sale) => {
            setPaying(false);
            setDone({ sale, customerName: customer?.name ?? null });
            for (const k of ['sales', 'stock', 'movements', 'dashboard', 'sales-trend', 'pos-products', 'session-summary', 'customer-account', 'report', 'party-account', 'party-outstanding', 'party-statement']) void qc.invalidateQueries({ queryKey: [k] });
            reset();
          }} />
      )}
      {laybying && picking !== 'customer' && (
        <NewLaybyDialog customer={customer} locationId={locationId ?? null} registerId={shiftOpen ? register?.id ?? null : null} registerName={register?.name ?? null}
          total={total.toFixed()} onPickCustomer={() => setPicking('customer')} onClose={() => setLaybying(false)}
          lines={lines.map((l) => ({ variant_id: l.variantId, quantity: d(l.qty).toFixed(), unit_price: d(l.unitPrice).toFixed(), discount_amount: l.discount ? d(l.discount).toFixed() : null }))}
          onCreated={(lb) => {
            setLaybying(false);
            setLaybyDone(lb);
            if (draft) void api.sales.cancel(draft.id).catch(() => undefined);
            for (const k of ['laybys', 'layby-totals', 'stock', 'movements', 'pos-products', 'session-summary', 'report', 'sales']) void qc.invalidateQueries({ queryKey: [k] });
            reset();
          }} />
      )}
      {laybyDone && <SlipDialog layby={laybyDone} payment={laybyDone.payments[0] ?? null} cashier={user?.name ?? null} onClose={() => { setLaybyDone(null); setTimeout(focusSearch, 0); }} />}
      {picking === 'customer' && <CustomerPicker onClose={() => setPicking(null)} onPick={(c) => { setCustomer(c); setPicking(null); }} />}
      {picking === 'drafts' && <DraftsDialog onClose={() => setPicking(null)} onResume={resume} offline={offline} local={off.parked} onResumeLocal={resumeLocal} onDropLocal={(id) => void off.engine.unpark(id)} />}
      {picking === 'cash' && register && off.sessions[register.id] && <OfflineCashDialog sessionId={off.sessions[register.id]!} registerName={register.name} onClose={() => setPicking(null)} />}
      {done && <DoneDialog sale={done.sale} customerName={done.customerName} onClose={() => setDone(null)} />}
      {offlineDone && <OfflineDoneDialog {...offlineDone} onClose={() => { setOfflineDone(null); setTimeout(focusSearch, 0); }} />}
    </div>
  );
}

export function DoneDialog({ sale, customerName, onClose }: { sale: Sale; customerName: string | null; onClose: () => void }) {
  const moneyIn = useMoneyIn();
  const money = (v: string) => moneyIn(v, sale.currency_code);
  const shop = useShopBasics();
  const fiscal = useSaleInvoice(sale.id);
  const toast = useToast();
  const receiptShop = { name: shop?.name ?? '', currency: shop?.default_currency ?? 'USD', locale: shop?.locale?.replace('_', '-') };
  const change = sale.payments.reduce((a, p) => a.plus(d(p.change_given)), d(0));
  const tookCash = sale.payments.some((p) => p.payment_method === 'cash');
  const print = (drawer: boolean) => printReceipt({ sale, shop: receiptShop, customerName, fiscal: fiscal.invoice }, { drawer }).catch((e) => toast.error(errorMessage(e)));
  // With a receipt printer set up: print by itself and open the drawer for cash, once the fiscal invoice is known.
  const handled = useRef(false);
  useEffect(() => {
    if (fiscal.isLoading || handled.current) return;
    handled.current = true;
    const printer = loadPrinter();
    if (!targetOf(printer)) return;
    if (printer.autoPrint) void print(tookCash);
    else if (tookCash && printer.openDrawer) openCashDrawer().catch((e) => toast.error(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiscal.isLoading]);
  return (
    <Modal title={`Sale #${sale.sale_number} complete`} onClose={onClose}
      footer={<><Button disabled={fiscal.isLoading} onClick={() => void print(false)}>Print receipt</Button><InvoiceButton sale={sale} /><Button variant="primary" onClick={onClose}>New sale</Button></>}>
      <div className="stack">
        {change.gt(0) && (
          <div className="center" style={{ textAlign: 'center' }}>
            <div className="muted">Change due</div>
            <div className="change-due" data-testid="change-due">{money(change.toFixed())}</div>
          </div>
        )}
        {fiscal.invoice?.status === 'pending' && fiscal.invoice.error_message && <Alert tone="info">The receipt is signed but not yet accepted by the fiscal server ({fiscal.invoice.error_message}). It will be sent again automatically.</Alert>}
        {fiscal.isLoading ? <Spinner /> : <Receipt sale={sale} shop={receiptShop} customerName={customerName} fiscal={fiscal.invoice} />}
      </div>
    </Modal>
  );
}

/** A sale kept on this computer: its own receipt (marked as recorded offline), printed like any other. */
function OfflineDoneDialog({ number, doc, cash, change, onClose }: { number: string; doc: ReceiptDoc; cash: boolean; change: string | null; onClose: () => void }) {
  const money = useMoney();
  const toast = useToast();
  const print = (drawer: boolean) => printDocument(doc, { drawer }).catch((e) => toast.error(errorMessage(e)));
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const printer = loadPrinter();
    if (!targetOf(printer)) return;
    if (printer.autoPrint) void print(cash);
    else if (cash && printer.openDrawer) openCashDrawer().catch((e) => toast.error(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Modal title={`Sale ${number} saved on this computer`} onClose={onClose}
      footer={<><Button onClick={() => void print(false)}>Print receipt</Button><Button variant="primary" onClick={onClose}>New sale</Button></>}>
      <div className="stack">
        {change && (
          <div className="center" style={{ textAlign: 'center' }}>
            <div className="muted">Change due</div>
            <div className="change-due" data-testid="change-due">{money(change)}</div>
          </div>
        )}
        <Alert tone="info">Recorded offline. It is sent to the server, and gets its sale number and any fiscal tax invoice, when the connection is back.</Alert>
        <ReceiptView doc={doc} />
      </div>
    </Modal>
  );
}

/* --------------------------------------------------------------------- payment */

interface PayLine { key: string; method: PaymentMethod; amount: string; tendered: string; reference: string }
const METHODS: PaymentMethod[] = ['cash', 'card', 'mobile_money', 'other'];

function PaymentDialog({ total, currency, baseCurrency, customer, registerId, registerName, prepare, onPaid, onClose, onRateChanged, offline, canSaveOffline, saveOffline }: {
  total: string; currency: string; baseCurrency: string; customer: Customer | null; registerId: number | null; registerName: string | null;
  prepare: () => Promise<Draft>; onPaid: (s: Sale) => void; onClose: () => void; onRateChanged: () => void;
  /** no connection: the sale is kept on this computer */
  offline: boolean;
  /** a sale whose connection drops while paying can be kept on this computer instead */
  canSaveOffline: boolean;
  saveOffline: (payments: SalePaymentInput[], key: string) => Promise<void>;
}) {
  const api = useApi();
  const { can } = useAuth();
  const moneyIn = useMoneyIn();
  const money = (v: string | number | null | undefined) => moneyIn(v, currency);
  const inOther = currency !== baseCurrency;
  const [pays, setPays] = useState<PayLine[]>([{ key: uuid(), method: registerId ? 'cash' : 'card', amount: total, tendered: '', reference: '' }]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key] = useState(uuid); // one checkout key per dialog: retries after a lost response cannot charge twice
  const [lost, setLost] = useState(false);
  // the total moves if the exchange rate changes while paying: keep a single payment in step with it
  const lastTotal = useRef(total);
  useEffect(() => {
    if (lastTotal.current !== total) {
      setPays((ps) => (ps.length === 1 && ps[0]!.amount === lastTotal.current ? [{ ...ps[0]!, amount: total }] : ps));
      lastTotal.current = total;
    }
  }, [total]);

  const paid = pays.reduce((a, p) => a.plus(isDecimalString(p.amount) ? d(p.amount) : 0), d(0));
  const remaining = d(total).minus(paid);
  // customer accounts are kept in the shop's own currency
  const canCredit = !!customer && customer.credit_enabled && can(P.customersCredit) && !inOther;
  const change = pays.reduce((a, p) => (p.method === 'cash' && isDecimalString(p.tendered) && d(p.tendered).gt(d(p.amount || 0)) ? a.plus(d(p.tendered).minus(d(p.amount || 0))) : a), d(0));
  const set = (k: string, patch: Partial<PayLine>) => setPays((ps) => ps.map((p) => (p.key === k ? { ...p, ...patch } : p)));

  function validate(): string | null {
    if (offline && !canSaveOffline) return 'Offline, and this computer has no copy of the products yet. Connect once so it can make one.';
    for (const p of pays) {
      if (!isDecimalString(p.amount, 4) || d(p.amount).lte(0)) return 'Every payment needs an amount above zero.';
      if (p.method === 'cash' && p.tendered && (!isDecimalString(p.tendered, 4) || d(p.tendered).lt(d(p.amount)))) return 'Cash given must be at least the cash amount.';
      if (p.method === 'cash' && !registerId) return registerName ? `${registerName} is closed: open the shift before taking cash.` : 'Choose and open a cash register on this computer before taking cash.';
    }
    if (remaining.isNegative()) return `The payments add up to more than the total. Reduce them by ${money(remaining.abs().toFixed())}.`;
    if (remaining.gt(0) && !canCredit) {
      if (!customer) return `${money(remaining.toFixed())} is still unpaid. Walk-in sales must be paid in full.`;
      if (!customer.credit_enabled) return `${customer.name} does not have an account with credit. Take the remaining ${money(remaining.toFixed())}.`;
      if (inOther) return `Sales on account are in ${baseCurrency} only. Take the remaining ${money(remaining.toFixed())}, or sell in ${baseCurrency}.`;
      return 'You do not have permission to sell on account.';
    }
    return null;
  }

  async function confirm() {
    setError(null);
    const v = validate();
    if (v) return setError(v);
    setBusy(true);
    try {
      if (offline) {
        await saveOffline(payments(), key);
        return;
      }
      const draft = await prepare();
      const out = await api.sales.checkout(draft.id, {
        // The register goes with cash only: the server refuses one on a card-only sale.
        expected_version: draft.version, idempotency_key: key, register_id: pays.some((p) => p.method === 'cash') ? registerId : null,
        payments: payments(),
      });
      onPaid(out);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EXCHANGE_RATE_CHANGED') onRateChanged();
      if (e instanceof NetworkError && canSaveOffline) setLost(true);
      setError(checkoutMessage(e, money));
    } finally {
      setBusy(false);
    }
  }

  function payments(): SalePaymentInput[] {
    return pays.map((p) => ({
      payment_method: p.method, amount: d(p.amount).toFixed(),
      tendered_amount: p.method === 'cash' && p.tendered ? d(p.tendered).toFixed() : d(p.amount).toFixed(),
      reference: p.reference.trim() || null,
    }));
  }

  /** The connection dropped while paying: keep the sale here, under the same checkout key. */
  async function keepHere() {
    setError(null);
    const v = remaining.gt(0) && !canCredit ? `${money(remaining.toFixed())} is still unpaid. Walk-in sales must be paid in full.` : null;
    if (v) return setError(v);
    setBusy(true);
    try {
      await saveOffline(payments(), key);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Take payment: ${money(total)}`} onClose={busy ? () => undefined : onClose} wide
      footer={<><Button onClick={onClose} disabled={busy}>Back</Button>
        {lost && !offline && <Button disabled={busy} onClick={() => void keepHere()}>Save on this computer instead</Button>}
        <Button variant="primary" loading={busy} onClick={() => void confirm()}>{offline ? 'Complete sale offline' : 'Complete sale'}</Button></>}>
      <div className="stack" aria-label="Payment">
        {offline && <Alert tone="info">Offline: the sale is saved on this computer and sent when the connection is back.{remaining.gt(0) && canCredit ? ` ${customer!.name}’s credit limit is checked then: if it is over the limit, the sale waits in Sync issues for a manager.` : ''}</Alert>}
        {error && <Alert>{error}</Alert>}
        {pays.map((p, i) => (
          <div key={p.key} className="card card-pad stack" style={{ boxShadow: 'none' }}>
            <div className="spread"><strong>Payment {pays.length > 1 ? i + 1 : ''}</strong>{pays.length > 1 && <Button small variant="ghost" onClick={() => setPays((ps) => ps.filter((x) => x.key !== p.key))}>Remove</Button>}</div>
            <div className="pay-methods" role="group" aria-label="Payment method">
              {METHODS.map((m) => <Button key={m} aria-pressed={p.method === m} onClick={() => set(p.key, { method: m })}>{payLabel(m)}</Button>)}
            </div>
            <div className="form-grid">
              <div className="field"><label htmlFor={`amt-${p.key}`}>Amount</label><input id={`amt-${p.key}`} className="input" inputMode="decimal" value={p.amount} onChange={(e) => set(p.key, { amount: e.target.value })} /></div>
              {p.method === 'cash' ? (
                <div className="field"><label htmlFor={`ten-${p.key}`}>Cash given</label><input id={`ten-${p.key}`} className="input" inputMode="decimal" placeholder={p.amount} value={p.tendered} onChange={(e) => set(p.key, { tendered: e.target.value })} autoFocus={i === 0} /></div>
              ) : (
                <div className="field"><label htmlFor={`ref-${p.key}`}>Reference</label><input id={`ref-${p.key}`} className="input" placeholder="Approval / transaction code" value={p.reference} onChange={(e) => set(p.key, { reference: e.target.value })} /></div>
              )}
            </div>
          </div>
        ))}
        <div className="spread">
          <Button small onClick={() => setPays((ps) => [...ps, { key: uuid(), method: 'card', amount: remaining.gt(0) ? remaining.toFixed() : '', tendered: '', reference: '' }])}>Split payment</Button>
          <div className="totals" style={{ minWidth: 260 }}>
            <span>Total</span><span className="right">{money(total)}</span>
            <span>Paid</span><span className="right">{money(paid.toFixed())}</span>
            {remaining.gt(0) && <><span>{canCredit ? 'To customer account' : 'Still to pay'}</span><span className="right" style={{ color: canCredit ? 'var(--warn)' : 'var(--danger)' }}>{money(remaining.toFixed())}</span></>}
            {change.gt(0) && <><span className="grand">Change</span><span className="grand right" style={{ color: 'var(--success)' }}>{money(change.toFixed())}</span></>}
          </div>
        </div>
        {canCredit && <div className="muted">Anything not paid now goes on {customer!.name}’s account (limit {money(customer!.credit_limit)}).</div>}
      </div>
    </Modal>
  );
}

function checkoutMessage(e: unknown, money: (v: string) => string): string {
  if (e instanceof NetworkError) return 'The connection dropped. Press “Complete sale” again: it is safe, the sale cannot be charged twice.';
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'INVALID_PAYMENT': return 'The payments do not match the total, or the customer’s credit limit would be exceeded.';
      case 'INVALID_PRICE': return 'A price is higher than the product’s list price.';
      case 'DECIMAL_QUANTITY_NOT_ALLOWED': return 'One of the products is sold in whole units only.';
      case 'VERSION_CONFLICT': return 'This sale was changed somewhere else. Close this window and try again.';
      case 'EXCHANGE_RATE_CHANGED': return 'The exchange rate has just changed. The cart has been re-priced: check the total and take payment again.';
      case 'CREDIT_CURRENCY': return 'Sales on account are only in the shop’s own currency.';
      default: return errorMessage(e);
    }
  }
  void money;
  return errorMessage(e);
}

/* ------------------------------------------------------------------- pickers */

export function CustomerPicker({ onPick, onClose }: { onPick: (c: Customer) => void; onClose: () => void }) {
  const api = useApi();
  const money = useMoney();
  const { user, can } = useAuth();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const off = useOffline();
  const offline = off.capable && !off.online;
  // offline: new customers need the connection; the list comes from this computer's copy
  const mayAdd = canAddCustomerAtTill(user, can) && !offline;
  const q = useQuery({ queryKey: ['customers', { search, page: 0, size: 20, active: true }], enabled: !offline, queryFn: ({ signal }) => api.customers.page({ search: search || undefined, active: true, pageSize: 20, signal }) });
  const localRows = useMemo(() => (offline ? searchCustomers(off.engine.getCatalog(), search) : []), [offline, search, off.catalogAt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (adding) return <NewCustomerDialog name={search} onAdded={onPick} onBack={() => setAdding(false)} />;
  return (
    <Modal title="Choose customer" onClose={onClose}>
      <div className="stack">
        <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
          <div style={{ flex: 1 }}><SearchInput value={search} onChange={setSearch} label="Find a customer" placeholder="Name, phone or email" /></div>
          {mayAdd && <Button onClick={() => setAdding(true)}>New customer</Button>}
        </div>
        {offline && <div className="muted" style={{ fontSize: 13 }}>Offline: from this computer’s copy of the customer list. New customers need the connection.</div>}
        {!offline && q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <DataTable caption="Customers" loading={!offline && q.isPending} rows={offline ? localRows : q.data?.items} rowKey={(c) => c.id} onRowClick={onPick}
            empty={<EmptyState title="No customers found">{offline ? 'Customers added since this computer was last online are not in its copy.' : mayAdd ? 'Use “New customer” to add them.' : 'Ask a manager to add the customer.'}</EmptyState>}
            columns={[
              { key: 'n', header: 'Name', render: (c) => <strong>{c.name}</strong> },
              { key: 'p', header: 'Phone', render: (c) => c.phone ?? '' },
              { key: 'c', header: 'Account', render: (c) => (c.credit_enabled ? <Badge tone="info">Credit up to {money(c.credit_limit)}</Badge> : <span className="muted">Cash only</span>) },
            ]} />
        )}
      </div>
    </Modal>
  );
}

/** Add a customer from the till: their name goes on the receipt; a tax number for VAT-registered buyers. */
function NewCustomerDialog({ name, onAdded, onBack }: { name: string; onAdded: (c: Customer) => void; onBack: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: /\d/.test(name) ? '' : name, phone: /\d/.test(name) ? name : '', tin: '' });
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => addCustomerAtTill(api, can, { name: f.name, phone: f.phone, tax_number: f.tin }),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: ['customers'] }); onAdded(c); },
    onError: (e) => setError(errorMessage(e)),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (f.name.trim().length < 2) return setError('Enter the customer’s name.');
    if (f.tin.trim() && !/^\d{10}$/.test(f.tin.trim())) return setError('A TIN has 10 digits.');
    add.mutate();
  }
  return (
    <Modal title="New customer" onClose={onBack}
      footer={<><Button onClick={onBack}>Back</Button><Button variant="primary" type="submit" form="new-customer" loading={add.isPending}>Add and choose</Button></>}>
      <form id="new-customer" noValidate onSubmit={submit} className="stack" aria-label="New customer">
        {error && <Alert>{error}</Alert>}
        <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        <TextField label="Phone" value={f.phone} inputMode="tel" onChange={(e) => setF({ ...f, phone: e.target.value })} hint="Optional" />
        <TextField label="TIN" value={f.tin} inputMode="numeric" className="mono" onChange={(e) => setF({ ...f, tin: e.target.value })} hint="Only for a VAT-registered business: it goes on their fiscal tax invoice so they can claim the VAT." />
      </form>
    </Modal>
  );
}

function DraftsDialog({ onResume, onClose, offline, local, onResumeLocal, onDropLocal }: {
  onResume: (s: Sale, c: Customer | null) => void; onClose: () => void;
  offline: boolean; local: ParkedCart[]; onResumeLocal: (p: ParkedCart) => void; onDropLocal: (id: string) => void;
}) {
  const api = useApi();
  const money = useMoney();
  const moneyIn = useMoneyIn();
  const toast = useToast();
  const q = useQuery({ queryKey: ['sales', { status: 'draft' }], enabled: !offline, queryFn: () => api.sales.page({ status: 'draft', pageSize: 50 }) });
  async function open(s: Sale) {
    let c: Customer | null = null;
    if (s.customer_id) {
      try {
        c = await findCustomer(api, s.customer_id);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    }
    onResume(s, c);
  }
  return (
    <Modal title="Parked sales" onClose={onClose} wide>
      <div className="stack">
        {local.length > 0 && (
          <DataTable caption="Parked on this computer" rows={local} rowKey={(p) => p.id} onRowClick={onResumeLocal}
            columns={[
              { key: 'w', header: 'On this computer', render: (p) => <strong>{p.label}</strong> },
              { key: 't', header: 'Parked', render: (p) => `${fmtDateTime(p.at)}${p.user_name ? ` · ${p.user_name}` : ''}` },
              { key: 'a', header: 'Total', align: 'right', render: (p) => moneyIn(p.total, p.currency) },
              { key: 'x', header: '', render: (p) => <Button small variant="ghost" aria-label={`Throw away ${p.label}`} onClick={(e) => { e.stopPropagation(); onDropLocal(p.id); }}>✕</Button> },
            ]} />
        )}
        {offline ? (
          local.length === 0 && <EmptyState title="Nothing parked on this computer">Sales parked on the server show here when the connection is back.</EmptyState>
        ) : q.isError ? <ErrorBox message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
          <DataTable caption="Parked sales" loading={q.isPending} rows={q.data?.items} rowKey={(s) => s.id} onRowClick={(s) => void open(s)}
            empty={<EmptyState title={local.length ? 'No sales parked on the server' : 'No parked sales'} />}
            columns={[
              { key: 'n', header: 'Draft', render: (s) => `#${s.sale_number}` },
              { key: 't', header: 'Started', render: (s) => fmtDateTime(s.created_at) },
              { key: 'i', header: 'Items', render: (s) => s.items.map((i) => `${formatQty(i.quantity)} × ${i.product_name}`).join(', ') },
              { key: 'a', header: 'Total', align: 'right', render: (s) => money(s.total_amount) },
            ]} />
        )}
      </div>
    </Modal>
  );
}

/** Cash in or out of the till while offline: kept on this computer and sent with the rest. */
function OfflineCashDialog({ sessionId, registerName, onClose }: { sessionId: number; registerName: string; onClose: () => void }) {
  const off = useOffline();
  const { user } = useAuth();
  const toast = useToast();
  const cur = useCurrencies();
  const [type, setType] = useState<'cash_in' | 'cash_out'>('cash_in');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setError(null);
    if (!isDecimalString(amount.trim(), 2) || d(amount.trim()).lte(0)) return setError('Enter an amount above zero.');
    if (!notes.trim()) return setError('Say what it is for.');
    if (!user) return setError('Not signed in.');
    setBusy(true);
    try {
      await off.engine.record({
        client_op_id: newKey(), op_type: 'cash.movement', client_created_at: new Date().toISOString(),
        payload: { session_id: sessionId, movement_type: type, amount: d(amount.trim()).toFixed(2), currency_code: null, reference: null, notes: notes.trim() },
        user_id: user.user_id, user_name: user.name, local_number: type === 'cash_in' ? 'Cash in' : 'Cash out', total: d(amount.trim()).toFixed(2), currency: cur.base,
        status: 'pending', attempts: 0,
      });
      toast.success(`${type === 'cash_in' ? 'Cash in' : 'Cash out'} saved on this computer: it is sent when the connection is back`);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={`Cash in / out: ${registerName}`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>Save offline</Button></>}>
      <div className="stack" aria-label="Cash in or out">
        {error && <Alert>{error}</Alert>}
        <div className="row" role="group" aria-label="Cash in or out" style={{ gap: 8 }}>
          <Button aria-pressed={type === 'cash_in'} onClick={() => setType('cash_in')}>Cash in</Button>
          <Button aria-pressed={type === 'cash_out'} onClick={() => setType('cash_out')}>Cash out</Button>
        </div>
        <TextField label={`Amount (${cur.base})`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <TextField label="What for" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={type === 'cash_in' ? 'e.g. more change from the safe' : 'e.g. banked at lunchtime'} />
        <Alert tone="info">Offline: this is saved on this computer and added to the shift when the connection is back. For small purchases from the drawer, use Expenses.</Alert>
      </div>
    </Modal>
  );
}
