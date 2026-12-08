/**
 * One sale: its receipt and payments, what came back, and (with permission) returning items with a
 * refund or voiding the whole sale.
 */
import { P, d, errorMessage, formatDateTime, formatQty, payLabel, uuid, type PaymentMethod, type Sale, type SaleReturn } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReceiptView } from '../../components/ReceiptView';
import { METHODS } from '../../lib/pay';
import { shareHtml } from '../../lib/print';
import { printReceipt } from '../../printer';
import { receiptHtml } from '../../lib/receiptHtml';
import { CONDITIONS, canVoid, leftToReturn, refundDue, returnProblem, returnedBy } from '../../lib/returns';
import { useTill } from '../../lib/till';
import { useSaleReceipt } from '../../lib/useReceipt';
import { useApi, useAuth, useMoneyIn } from '../../session';
import { Banner, Button, Card, Field, Header, Loading, s } from '../../ui';

const AFTER = ['sales', 'sale-returns', 'sale-refunds', 'sale-account', 'sale-void', 'sale-fiscal', 'stock', 'movements', 'dashboard', 'session-summary', 'report', 'alerts', 'customer-account'];

export function SaleDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const moneyIn = useMoneyIn();
  const [view, setView] = useState<'sale' | 'return' | 'void' | { refund: SaleReturn }>('sale');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const sale = useQuery({ queryKey: ['sales', id], queryFn: () => api.sales.get(id) });
  const x = sale.data;
  const done = !!x && x.status !== 'draft';
  const returns = useQuery({ queryKey: ['sale-returns', id], enabled: done, queryFn: () => api.sales.returns(id) });
  const refunds = useQuery({ queryKey: ['sale-refunds', id], enabled: done, queryFn: () => api.sales.refunds(id) });
  // a sale with a customer: a return comes off what they owe before any money goes back
  const account = useQuery({ queryKey: ['sale-account', id], enabled: done && !!x?.customer_id, queryFn: () => api.sales.account(id) });
  const voided = useQuery({
    queryKey: ['sale-void', id], enabled: done,
    queryFn: async () => { try { return await api.sales.getVoid(id); } catch { return null; } },
  });
  const { doc, loading } = useSaleReceipt(x, null);
  const money = (v: string | number) => moneyIn(v, x?.currency_code);

  if (sale.isError) return <SafeAreaView style={s.screen}><View style={s.pad}><Banner tone="danger">{errorMessage(sale.error)}</Banner><Button title="Back" onPress={onBack} /></View></SafeAreaView>;
  if (!x || loading || !doc) return <Loading />;

  const returned = returnedBy(returns.data ?? []);
  const anyLeft = x.items.some((i) => leftToReturn(x, returned, i.id).gt(0));
  const hasReturns = (returns.data?.length ?? 0) > 0 || (refunds.data?.length ?? 0) > 0;
  const voidable = canVoid(x, hasReturns, !!voided.data);

  if (view === 'return') {
    return <ReturnItems sale={x} returned={returned} onBack={() => setView('sale')} onReturned={(r) => {
      if (!x.customer_id) return setView({ refund: r });
      // on a customer's account: see whether any money is due back at all
      void api.sales.account(x.id).then((acc) => {
        if (d(refundDue(r, [], acc)).gt(0)) setView({ refund: r });
        else { setNotice('Return recorded: the value came off the customer’s account, so no money is due back.'); setView('sale'); }
      }).catch(() => setView({ refund: r }));
    }} />;
  }
  if (view === 'void') return <VoidSale sale={x} onBack={() => setView('sale')} onVoided={() => { setNotice(`Sale #${x.sale_number} voided: the items are back in stock.`); setView('sale'); }} />;
  if (typeof view === 'object') {
    return <Refund sale={x} ret={view.refund} due={refundDue(view.refund, refunds.data ?? [], account.data)} onBack={() => setView('sale')} onDone={(m) => { setNotice(m); setView('sale'); }} />;
  }

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={`Sale #${x.sale_number}`} left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <ScrollView contentContainerStyle={s.pad}>
        {notice && <Banner tone="success" testID="sale-notice">{notice}</Banner>}
        {voided.data && <Banner tone="warn" testID="sale-voided">Voided {formatDateTime(voided.data.created_at)}: {voided.data.reason}</Banner>}
        {x.status === 'draft' && <Banner tone="info">This sale is parked (not paid yet).</Banner>}
        {error && <Banner tone="danger">{error}</Banner>}
        <Card>
          <View style={s.spread}><Text style={s.muted}>{x.completed_at ? 'Completed' : 'Started'}</Text><Text style={s.text}>{formatDateTime(x.completed_at ?? x.created_at)}</Text></View>
          {x.payments.map((p) => (
            <View key={p.id} style={s.spread}>
              <Text style={s.muted}>{payLabel(p.payment_method)}{p.reference ? ` · ${p.reference}` : ''}</Text>
              <Text style={s.text}>{money(p.amount)}</Text>
            </View>
          ))}
        </Card>
        {(returns.data?.length ?? 0) > 0 && (
          <Card>
            <Text style={s.h2}>Returned</Text>
            {(returns.data ?? []).map((r) => {
              const due = refundDue(r, refunds.data ?? [], account.data);
              return (
                <View key={r.id} style={{ gap: 4 }} testID="sale-return">
                  <Text style={s.text}>{r.items.map((i) => `${formatQty(i.quantity)} × ${i.product_name}`).join(', ')}</Text>
                  <Text style={s.muted}>{formatDateTime(r.created_at)} · {r.reason}</Text>
                  {d(due).gt(0) ? (can(P.salesRefund) && <Button small title={`Refund ${money(due)}`} onPress={() => setView({ refund: r })} />)
                    : <Text style={[s.muted]}>{account.data?.on_account && d(account.data.money_due).lte(0) ? 'Taken off the customer’s account' : 'Refunded'}</Text>}
                </View>
              );
            })}
          </Card>
        )}
        <ReceiptView doc={doc} />
        <View style={s.row}>
          <Button style={{ flex: 1 }} title="Print receipt" onPress={() => void printReceipt(doc, `Receipt ${x.sale_number}`).catch((e) => setError(errorMessage(e)))} />
          <Button style={{ flex: 1 }} title="Share receipt" onPress={() => void shareHtml(receiptHtml(doc, `Receipt ${x.sale_number}`), `Receipt ${x.sale_number}`).catch((e) => setError(errorMessage(e)))} />
        </View>
        {x.status === 'completed' && !voided.data && can(P.salesReturn) && anyLeft && <Button title="Return items" onPress={() => { setNotice(null); setView('return'); }} />}
        {x.status === 'completed' && !voided.data && can(P.salesVoid) && (voidable.ok
          ? <Button variant="danger" title="Void sale" onPress={() => { setNotice(null); setView('void'); }} />
          : !hasReturns && <Text style={s.hint}>{voidable.why}</Text>)}
      </ScrollView>
    </SafeAreaView>
  );
}

