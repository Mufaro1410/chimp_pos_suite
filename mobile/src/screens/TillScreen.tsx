/**
 * The phone till: find or scan products, adjust quantities, choose the currency, take payment.
 * Pricing, VAT and rounding follow the server exactly (see lib/cart.ts); the server has the final word.
 */
import { P, browseCatalog as browseLocal, convertPrice, findLocal, searchCatalog as searchLocal, d, errorMessage, formatDateTime, offlineReceipt, rateText, type Customer, type ReceiptDoc, type Sale, type SalePaymentInput } from '@chimppos/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Scanner, type ScanFeedback } from '../components/Scanner';
import { CART_PANEL, WIDE_TILL, addLine, changed, edit, gridColumns, lineTotal, linesFromSale, remove, reprice, saleItems, sellable, setQty, step, totals, validLine, validQty, type Line, type Pick } from '../lib/cart';
import { checkoutMessage } from '../lib/pay';
import { findByCode, pickName, type Lookup } from '../lib/lookup';
import { useTill, useUnits } from '../lib/till';
import { useApi, useAuth, useCurrencies, useMoneyIn, useOffline, useShop, useTaxSetup } from '../session';
import { Banner, Button, C, Header, s } from '../ui';
import { CustomerPicker } from './CustomerPicker';
import { ShiftScreen } from './ShiftScreen';
import { DoneView } from './DoneView';
import { LineEditor } from './LineEditor';
import { ParkedSales } from './ParkedSales';
import { OfflineDoneView } from './OfflineDoneView';
import { PayView } from './PayView';

interface Draft { id: number; version: number }

/** Everything the till refreshes after a sale, so other screens show it straight away. */
export const AFTER_SALE = ['sales', 'stock', 'movements', 'dashboard', 'sales-trend', 'till-products', 'session-summary', 'report', 'alerts'];

