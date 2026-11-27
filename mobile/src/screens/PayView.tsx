import { ApiError, NetworkError, P, d, payLabel, uuid, type Customer, type Sale, type SalePaymentInput } from '@chimppos/core';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { METHODS, cashSuggestions, change, checkoutMessage, payProblem, payment, type PayMethod } from '../lib/pay';
import { useApi, useAuth, useCurrencies, useMoneyIn } from '../session';
import { Banner, Button, Card, Field, Header, s } from '../ui';

export function PayView({ total, currency, cashOpen, registerId, registerName, prepare, onBack, onPaid, onRateChanged, offline, onSaveOffline, customer }: {
  total: string;
  currency: string;
  cashOpen: boolean;
  registerId: number | null;
  registerName: string | null;
  prepare: () => Promise<{ id: number; version: number }>;
  onBack: () => void;
  onPaid: (s: Sale) => void;
  onRateChanged: () => void;
  /** no connection: the sale is saved on the phone instead */
  offline: boolean;
  /** keep the sale for sending later; `key` doubles as the checkout key, so a sale the server did complete is never recorded twice */
  onSaveOffline: (payment: SalePaymentInput, key: string, draftId: number | null) => Promise<void>;
  /** the customer on the sale (null = walk-in) */
  customer: Customer | null;
}) {
  const api = useApi();
  const moneyIn = useMoneyIn();
  const baseCurrency = useCurrencies().base;
  const money = (v: string | number) => moneyIn(v, currency);
  const { can } = useAuth();
  const [method, setMethod] = useState<PayMethod>(cashOpen ? 'cash' : 'card');
  // customer accounts are kept in the shop's own currency, and need a connection
  const canAccount = !!customer?.credit_enabled && can(P.customersCredit) && currency === baseCurrency && !offline;
  const methods: PayMethod[] = canAccount ? [...METHODS, 'account'] : METHODS;
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key for this payment screen: pressing again after a lost response can never charge twice.
  const [key] = useState(uuid);
  // the connection dropped during this payment: the cashier may keep the sale on the phone instead
  const [lost, setLost] = useState(false);
  const draftId = useRef<number | null>(null);

  // the total moves if the exchange rate changes while paying
  const first = useRef(total);
  useEffect(() => {
    if (first.current !== total) {
      setError('The exchange rate changed: the total is now ' + money(total) + '. Check it with the customer.');
      first.current = total;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);

  const input = { method, total, tendered, reference, cashOpen };
  const due = change(input);

  async function saveOffline() {
    const problem = payProblem(input);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const p = payment(input);
      if (p) await onSaveOffline(p, key, draftId.current);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (offline) return saveOffline();
    const problem = payProblem(input);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const draft = await prepare();
      draftId.current = draft.id;
      const sale = await api.sales.checkout(draft.id, {
        expected_version: draft.version,
        idempotency_key: key,
        // the register goes with cash only: the server refuses one on a card sale
        register_id: method === 'cash' ? registerId : null,
        payments: method === 'account' ? [] : [payment(input)!],
      });
      onPaid(sale);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EXCHANGE_RATE_CHANGED') onRateChanged();
      if (e instanceof NetworkError && currency === baseCurrency) setLost(true);
      setError(checkoutMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Take payment" left={<Button small variant="ghost" title="Back" disabled={busy} onPress={onBack} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
          <View style={{ alignItems: 'center', paddingVertical: 8 }}>
            <Text style={s.muted}>To pay</Text>
            <Text style={[s.big, { fontSize: 40 }]} testID="pay-total">{money(total)}</Text>
          </View>
          {offline && <Banner tone="warn" testID="pay-offline">Offline: this sale is saved on the phone and sent to the server when the connection is back.</Banner>}
          {error && <Banner tone="danger" testID="pay-error">{error}</Banner>}
          {lost && !offline && <Button title="Save it on the phone instead" label="Save offline" onPress={() => void saveOffline()} />}
          <View style={[s.row, { flexWrap: 'wrap' }]} accessibilityRole="radiogroup" accessibilityLabel="Payment method">
            {methods.map((m) => (
              <Button key={m} title={m === 'account' ? 'On account' : payLabel(m)} pressed={method === m} style={{ flexGrow: 1, flexBasis: '45%' }} onPress={() => { setMethod(m); setError(null); }} />
            ))}
          </View>
          {method === 'account' ? (
            <Card>
              <Text style={s.text} testID="pay-account">The whole {money(total)} goes on {customer!.name}’s account (credit limit {money(d(customer!.credit_limit ?? 0).toFixed(2))}).</Text>
            </Card>
          ) : method === 'cash' ? (
            <Card>
              {!cashOpen && <Banner tone="warn">{registerName ? `${registerName} is closed.` : 'This phone has no register.'} Open the shift in Settings to take cash.</Banner>}
              <Field label="Cash given" value={tendered} onChangeText={setTendered} placeholder={total} keyboardType="decimal-pad" hint="Leave empty if the customer paid the exact amount." />
              <View style={[s.row, { flexWrap: 'wrap' }]}>
                {cashSuggestions(total).map((a) => (
                  <Button key={a} small title={money(a)} label={`Cash given ${a}`} pressed={tendered === a} onPress={() => setTendered(a)} />
                ))}
              </View>
              {due.gt(0) && (
                <View style={[s.spread, { marginTop: 4 }]}>
                  <Text style={s.h2}>Change</Text>
                  <Text style={[s.h2, { fontSize: 24 }]} testID="pay-change">{money(due.toFixed())}</Text>
                </View>
              )}
            </Card>
          ) : (
            <Card>
              <Field label="Reference" value={reference} onChangeText={setReference} placeholder={method === 'card' ? 'Approval code' : 'Transaction code'} autoCapitalize="characters" hint="Optional: the code on the slip or message." />
            </Card>
          )}
          <Button variant="primary" title={offline ? 'Complete sale (offline)' : 'Complete sale'} label="Complete sale" loading={busy} onPress={() => void confirm()} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