function useAfter() {
  const qc = useQueryClient();
  return () => { for (const k of AFTER) void qc.invalidateQueries({ queryKey: [k] }); };
}

function ReturnItems({ sale, returned, onBack, onReturned }: { sale: Sale; returned: Record<number, string>; onBack: () => void; onReturned: (r: SaleReturn) => void }) {
  const api = useApi();
  const after = useAfter();
  const [qty, setQty] = useState<Record<number, string>>({});
  const [cond, setCond] = useState<Record<number, (typeof CONDITIONS)[number]['id']>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => api.sales.createReturn(sale.id, {
      reason: reason.trim(), idempotency_key: key,
      items: sale.items.filter((i) => qty[i.id] && d(qty[i.id]!).gt(0)).map((i) => ({ sale_item_id: i.id, quantity: d(qty[i.id]!).toFixed(), item_condition: cond[i.id] ?? 'resellable' })),
    }),
    onSuccess: (r) => { after(); onReturned(r); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Return items" left={<Button small variant="ghost" title="Back" disabled={m.isPending} onPress={onBack} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
          <Text style={s.muted}>From sale #{sale.sale_number}. Enter how many of each item came back.</Text>
          {error && <Banner tone="danger">{error}</Banner>}
          {sale.items.filter((i) => leftToReturn(sale, returned, i.id).gt(0)).map((i) => (
            <Card key={i.id}>
              <Text style={[s.text, { fontWeight: '600' }]}>{i.product_name}{i.variant_name !== 'Default' ? ` ${i.variant_name}` : ''}</Text>
              <Field label={`Returned ${i.product_name}`} value={qty[i.id] ?? ''} onChangeText={(v) => setQty({ ...qty, [i.id]: v })} keyboardType="decimal-pad" placeholder="0"
                hint={`Up to ${formatQty(leftToReturn(sale, returned, i.id).toFixed())} (sold ${formatQty(i.quantity)})`} />
              <View style={[s.row, { flexWrap: 'wrap' }]} accessibilityRole="radiogroup" accessibilityLabel={`Condition of ${i.product_name}`}>
                {CONDITIONS.map((c) => <Button key={c.id} small title={c.title} pressed={(cond[i.id] ?? 'resellable') === c.id} onPress={() => setCond({ ...cond, [i.id]: c.id })} />)}
              </View>
            </Card>
          ))}
          <Field label="Reason" value={reason} onChangeText={setReason} placeholder="e.g. Wrong size, expired" />
          <Text style={s.hint}>Items back on the shelf go back into stock. You can pay the refund next.</Text>
          <Button variant="primary" title="Record return" loading={m.isPending} onPress={() => {
            const p = returnProblem(sale, returned, qty, reason);
            if (p) return setError(p);
            setError(null);
            m.mutate();
          }} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Pays back what a return is worth: cash from this phone's open register, or card / mobile money. */
function Refund({ sale, ret, due, onBack, onDone }: { sale: Sale; ret: SaleReturn; due: string; onBack: () => void; onDone: (message: string) => void }) {
  const api = useApi();
  const after = useAfter();
  const till = useTill();
  const moneyIn = useMoneyIn();
  const money = (v: string) => moneyIn(v, sale.currency_code);
  const [method, setMethod] = useState<PaymentMethod>(till.cashOpen ? 'cash' : 'card');
  const [amount, setAmount] = useState(due);
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const m = useMutation({
    mutationFn: () => api.sales.refundReturn(ret.id, {
      idempotency_key: key, payment_method: method, amount: d(amount).toFixed(),
      register_id: method === 'cash' ? till.register?.id ?? null : null, reference: reference.trim() || null,
    }),
    onSuccess: () => { after(); onDone(`Refunded ${money(d(amount).toFixed(2))} by ${payLabel(method).toLowerCase()}.`); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Refund" left={<Button small variant="ghost" title="Not now" onPress={onBack} />} />
      <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
        <Banner tone="success" testID="return-recorded">Return recorded. Refund due: {money(due)}.</Banner>
        {error && <Banner tone="danger">{error}</Banner>}
        <View style={[s.row, { flexWrap: 'wrap' }]} accessibilityRole="radiogroup" accessibilityLabel="Refund by">
          {METHODS.map((x) => <Button key={x} title={payLabel(x)} style={{ flexGrow: 1, flexBasis: '45%' }} pressed={method === x} onPress={() => setMethod(x)} />)}
        </View>
        {method === 'cash' && !till.cashOpen && <Banner tone="warn">Cash refunds come out of this phone’s register, and its shift is not open.</Banner>}
        <Field label="Refund amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
        {method !== 'cash' && <Field label="Reference" value={reference} onChangeText={setReference} placeholder="Optional" />}
        <Button variant="primary" title="Pay refund" loading={m.isPending} onPress={() => {
          if (!amount.trim() || !(d(amount).gt(0))) return setError('Enter the refund amount.');
          if (d(amount).gt(d(due))) return setError(`At most ${money(due)} can be refunded for this return.`);
          if (method === 'cash' && !till.cashOpen) return setError('Open the shift on this phone’s register to refund cash, or refund another way.');
          setError(null);
          m.mutate();
        }} />
      </ScrollView>
    </SafeAreaView>
  );
}

/** Cancels the whole sale: items back into stock, every payment refunded the way it came in. */
function VoidSale({ sale, onBack, onVoided }: { sale: Sale; onBack: () => void; onVoided: () => void }) {
  const api = useApi();
  const after = useAfter();
  const till = useTill();
  const moneyIn = useMoneyIn();
  const money = (v: string) => moneyIn(v, sale.currency_code);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(uuid);
  const hasCash = sale.payments.some((p) => p.payment_method === 'cash');
  const onAccount = d(sale.total_amount).minus(sale.payments.reduce((a, p) => a.plus(d(p.amount)), d(0)));
  const m = useMutation({
    mutationFn: () => api.sales.void(sale.id, {
      idempotency_key: key, reason: reason.trim(), register_id: hasCash ? till.register?.id ?? null : null,
      refunds: sale.payments.map((p) => ({ payment_method: p.payment_method as PaymentMethod, amount: d(p.amount).toFixed(), reference: p.reference })),
    }),
    onSuccess: () => { after(); onVoided(); },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={`Void sale #${sale.sale_number}`} left={<Button small variant="ghost" title="Back" disabled={m.isPending} onPress={onBack} />} />
      <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
        <Text style={s.text}>Voiding cancels the whole sale and puts the items back into stock.{sale.payments.length ? ' It refunds:' : ''}</Text>
        {sale.payments.map((p) => <Text key={p.id} style={s.text}>• {payLabel(p.payment_method)} {money(p.amount)}</Text>)}
        {onAccount.gt(0) && <Text style={s.text}>• {money(onAccount.toFixed())} on the customer’s account is cancelled</Text>}
        {error && <Banner tone="danger">{error}</Banner>}
        {hasCash && !till.cashOpen && <Banner tone="warn">The cash goes back from this phone’s register, and its shift is not open.</Banner>}
        <Field label="Reason" value={reason} onChangeText={setReason} placeholder="e.g. Rung up twice by mistake" />
        <Button variant="danger" title={sale.payments.length ? 'Void and refund' : 'Void'} loading={m.isPending} onPress={() => {
          if (!reason.trim()) return setError('Give a reason for voiding.');
          if (hasCash && !till.cashOpen) return setError('Open the shift on this phone’s register to give the cash back.');
          setError(null);
          m.mutate();
        }} />
      </ScrollView>
    </SafeAreaView>
  );
}
