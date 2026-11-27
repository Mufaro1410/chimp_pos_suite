/**
 * The phone till: find or scan products, adjust quantities, choose the currency, take payment.
 * Pricing, VAT and rounding follow the server exactly (see lib/cart.ts); the server has the final word.
 */
import { P, convertPrice, d, errorMessage, rateText, type Sale } from '@chimppos/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Scanner, type ScanFeedback } from '../components/Scanner';
import { addLine, lineTotal, matchCode, reprice, saleItems, sellable, setQty, step, totals, validQty, type Line, type Pick } from '../lib/cart';
import { useTill, useUnits } from '../lib/till';
import { useApi, useAuth, useCurrencies, useMoneyIn, useShop, useTaxSetup } from '../session';
import { Banner, Button, C, Header, s } from '../ui';
import { DoneView } from './DoneView';
import { PayView } from './PayView';

interface Draft { id: number; version: number }

/** Everything the till refreshes after a sale, so other screens show it straight away. */
export const AFTER_SALE = ['sales', 'stock', 'movements', 'dashboard', 'sales-trend', 'till-products', 'session-summary', 'report'];

export function TillScreen({ onSettings }: { onSettings: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const { can } = useAuth();
  const shop = useShop();
  const tax = useTaxSetup();
  const moneyIn = useMoneyIn();
  const cur = useCurrencies();
  const till = useTill();
  const allowsDecimal = useUnits();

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
  const [view, setView] = useState<'cart' | 'scan' | 'pay'>('cart');
  const [done, setDone] = useState<Sale | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'danger' | 'success'; text: string } | null>(null);

  // search as you type, a moment after typing stops
  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  const results = useQuery({
    queryKey: ['till-products', term],
    enabled: term.length > 0,
    queryFn: ({ signal }) => api.products.page({ search: term, pageSize: 30, signal }),
    staleTime: 30_000,
  });
  const picks = sellable(results.data?.items ?? []);

  const t = totals(lines, tax);

  const add = useCallback((pick: Pick) => {
    setLines((ls) => addLine(ls, pick, rate ?? '1', allowsDecimal(pick.v.unit_id)));
  }, [rate, allowsDecimal]);

  /** A scanned or typed code: look it up and add the one product it names. */
  async function addCode(code: string): Promise<ScanFeedback> {
    try {
      const page = await api.products.page({ search: code, pageSize: 10 });
      const pick = matchCode(sellable(page.items), code);
      if (!pick) return { ok: false, message: page.items.length ? `More than one product matches “${code}”. Search for it instead.` : `No product has the code “${code}”.` };
      const next = addLine(linesRef.current, pick, rate ?? '1', allowsDecimal(pick.v.unit_id));
      setLines(next);
      linesRef.current = next;
      const sum = totals(next, tax);
      const name = `${pick.p.name}${pick.v.name && pick.v.name !== 'Default' ? ` ${pick.v.name}` : ''}`;
      return { ok: true, message: `Added ${name}. ${sum.count} item${sum.count === 1 ? '' : 's'}, ${money(sum.total.toFixed())}` };
    } catch (e) {
      return { ok: false, message: errorMessage(e) };
    }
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
    const body = { location_id: till.locationId, customer_id: null, currency_code: currency, exchange_rate: currency ? rate : null, items: saleItems(lines) };
    const sale = draft ? await api.sales.update(draft.id, { ...body, expected_version: draft.version }) : await api.sales.create(body);
    const next = { id: sale.id, version: sale.version };
    setDraft(next);
    return next;
  }

  function clear() {
    // a sale already sent to the server but not paid would otherwise sit there as a draft
    if (draft && can(P.salesCancel)) void api.sales.cancel(draft.id).catch(() => undefined);
    setLines([]);
    setDraft(null);
    setCurrency(null);
    setSearch('');
    setNotice(null);
  }

  if (done) {
    return <DoneView sale={done} onNewSale={() => setDone(null)} />;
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
        onPaid={(sale) => {
          for (const k of AFTER_SALE) void qc.invalidateQueries({ queryKey: [k] });
          setLines([]);
          setDraft(null);
          setCurrency(null);
          setSearch('');
          setNotice(null);
          setView('cart');
          setDone(sale);
        }}
      />
    );
  }

  const searching = search.trim().length > 0;
  const canSell = can(P.salesCreate) && can(P.salesCheckout);

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header
        title={shop?.name ?? 'Sell'}
        left={<Button small variant="ghost" title="Settings" onPress={onSettings} />}
        right={
          <Text style={[st.pill, till.cashOpen ? st.pillOpen : st.pillClosed]} testID="shift-status" numberOfLines={1}>
            {till.register ? (till.cashOpen ? `${till.register.name} open` : `${till.register.name} closed`) : 'No register'}
          </Text>
        }
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={st.top}>
          {cur.sellable.length > 0 && (
            <View style={s.spread}>
              <View style={s.row} accessibilityRole="radiogroup" accessibilityLabel="Sale currency">
                {[cur.base, ...cur.sellable.map((c) => c.currency_code)].map((code) => (
                  <Button key={code} small title={code} pressed={saleCurrency === code} onPress={() => switchCurrency(code)} />
                ))}
              </View>
              {currency && rate ? <Text style={s.muted} testID="sale-rate">{rateText(cur.base, currency, rate)}</Text> : null}
            </View>
          )}
          <View style={s.row}>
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
          {!till.register && can(P.cashView) && <Banner tone="info">To take cash, choose this phone’s register in Settings.</Banner>}
          {till.register && !till.session.isPending && !till.cashOpen && <Banner tone="info">{till.register.name} is closed: card and mobile money still work. Open the shift in Settings to take cash.</Banner>}
          {notice && <Banner tone={notice.tone}>{notice.text}</Banner>}
        </View>

        {searching ? (
          <FlatList
            style={{ flex: 1 }}
            keyboardShouldPersistTaps="handled"
            data={picks}
            keyExtractor={(x) => String(x.v.id)}
            accessibilityLabel="Products"
            ListEmptyComponent={<Text style={[s.muted, { padding: 16 }]}>{results.isFetching || term !== search.trim() ? 'Searching…' : results.isError ? errorMessage(results.error) : 'No matching products.'}</Text>}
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
            renderItem={({ item: l }) => <CartLine line={l} money={money} onStep={(by) => setLines((ls) => step(ls, l.key, by))} onQty={(q) => setLines((ls) => setQty(ls, l.key, q))} />}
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
            <Button title="Clear" variant="secondary" disabled={!lines.length} onPress={clear} />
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
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function CartLine({ line: l, money, onStep, onQty }: { line: Line; money: (v: string) => string; onStep: (by: 1 | -1) => void; onQty: (q: string) => void }) {
  const ok = validQty(l);
  return (
    <View style={st.line} testID="cart-line">
      <View style={s.spread}>
        <Text style={[s.text, { flex: 1, fontWeight: '600' }]} numberOfLines={2}>{l.name}{l.variantName && l.variantName !== 'Default' ? ` ${l.variantName}` : ''}</Text>
        <Text style={[s.text, { fontWeight: '700' }]}>{ok ? money(lineTotal(l).toFixed()) : '—'}</Text>
      </View>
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
  result: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface },
  line: { backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 12, gap: 8 },
  qty: { width: 64, minHeight: 36, textAlign: 'center', paddingHorizontal: 4 },
  foot: { padding: 12, gap: 8, backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border },
});
