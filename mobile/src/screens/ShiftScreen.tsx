/**
 * The shift on this phone's register: what should be in the drawer (each currency), money put in or
 * taken out, expenses paid from the drawer, and closing with a count.
 */
import { TIMING, P, d, errorMessage, formatDateTime, isDecimalString, uuid, type CashMovementType, type CashSession } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OpenShift } from '../components/OpenShift';
import { useTill } from '../lib/till';
import { useApi, useAuth, useCurrencies, useMoneyIn } from '../session';
import { Banner, Button, C, Card, Field, Header, Loading, s } from '../ui';

const AFTER = ['open-session', 'session-summary', 'session-moves', 'report', 'dashboard', 'alerts', 'expenses'];

const MOVES: { id: CashMovementType; title: string; hint: string }[] = [
  { id: 'cash_in', title: 'Cash in', hint: 'Money added to the drawer, e.g. more change.' },
  { id: 'cash_out', title: 'Cash out', hint: 'Money taken out for another reason.' },
  { id: 'cash_drop', title: 'To the safe', hint: 'Excess cash moved to the safe or the bank.' },
];
const CATEGORIES = ['Transport', 'Airtime & data', 'Cleaning', 'Repairs', 'Stationery', 'Wages'];

export function ShiftScreen({ onBack }: { onBack: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const till = useTill();
  const moneyIn = useMoneyIn();
  const cur = useCurrencies();
  const [view, setView] = useState<'shift' | 'move' | 'expense' | 'close'>('shift');
  const [closed, setClosed] = useState<CashSession | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const session = till.session.data;
  const summary = useQuery({ queryKey: ['session-summary', session?.id], enabled: !!session, queryFn: () => api.cash.summary(session!.id), refetchInterval: TIMING.shiftTotals });

  const back = (message?: string) => { setNotice(message ?? null); setView('shift'); };
  if (session && view === 'move') return <MoveMoney session={session} onBack={() => back()} onDone={back} />;
  if (session && view === 'expense') return <PayExpense session={session} onBack={() => back()} onDone={back} />;
  if (session && view === 'close') return <CloseShift session={session} onBack={() => back()} onClosed={(c) => { setClosed(c); back(); }} />;

  const sm = summary.data;
  const lines = (base: { label: string; v: string | undefined; sign: 1 | -1 }[], code: string) =>
    base.filter((l, i) => i === 0 || !d(l.v ?? 0).isZero()).map((l) => (
      <View key={l.label} style={s.spread}><Text style={s.muted}>{l.label}</Text><Text style={s.text}>{l.sign < 0 ? '−' : ''}{moneyIn(l.v ?? 0, code)}</Text></View>
    ));

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={till.register ? till.register.name : 'Shift'} left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <ScrollView contentContainerStyle={s.pad}>
        {notice && <Banner tone="success" testID="shift-notice">{notice}</Banner>}
        {closed && <ClosedResult closed={closed} />}
        {!till.register ? (
          <Banner tone="info">Choose this phone’s register in Settings first.</Banner>
        ) : till.session.isPending ? <Loading /> : !session ? (
          <Card>
            <OpenShift />
          </Card>
        ) : (
          <>
            <Text style={s.muted}>Open since {formatDateTime(session.opened_at)}</Text>
            <Card>
              {!sm ? <Loading /> : (
                <View style={{ gap: 4 }} testID="shift-summary">
                  {lines([
                    { label: 'Opening float', v: sm.session.opening_float, sign: 1 },
                    { label: 'Cash sales', v: sm.total_cash_sales, sign: 1 },
                    { label: 'Customer payments', v: sm.total_customer_receipts, sign: 1 },
                    { label: 'Lay-by payments', v: sm.total_layby_payments ?? '0', sign: 1 },
                    { label: 'Cash in', v: sm.total_cash_in, sign: 1 },
                    { label: 'Cash refunds', v: sm.total_cash_refunds, sign: -1 },
                    { label: 'Lay-by refunds', v: sm.total_layby_refunds ?? '0', sign: -1 },
                    { label: 'Cash out', v: sm.total_cash_out, sign: -1 },
                    { label: 'Paid out (expenses)', v: sm.total_paid_out, sign: -1 },
                    { label: 'To the safe', v: sm.total_cash_drops, sign: -1 },
                  ], cur.base)}
                  <View style={[s.spread, { borderTopWidth: 1, borderTopColor: C.border, paddingTop: 6 }]}>
                    <Text style={s.h2}>In the drawer{(sm.currencies ?? []).length ? ` (${cur.base})` : ''}</Text>
                    <Text style={s.h2} testID="expected-cash">{moneyIn(sm.calculated_expected_cash, cur.base)}</Text>
                  </View>
                  {(sm.currencies ?? []).map((c) => (
                    <View key={c.currency_code} style={{ gap: 4, marginTop: 8 }}>
                      {lines([
                        { label: 'Opening float', v: c.opening_float, sign: 1 },
                        { label: 'Cash sales', v: c.total_cash_sales, sign: 1 },
                        { label: 'Cash in', v: c.total_cash_in, sign: 1 },
                        { label: 'Cash refunds', v: c.total_cash_refunds, sign: -1 },
                        { label: 'Cash out', v: c.total_cash_out, sign: -1 },
                        { label: 'Paid out', v: c.total_paid_out, sign: -1 },
                        { label: 'To the safe', v: c.total_cash_drops, sign: -1 },
                      ], c.currency_code)}
                      <View style={[s.spread, { borderTopWidth: 1, borderTopColor: C.border, paddingTop: 6 }]}>
                        <Text style={s.h2}>In the drawer ({c.currency_code})</Text>
                        <Text style={s.h2} testID={`expected-cash-${c.currency_code}`}>{moneyIn(c.calculated_expected_cash, c.currency_code)}</Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </Card>
            {can(P.cashMovement) && <Button title="Cash in / out" onPress={() => { setNotice(null); setView('move'); }} />}
            {can(P.expensesManage) && <Button title="Pay an expense from the drawer" label="Pay an expense" onPress={() => { setNotice(null); setView('expense'); }} />}
            {can(P.cashClose) && <Button variant="danger" title="Close shift" onPress={() => { setNotice(null); setView('close'); }} />}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function ClosedResult({ closed }: { closed: CashSession }) {
  const moneyIn = useMoneyIn();
  const cur = useCurrencies();
  const all = [
    { code: cur.base, expected: closed.expected_cash, counted: closed.closing_cash_count, variance: closed.cash_variance },
    ...(closed.currencies ?? []).map((c) => ({ code: c.currency_code, expected: c.expected_cash, counted: c.closing_cash_count, variance: c.cash_variance })),
  ];
  const ok = all.every((x) => d(x.variance ?? 0).isZero());
  return (
    <Card>
      <Text style={s.h2} testID="shift-closed">Shift closed</Text>
      {all.map((x) => {
        const v = d(x.variance ?? 0);
        return (
          <Text key={x.code} style={[s.text, { color: v.isZero() ? C.success : v.lt(0) ? C.danger : C.warn }]} testID={`closed-${x.code}`}>
            {x.code}: counted {moneyIn(x.counted ?? 0, x.code)}, expected {moneyIn(x.expected ?? 0, x.code)}
            {v.isZero() ? ' · exact' : v.lt(0) ? ` · short ${moneyIn(v.abs().toFixed(), x.code)}` : ` · over ${moneyIn(v.toFixed(), x.code)}`}
          </Text>
        );
      })}
      {!ok && <Text style={s.hint}>The difference shows in the owner’s alerts and the cash report.</Text>}
    </Card>
  );
}

function useHeld(session: CashSession) {
  const api = useApi();
  const cur = useCurrencies();
  const summary = useQuery({ queryKey: ['session-summary', session.id], queryFn: () => api.cash.summary(session.id) });
  // the currencies this drawer holds: the shop's, those with a float or takings, and the ones accepted now
  const held = [...new Set([...(summary.data?.currencies ?? []).map((c) => c.currency_code), ...cur.sellable.map((c) => c.currency_code)])];
  return { base: cur.base, held, summary };
}

function MoveMoney({ session, onBack, onDone }: { session: CashSession; onBack: () => void; onDone: (message: string) => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const moneyIn = useMoneyIn();
  const { base, held } = useHeld(session);
  const [type, setType] = useState<CashMovementType>('cash_in');
  const [currency, setCurrency] = useState(base);
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => api.cash.addMovement(session.id, { movement_type: type, amount: d(amount).toFixed(2), currency_code: currency === base ? null : currency, reference: reference.trim() || null, idempotency_key: key }),
    onSuccess: () => { for (const k of AFTER) void qc.invalidateQueries({ queryKey: [k] }); onDone(`${MOVES.find((x) => x.id === type)!.title}: ${moneyIn(d(amount).toFixed(2), currency)} recorded.`); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Cash in / out" left={<Button small variant="ghost" title="Back" disabled={m.isPending} onPress={onBack} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
          {error && <Banner tone="danger">{error}</Banner>}
          <View style={[s.row, { flexWrap: 'wrap' }]} accessibilityRole="radiogroup" accessibilityLabel="Type">
            {MOVES.map((x) => <Button key={x.id} title={x.title} style={{ flexGrow: 1 }} pressed={type === x.id} onPress={() => setType(x.id)} />)}
          </View>
          <Text style={s.hint}>{MOVES.find((x) => x.id === type)!.hint}</Text>
          {held.length > 0 && (
            <View style={s.row} accessibilityRole="radiogroup" accessibilityLabel="Currency">
              {[base, ...held.filter((c) => c !== base)].map((c) => <Button key={c} small title={c} pressed={currency === c} onPress={() => setCurrency(c)} />)}
            </View>
          )}
          <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" />
          <Field label="Reference" value={reference} onChangeText={setReference} placeholder="Optional, e.g. who took it and why" />
          <Button variant="primary" title="Record" loading={m.isPending} onPress={() => {
            if (!isDecimalString(amount.trim(), 2) || !d(amount).gt(0)) return setError('Enter the amount, e.g. 20 or 20.50.');
            setError(null);
            m.mutate();
          }} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function PayExpense({ session, onBack, onDone }: { session: CashSession; onBack: () => void; onDone: (message: string) => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const moneyIn = useMoneyIn();
  const cur = useCurrencies();
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => api.expenses.create({ idempotency_key: key, category: category.trim(), description: description.trim(), amount: d(amount).toFixed(2), payment_method: 'cash', cash_session_id: session.id }),
    onSuccess: () => { for (const k of AFTER) void qc.invalidateQueries({ queryKey: [k] }); onDone(`Expense recorded: ${moneyIn(d(amount).toFixed(2), cur.base)} for ${category.trim()}.`); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Pay an expense" left={<Button small variant="ghost" title="Back" disabled={m.isPending} onPress={onBack} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
          <Text style={s.muted}>Cash from this drawer, in {cur.base}. Other expenses (rent, bank payments) go in the desktop app.</Text>
          {error && <Banner tone="danger">{error}</Banner>}
          <Text style={s.label}>Category</Text>
          <View style={[s.row, { flexWrap: 'wrap' }]}>
            {CATEGORIES.map((c) => <Button key={c} small title={c} pressed={category === c} onPress={() => setCategory(c)} />)}
          </View>
          <TextInput style={s.input} placeholder="Or type a category" placeholderTextColor={C.muted} accessibilityLabel="Category" value={category} onChangeText={setCategory} />
          <Field label="What for" value={description} onChangeText={setDescription} placeholder="e.g. Taxi for the delivery" />
          <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" />
          <Button variant="primary" title="Pay from the drawer" loading={m.isPending} onPress={() => {
            if (!category.trim()) return setError('Choose or type a category.');
            if (!description.trim()) return setError('Say what the money was for.');
            if (!isDecimalString(amount.trim(), 2) || !d(amount).gt(0)) return setError('Enter the amount, e.g. 5 or 5.50.');
            setError(null);
            m.mutate();
          }} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function CloseShift({ session, onBack, onClosed }: { session: CashSession; onBack: () => void; onClosed: (c: CashSession) => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const { base, summary } = useHeld(session);
  // every other currency the drawer holds must be counted too
  const held = (summary.data?.currencies ?? []).map((c) => c.currency_code);
  const [count, setCount] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.cash.close(session.id, {
      closing_cash_count: d(count).toFixed(2), closing_notes: notes.trim() || null,
      currency_counts: held.map((c) => ({ currency_code: c, amount: d(counts[c] ?? 0).toFixed(2) })),
    }),
    onSuccess: (c) => { for (const k of AFTER) void qc.invalidateQueries({ queryKey: [k] }); onClosed(c); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Close shift" left={<Button small variant="ghost" title="Back" disabled={m.isPending} onPress={onBack} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
          <Banner tone="info">Count every note and coin in the drawer{held.length ? ', each currency separately' : ''}. What was expected is shown after closing, so the count stays honest.</Banner>
          {error && <Banner tone="danger">{error}</Banner>}
          {summary.isPending ? <Loading /> : (
            <>
              <Field label={`Counted cash (${base})`} value={count} onChangeText={setCount} keyboardType="decimal-pad" placeholder="0.00" />
              {held.map((c) => (
                <Field key={c} label={`Counted cash (${c})`} value={counts[c] ?? ''} keyboardType="decimal-pad" placeholder="0.00" onChangeText={(v) => setCounts({ ...counts, [c]: v })} />
              ))}
              <Field label="Notes" value={notes} onChangeText={setNotes} placeholder="Explain any difference" />
              <Button variant="danger" title="Close shift" label="Close the shift" loading={m.isPending} onPress={() => {
                if (!isDecimalString(count.trim(), 2)) return setError(`Enter the ${base} cash you counted, e.g. 245.50.`);
                const missing = held.find((c) => !isDecimalString((counts[c] ?? '').trim(), 2));
                if (missing) return setError(`Enter the ${missing} cash you counted too.`);
                setError(null);
                m.mutate();
              }} />
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