export function TillScreen({ onSettings, tabs, active = true }: { onSettings: () => void; tabs?: ReactNode; active?: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const { can } = useAuth();
  const shop = useShop();
  const tax = useTaxSetup();
  const moneyIn = useMoneyIn();
  const cur = useCurrencies();
  const till = useTill({ watchShift: active });
  const allowsDecimal = useUnits();
  const off = useOffline();
  const { user } = useAuth();
  const offline = !off.online;

  const [currency, setCurrency] = useState<string | null>(null);
  const rate = cur.rateOf(currency);
  const saleCurrency = currency ?? cur.base;
  const money = (v: string | number | null | undefined) => moneyIn(v, saleCurrency);

  const [lines, setLines] = useState<Line[]>([]);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [view, setView] = useState<'cart' | 'scan' | 'pay' | 'customer' | 'parked' | 'line' | 'shift'>('cart');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [done, setDone] = useState<Sale | null>(null);
  const [doneCustomer, setDoneCustomer] = useState<string | null>(null);
  const [parking, setParking] = useState(false);
  const [offlineDone, setOfflineDone] = useState<{ number: string; change: string | null; doc: ReceiptDoc; cash: boolean } | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'danger' | 'success'; text: string } | null>(null);

  // search as you type, a moment after typing stops
  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  // a phone turned sideways or a tablet: products as tiles beside the cart, filtered by the search box
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_TILL;
  const columns = gridColumns(width);
  const results = useQuery({
    queryKey: wide ? ['till-grid', term] : ['till-products', term],
    enabled: (wide || term.length > 0) && !offline,
    queryFn: ({ signal }) => api.products.page({ search: term || undefined, pageSize: wide ? 60 : 30, signal }),
    staleTime: 30_000,
  });
  // offline: search the copy kept on the phone
  const localPicks = useMemo(
    () => (!offline ? [] : wide ? browseLocal(off.engine.products(), term) : term ? searchLocal(off.engine.products(), term) : []),
    [offline, wide, term, off.engine, off.catalogAt],
  );
  const picks = offline ? localPicks : sellable(results.data?.items ?? []);

  const t = totals(lines, tax);

  const add = useCallback((pick: Pick) => {
    setLines((ls) => addLine(ls, pick, rate ?? '1', allowsDecimal(pick.v.unit_id)));
  }, [rate, allowsDecimal]);

  /** A scanned or typed code: look it up and add the one product it names. */
  async function addCode(code: string): Promise<ScanFeedback> {
    let found: Lookup = offline ? { ok: false, message: '', network: true } : await findByCode(api, code);
    if (!found.ok && found.network) {
      off.engine.markOffline();
      const local = findLocal(off.engine.products(), code);
      found = local ? { ok: true, pick: local } : { ok: false, message: off.catalogAt ? `No product has the code “${code}” in the copy on this phone.` : 'Offline, and this phone has no copy of the products yet.' };
    }
    if (!found.ok) return found;
    const pick = found.pick;
    const next = addLine(linesRef.current, pick, rate ?? '1', allowsDecimal(pick.v.unit_id));
    setLines(next);
    linesRef.current = next;
    const sum = totals(next, tax);
    return { ok: true, message: `Added ${pickName(pick)}. ${sum.count} item${sum.count === 1 ? '' : 's'}, ${money(sum.total.toFixed())}` };
  }

  async function onSubmitSearch() {
    const code = search.trim();
    if (!code) return;
    const f = await addCode(code);
    if (f.ok) {
      setSearch('');
      setTerm('');
      setNotice(null);
    } else if (!picks.length) setNotice({ tone: 'danger', text: f.message });
  }

  function switchCurrency(code: string) {
    const r = cur.rateOf(code);
    if (r === null) return;
    setCurrency(code === cur.base ? null : code);
    setLines((ls) => reprice(ls, r));
  }

  // No connection: offline sales are in the shop's own currency (the server takes no rates offline).
  useEffect(() => {
    if (offline && currency) {
      setCurrency(null);
      setLines((ls) => reprice(ls, '1'));
      setNotice({ tone: 'info', text: `Offline: sales are in ${cur.base} until the connection is back.` });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offline]);

  // A manager set a new rate (or stopped accepting the currency) while this sale is open: re-price.
  const lastRate = useRef(rate);
  useEffect(() => {
    if (currency && rate && lastRate.current && rate !== lastRate.current && linesRef.current.length) {
      setLines((ls) => reprice(ls, rate));
      setNotice({ tone: 'info', text: `The ${currency} rate changed to ${d(rate).toFixed()}: prices updated.` });
    }
    if (currency && rate === null && !cur.isPending) {
      setCurrency(null);
      setLines((ls) => reprice(ls, '1'));
      setNotice({ tone: 'danger', text: `${currency} is no longer accepted: the sale is back in ${cur.base}.` });
    }
    lastRate.current = rate;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate, currency]);

  /** Creates the sale on the server, or brings it up to date with the cart. */
  async function saveDraft(): Promise<Draft> {
    if (!till.locationId) throw new Error('No stock location is set up for this shop.');
    const body = { location_id: till.locationId, customer_id: customer?.id ?? null, currency_code: currency, exchange_rate: currency ? rate : null, items: saleItems(lines) };
    const sale = draft ? await api.sales.update(draft.id, { ...body, expected_version: draft.version }) : await api.sales.create(body);
    const next = { id: sale.id, version: sale.version };
    setDraft(next);
    return next;
  }

  /** Keeps a paid sale on the phone; it is sent when the server can be reached. */
  async function saveOffline(pay: SalePaymentInput, key: string, draftId: number | null) {
    if (!till.locationId || !user) return;
    const number = await off.engine.nextNumber();
    const at = new Date().toISOString();
    const cash = pay.payment_method === 'cash';
    const changeDue = d(pay.tendered_amount ?? pay.amount).minus(d(pay.amount));
    await off.engine.record({
      client_op_id: key, op_type: 'sale.checkout', client_created_at: at,
      payload: {
        location_id: till.locationId, register_id: cash ? till.register?.id ?? null : null, customer_id: null,
        notes: `Sold offline: receipt ${number}`, items: saleItems(lines), payments: [pay],
      },
      user_id: user.user_id, user_name: user.name, local_number: number, total: t.total.toFixed(2), currency: cur.base,
      draft_sale_id: draftId, status: 'pending', attempts: 0,
    });
    const doc = offlineReceipt({
      shop: { name: shop?.name ?? '', currency: cur.base, locale: shop?.locale?.replace('_', '-') }, number, at, cashier: user.name,
      lines: lines.map((l) => ({ name: `${l.name}${l.variantName && l.variantName !== 'Default' ? ` ${l.variantName}` : ''}`, quantity: l.qty, unitPrice: l.unitPrice, total: lineTotal(l).toFixed(2) })),
      total: t.total.toFixed(2), vat: tax.vatRegistered ? { inclusive: tax.inclusive, amount: t.tax.toFixed(4) } : null,
      payment: { method: pay.payment_method, amount: pay.amount, tendered: pay.tendered_amount ?? pay.amount, change: changeDue.toFixed(2), reference: pay.reference },
    });
    setLines([]);
    setDraft(null);
    setCurrency(null);
    setSearch('');
    setNotice(null);
    setView('cart');
    setOfflineDone({ number, change: cash && changeDue.gt(0) ? money(changeDue.toFixed(2)) : null, doc, cash });
  }

  function reset() {
    setLines([]);
    setDraft(null);
    setCurrency(null);
    setCustomer(null);
    setSearch('');
    setNotice(null);
  }

  function clear() {
    // a sale already sent to the server but not paid would otherwise sit there as a draft
    if (draft && can(P.salesCancel)) void api.sales.cancel(draft.id).catch(() => undefined);
    reset();
  }

  /** Puts the sale aside on the server (as a draft) to serve the next customer. */
  async function park() {
    setParking(true);
    try {
      const dr = await saveDraft();
      void qc.invalidateQueries({ queryKey: ['sales'] });
      reset();
      setNotice({ tone: 'success', text: `Sale parked as #${(await api.sales.get(dr.id)).sale_number}. Resume it from Parked sales.` });
    } catch (e) {
      setNotice({ tone: 'danger', text: checkoutMessage(e) });
    } finally {
      setParking(false);
    }
  }

  /** Brings a parked sale back into the cart (at the prices it was parked at). */
  async function resume(sale: Sale) {
    if (draft && can(P.salesCancel) && draft.id !== sale.id) void api.sales.cancel(draft.id).catch(() => undefined);
    const other = !!sale.currency_code && sale.currency_code !== cur.base;
    if (other && cur.rateOf(sale.currency_code) === null) {
      setNotice({ tone: 'danger', text: `This sale is in ${sale.currency_code}, which has no rate now.` });
      setView('cart');
      return;
    }
    let c: Customer | null = null;
    if (sale.customer_id) {
      try {
        const page = await api.customers.page({ pageSize: 200, active: true });
        c = page.items.find((x) => x.id === sale.customer_id) ?? null;
      } catch { /* the sale keeps its customer on the server either way */ }
    }
    setLines(linesFromSale(sale, allowsDecimal, () => undefined));
    setCurrency(other ? sale.currency_code : null);
    lastRate.current = other ? cur.rateOf(sale.currency_code) : '1';
    setCustomer(c);
    setDraft({ id: sale.id, version: sale.version });
    setNotice({ tone: 'info', text: `Resumed sale #${sale.sale_number}.` });
    setView('cart');
  }

  if (done) {
    return <DoneView sale={done} customerName={doneCustomer} onNewSale={() => setDone(null)} />;
  }
  if (view === 'shift') {
    return <ShiftScreen onBack={() => setView('cart')} />;
  }
  if (view === 'customer') {
    return <CustomerPicker onBack={() => setView('cart')} onPick={(c) => { setCustomer(c); setView('cart'); }} />;
  }
  if (view === 'parked') {
    return <ParkedSales onBack={() => setView('cart')} onResume={(sale) => void resume(sale)} />;
  }
  const editLine = view === 'line' ? lines.find((l) => l.key === editing) : undefined;
  if (editLine) {
    return (
      <LineEditor line={editLine} canDiscount={can(P.salesDiscount)} money={(v) => money(v)} onBack={() => setView('cart')}
        onSave={(patch) => { setLines((ls) => edit(ls, editLine.key, patch)); setView('cart'); }}
        onRemove={() => { setLines((ls) => remove(ls, editLine.key)); setView('cart'); }} />
    );
  }
  if (offlineDone) {
    return <OfflineDoneView {...offlineDone} onNewSale={() => setOfflineDone(null)} />;
  }

  if (view === 'scan') {
    return (
      <Scanner
        title="Scan products"
        hint="Point the camera at a barcode. It keeps scanning: press Done when the basket is in."
        keepScanning
        onCode={addCode}
        onClose={() => setView('cart')}
      />
    );
  }

  if (view === 'pay') {
    return (
      <PayView
        total={t.total.toFixed()}
        currency={saleCurrency}
        cashOpen={till.cashOpen}
        registerId={till.register?.id ?? null}
        registerName={till.register?.name ?? null}
        prepare={saveDraft}
        onBack={() => setView('cart')}
        onRateChanged={() => void qc.invalidateQueries({ queryKey: ['currencies'] })}
        offline={offline}
        onSaveOffline={saveOffline}
        customer={customer}
        onPaid={(sale) => {
          for (const k of AFTER_SALE) void qc.invalidateQueries({ queryKey: [k] });
          setDoneCustomer(customer?.name ?? null);
          reset();
          setView('cart');
          setDone(sale);
        }}
      />
    );
  }

  const searching = search.trim().length > 0;
  const waiting = off.outbox.filter((o) => o.status === 'pending').length;
  const stuck = off.outbox.filter((o) => o.status === 'rejected').length;
  const canSell = can(P.salesCreate) && can(P.salesCheckout);

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header
        title={shop?.name ?? 'Sell'}
        left={<Button small variant="ghost" title="Settings" onPress={onSettings} />}
        right={
          offline ? (
            <Text style={[st.pill, st.pillOffline]} testID="offline-status" numberOfLines={1}>Offline{waiting ? ` · ${waiting}` : ''}</Text>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel="Shift" disabled={!till.register} onPress={() => setView('shift')}>
              <Text style={[st.pill, till.cashOpen ? st.pillOpen : st.pillClosed]} testID="shift-status" numberOfLines={1}>
                {till.register ? (till.cashOpen ? `${till.register.name} open ›` : `${till.register.name} closed`) : 'No register'}
              </Text>
            </Pressable>
          )
        }
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={st.top}>
          <View style={wide ? st.topWide : st.topStack}>
          {cur.sellable.length > 0 && (
            <View style={wide ? s.row : s.spread}>
              <View style={s.row} accessibilityRole="radiogroup" accessibilityLabel="Sale currency">
                {[cur.base, ...cur.sellable.map((c) => c.currency_code)].map((code) => (
                  <Button key={code} small title={code} pressed={saleCurrency === code} disabled={offline && code !== cur.base} onPress={() => switchCurrency(code)} />
                ))}
              </View>
              {currency && rate && !wide ? <Text style={s.muted} testID="sale-rate">{rateText(cur.base, currency, rate)}</Text> : null}
            </View>
          )}
          <View style={[s.row, wide && { flex: 1, minWidth: 240 }]}>
            <TextInput
              style={[s.input, { flex: 1 }]}
              accessibilityLabel="Find a product"
              placeholder="Search name, SKU or barcode"
              placeholderTextColor={C.muted}
              value={search}
              onChangeText={setSearch}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => void onSubmitSearch()}
            />
            <Button variant="primary" title="Scan" label="Scan barcodes" onPress={() => setView('scan')} />
          </View>
          {(can(P.customersView) || can(P.salesCreate)) && !offline && (
            <View style={wide ? s.row : s.spread}>
              {can(P.customersView) ? (
                <View style={[s.row, !wide && { flex: 1 }, wide && { maxWidth: 260 }]}>
                  <Text style={[s.text, { flexShrink: 1 }]} numberOfLines={1} testID="sale-customer">{customer ? customer.name : 'Walk-in customer'}</Text>
                  {customer && <Button small variant="ghost" title="✕" label="Remove customer" onPress={() => setCustomer(null)} />}
                  <Button small title={customer ? 'Change' : 'Customer'} label={customer ? 'Change customer' : 'Choose customer'} onPress={() => setView('customer')} />
                </View>
              ) : <View />}
              <Button small title="Parked" label="Parked sales" onPress={() => setView('parked')} />
            </View>
          )}
          </View>
          {wide && currency && rate ? <Text style={s.muted} testID="sale-rate">{rateText(cur.base, currency, rate)}</Text> : null}
          {offline && (
            <Banner tone="warn" testID="offline-banner">
              {off.catalogAt
                ? `Offline: selling from the copy on this phone (updated ${formatDateTime(off.catalogAt)}). Sales are sent when the connection is back${waiting ? `; ${waiting} waiting` : ''}.`
                : 'Offline, and this phone has no copy of the products yet. Connect once to download them.'}
            </Banner>
          )}
          {!offline && waiting > 0 && <Banner tone="info" testID="sending-banner">Sending {waiting} sale{waiting === 1 ? '' : 's'} made offline…</Banner>}
          {stuck > 0 && <Banner tone="danger">{stuck} offline sale{stuck === 1 ? ' was' : 's were'} not accepted by the server. See Settings.</Banner>}
          {!till.register && can(P.cashView) && <Banner tone="info">To take cash, choose this phone’s register in Settings.</Banner>}
          {till.register && !till.session.isPending && !till.cashOpen && <Banner tone="info">{till.register.name} is closed: card and mobile money still work. Open the shift in Settings to take cash.</Banner>}
          {notice && <Banner tone={notice.tone}>{notice.text}</Banner>}
        </View>

        {wide ? (
          <View style={st.split}>
            <FlatList
              key={`grid-${columns}`}
              style={{ flex: 1 }}
              contentContainerStyle={{ padding: 8 }}
              keyboardShouldPersistTaps="handled"
              data={picks}
              numColumns={columns}
              keyExtractor={(x) => String(x.v.id)}
              accessibilityLabel="Products"
              testID="product-grid"
              ListEmptyComponent={<Text style={[s.muted, { padding: 16 }]}>{(!offline && results.isFetching) || term !== search.trim() ? 'Loading products…' : !offline && results.isError ? errorMessage(results.error) : offline && !off.catalogAt ? 'This phone has no copy of the products yet.' : term ? 'No matching products.' : 'No products yet.'}</Text>}
              renderItem={({ item }) => (
                <ProductTile pick={item} price={money(convertPrice(item.v.selling_price, rate ?? '1'))} columns={columns}
                  onPress={() => { add(item); setNotice(null); }} />
              )}
            />
            <View style={st.cartPanel} testID="cart-panel">
              <FlatList
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 12, gap: 8, flexGrow: 1 }}
                data={lines}
                keyExtractor={(l) => l.key}
                accessibilityLabel="Cart"
                ListEmptyComponent={
                  <View style={s.center}>
                    <Text style={s.h2}>The cart is empty</Text>
                    <Text style={[s.muted, { textAlign: 'center', marginTop: 6 }]}>Scan a barcode or search for a product.</Text>
                  </View>
                }
                renderItem={({ item: l }) => <CartLine line={l} money={money} onStep={(by) => setLines((ls) => step(ls, l.key, by))} onQty={(q) => setLines((ls) => setQty(ls, l.key, q))} onEdit={() => { setEditing(l.key); setView('line'); }} />}
              />
              <View style={st.foot}>
                {tax.vatRegistered && t.tax.gt(0) && (
                  <View style={s.spread} testID="cart-vat">
                    <Text style={s.muted}>{tax.inclusive ? 'Includes VAT' : `Subtotal ${money(t.net.toFixed())} + VAT`}</Text>
                    <Text style={s.muted}>{money(t.tax.toDecimalPlaces(2).toFixed())}</Text>
                  </View>
                )}
                <View style={s.spread}>
                  <Text style={s.muted}>{t.count} item{t.count === 1 ? '' : 's'}</Text>
                  <Text style={[s.big, { fontSize: 28 }]} testID="cart-total">{money(t.total.toFixed())}</Text>
                </View>
                <View style={s.row}>
                  <Button title="Clear" variant="secondary" disabled={!lines.length && !customer} onPress={clear} />
                  {!offline && can(P.salesCreate) && <Button title="Park" label="Park sale" variant="secondary" disabled={!t.valid} loading={parking} onPress={() => void park()} />}
                  <Button
                    style={{ flex: 1 }}
                    variant="primary"
                    title={`Charge ${money(t.total.toFixed())}`}
                    label="Charge"
                    disabled={!t.valid || !canSell}
                    onPress={() => { setNotice(null); setView('pay'); }}
                  />
                </View>
                {!canSell && <Text style={s.hint}>Your role cannot complete sales.</Text>}
              </View>
            </View>
          </View>
        ) : (
          <>
            {searching ? (
              <FlatList
                style={{ flex: 1 }}
                keyboardShouldPersistTaps="handled"
                data={picks}
                keyExtractor={(x) => String(x.v.id)}
                accessibilityLabel="Products"
                ListEmptyComponent={<Text style={[s.muted, { padding: 16 }]}>{term !== search.trim() || (!offline && results.isFetching) ? 'Searching…' : !offline && results.isError ? errorMessage(results.error) : 'No matching products.'}</Text>}
                renderItem={({ item }) => (
                  <Pressable
                    style={({ pressed }) => [st.result, pressed && { backgroundColor: C.primarySoft }]}
                    accessibilityRole="button"
                    accessibilityLabel={`Add ${item.p.name} ${item.v.name}`}
                    onPress={() => { add(item); setSearch(''); setTerm(''); setNotice(null); }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={s.text} numberOfLines={1}>{item.p.name}</Text>
                      <Text style={s.muted} numberOfLines={1}>{item.v.name}{item.v.sku ? ` · ${item.v.sku}` : ''}</Text>
                    </View>
                    <Text style={[s.text, { fontWeight: '600' }]}>{money(convertPrice(item.v.selling_price, rate ?? '1'))}</Text>
                  </Pressable>
                )}
              />
            ) : (
              <FlatList
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 12, gap: 8, flexGrow: 1 }}
                data={lines}
                keyExtractor={(l) => l.key}
                accessibilityLabel="Cart"
                ListEmptyComponent={
                  <View style={s.center}>
                    <Text style={s.h2}>The cart is empty</Text>
                    <Text style={[s.muted, { textAlign: 'center', marginTop: 6 }]}>Scan a barcode or search for a product.</Text>
                  </View>
                }
                renderItem={({ item: l }) => <CartLine line={l} money={money} onStep={(by) => setLines((ls) => step(ls, l.key, by))} onQty={(q) => setLines((ls) => setQty(ls, l.key, q))} onEdit={() => { setEditing(l.key); setView('line'); }} />}
              />
            )}

            <View style={st.foot}>
              {tax.vatRegistered && t.tax.gt(0) && (
                <View style={s.spread} testID="cart-vat">
                  <Text style={s.muted}>{tax.inclusive ? 'Includes VAT' : `Subtotal ${money(t.net.toFixed())} + VAT`}</Text>
                  <Text style={s.muted}>{money(t.tax.toDecimalPlaces(2).toFixed())}</Text>
                </View>
              )}
              <View style={s.spread}>
                <Text style={s.muted}>{t.count} item{t.count === 1 ? '' : 's'}</Text>
                <Text style={[s.big, { fontSize: 28 }]} testID="cart-total">{money(t.total.toFixed())}</Text>
              </View>
              <View style={s.row}>
                <Button title="Clear" variant="secondary" disabled={!lines.length && !customer} onPress={clear} />
                {!offline && can(P.salesCreate) && <Button title="Park" label="Park sale" variant="secondary" disabled={!t.valid} loading={parking} onPress={() => void park()} />}
                <Button
                  style={{ flex: 1 }}
                  variant="primary"
                  title={`Charge ${money(t.total.toFixed())}`}
                  label="Charge"
                  disabled={!t.valid || !canSell}
                  onPress={() => { setNotice(null); setView('pay'); }}
                />
              </View>
              {!canSell && <Text style={s.hint}>Your role cannot complete sales.</Text>}
            </View>
          </>
        )}
      </KeyboardAvoidingView>
      {tabs}
    </SafeAreaView>
  );
}

