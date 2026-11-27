import { d, errorMessage, type Sale } from '@chimppos/core';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReceiptView } from '../components/ReceiptView';
import { shareHtml } from '../lib/print';
import { receiptHtml } from '../lib/receiptHtml';
import { useSaleReceipt } from '../lib/useReceipt';
import { afterSale, loadPrinter, printReceipt } from '../printer';
import { useAuth, useMoneyIn } from '../session';
import { Banner, Button, Header, Loading, s } from '../ui';

export function DoneView({ sale, customerName = null, onNewSale }: { sale: Sale; customerName?: string | null; onNewSale: () => void }) {
  const { user } = useAuth();
  const moneyIn = useMoneyIn();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'print' | 'share' | null>(null);

  // The fiscal tax invoice is issued with the sale; a shop without a fiscal device has none.
  const { doc: built, invoice, loading } = useSaleReceipt(sale, user?.name ?? null, customerName);
  const doc = built!;
  const title = `Receipt ${sale.sale_number}`;
  const change = sale.payments.reduce((a, p) => a.plus(d(p.change_given)), d(0));
  const handled = useRef(false);

  // the receipt prints (and the drawer opens) by itself on a Bluetooth printer set up for it
  useEffect(() => {
    if (loading || handled.current) return;
    handled.current = true;
    void loadPrinter().then((cfg) => {
      const job = afterSale(cfg, doc, sale.payments.some((p) => p.payment_method === 'cash'));
      if (!job) return;
      setBusy('print');
      job.catch((e) => setError(errorMessage(e))).finally(() => setBusy(null));
    });
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps

  async function print() {
    setBusy('print');
    setError(null);
    try {
      await printReceipt(doc, title);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function share() {
    setBusy('share');
    setError(null);
    try {
      await shareHtml(receiptHtml(doc, title), title);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={`Sale #${sale.sale_number} complete`} />
      <ScrollView contentContainerStyle={s.pad}>
        {change.gt(0) && (
          <View style={{ alignItems: 'center', paddingVertical: 8 }}>
            <Text style={s.muted}>Change due</Text>
            <Text style={[s.big, { fontSize: 44 }]} testID="change-due">{moneyIn(change.toFixed(), sale.currency_code)}</Text>
          </View>
        )}
        {error && <Banner tone="danger">{error}</Banner>}
        {invoice?.status === 'pending' && invoice.error_message && (
          <Banner tone="info">The receipt is signed but not yet accepted by the fiscal server ({invoice.error_message}). It is sent again automatically.</Banner>
        )}
        {loading ? <Loading /> : <ReceiptView doc={doc} />}
      </ScrollView>
      <View style={[s.row, { padding: 12 }]}>
        <Button title="Print" disabled={loading} loading={busy === 'print'} onPress={() => void print()} />
        <Button title="Share" label="Share receipt" disabled={loading} loading={busy === 'share'} onPress={() => void share()} />
        <Button style={{ flex: 1 }} variant="primary" title="New sale" onPress={onNewSale} />
      </View>
    </SafeAreaView>
  );
}
