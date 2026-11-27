import { ApiError, payLabel, uuid, type PaymentMethod, type Sale } from '@chimppos/core';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { METHODS, cashSuggestions, change, checkoutMessage, payProblem, payment } from '../lib/pay';
import { useApi, useMoneyIn } from '../session';
import { Banner, Button, Card, Field, Header, s } from '../ui';

export function PayView({ total, currency, cashOpen, registerId, registerName, prepare, onBack, onPaid, onRateChanged }: {
  total: string;
  currency: string;
  cashOpen: boolean;
  registerId: number | null;
  registerName: string | null;
  prepare: () => Promise<{ id: number; version: number }>;
  onBack: () => void;
  onPaid: (s: Sale) => void;
  onRateChanged: () => void;
}) {
  const api = useApi();
  const moneyIn = useMoneyIn();
  const money = (v: string | number) => moneyIn(v, currency);
  const [method, setMethod] = useState<PaymentMethod>(cashOpen ? 'cash' : 'card');
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key for this payment screen: pressing again after a lost response can never charge twice.
  const [key] = useState(uuid);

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

  async function confirm() {
    const problem = payProblem(input);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const draft = await prepare();
      const sale = await api.sales.checkout(draft.id, {
        expected_version: draft.version,
        idempotency_key: key,
        // the register goes with cash only: the server refuses one on a card sale
        register_id: method === 'cash' ? registerId : null,
        payments: [payment(input)],
      });
      onPaid(sale);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'EXCHANGE_RATE_CHANGED') onRateChanged();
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
          {error && <Banner tone="danger" testID="pay-error">{error}</Banner>}
          <View style={[s.row, { flexWrap: 'wrap' }]} accessibilityRole="radiogroup" accessibilityLabel="Payment method">
            {METHODS.map((m) => (
              <Button key={m} title={payLabel(m)} pressed={method === m} style={{ flexGrow: 1, flexBasis: '45%' }} onPress={() => { setMethod(m); setError(null); }} />
            ))}
          </View>
          {method === 'cash' ? (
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
          <Button variant="primary" title="Complete sale" loading={busy} onPress={() => void confirm()} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