/** A product on the wide till: tap to add one. */
function ProductTile({ pick, price, columns, onPress }: { pick: Pick; price: string; columns: number; onPress: () => void }) {
  const { p, v } = pick;
  const variant = v.name && v.name.toLowerCase() !== 'default' ? v.name : null;
  return (
    <Pressable
      style={({ pressed }) => [st.tile, { flexBasis: `${100 / columns}%`, maxWidth: `${100 / columns}%` }, pressed && st.tilePressed]}
      accessibilityRole="button"
      accessibilityLabel={`Add ${p.name} ${v.name}`}
      testID="product-tile"
      onPress={onPress}
    >
      <View style={st.tileInner}>
        <Text style={[s.text, { fontWeight: '600' }]} numberOfLines={2}>{p.name}</Text>
        <Text style={s.muted} numberOfLines={1}>{[variant, v.sku].filter(Boolean).join(' · ') || ' '}</Text>
        <Text style={[s.text, { fontWeight: '700', marginTop: 'auto' }]}>{price}</Text>
      </View>
    </Pressable>
  );
}

function CartLine({ line: l, money, onStep, onQty, onEdit }: { line: Line; money: (v: string) => string; onStep: (by: 1 | -1) => void; onQty: (q: string) => void; onEdit: () => void }) {
  const ok = validQty(l);
  return (
    <View style={st.line} testID="cart-line">
      <Pressable onPress={onEdit} accessibilityRole="button" accessibilityLabel={`Edit ${l.name}`} style={s.spread}>
        <Text style={[s.text, { flex: 1, fontWeight: '600' }]} numberOfLines={2}>{l.name}{l.variantName && l.variantName !== 'Default' ? ` ${l.variantName}` : ''} <Text style={{ color: C.primary, fontWeight: '400' }}>›</Text></Text>
        <Text style={[s.text, { fontWeight: '700' }]}>{validLine(l) ? money(lineTotal(l).toFixed()) : '—'}</Text>
      </Pressable>
      {changed(l) && validLine(l) && (
        <Text style={[s.muted, { color: C.success }]} testID="line-changed">
          {!d(l.unitPrice).eq(d(l.listPrice)) ? `${money(l.unitPrice)} each (was ${money(l.listPrice)})` : ''}{l.discount ? `${!d(l.unitPrice).eq(d(l.listPrice)) ? ' · ' : ''}${money(l.discount)} off` : ''}
        </Text>
      )}
      <View style={s.spread}>
        <View style={s.row}>
          <Button small title="−" label={`One less ${l.name}`} onPress={() => onStep(-1)} />
          <TextInput
            style={[s.input, st.qty, !ok && s.inputBad]}
            value={l.qty}
            onChangeText={onQty}
            keyboardType={l.allowsDecimal ? 'decimal-pad' : 'number-pad'}
            accessibilityLabel={`Quantity of ${l.name}`}
            selectTextOnFocus
          />
          <Button small title="+" label={`One more ${l.name}`} onPress={() => onStep(1)} />
        </View>
        <Text style={s.muted}>× {money(l.unitPrice)}{l.unit ? ` / ${l.unit}` : ''}</Text>
      </View>
      {!ok && <Text style={s.error}>{l.allowsDecimal ? 'Enter a quantity above zero.' : `Whole numbers only for this product (${l.unit || 'each'}).`}</Text>}
    </View>
  );
}

const st = StyleSheet.create({
  top: { padding: 12, gap: 10, backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  pill: { fontSize: 12, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, overflow: 'hidden' },
  pillOpen: { backgroundColor: C.successSoft, color: C.success },
  pillClosed: { backgroundColor: C.warnSoft, color: C.warn },
  pillOffline: { backgroundColor: C.dangerSoft, color: C.danger },
  result: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface },
  line: { backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 12, gap: 8 },
  qty: { width: 64, minHeight: 36, textAlign: 'center', paddingHorizontal: 4 },
  split: { flex: 1, flexDirection: 'row' },
  topStack: { gap: 10 },
  topWide: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  cartPanel: { width: CART_PANEL, borderLeftWidth: 1, borderLeftColor: C.border, backgroundColor: C.bg },
  tile: { padding: 4 },
  tilePressed: { opacity: 0.6 },
  tileInner: { minHeight: 96, padding: 10, gap: 2, borderRadius: 10, borderWidth: 1, borderColor: C.border, backgroundColor: C.surface },
  foot: { padding: 12, gap: 8, backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border },
});
