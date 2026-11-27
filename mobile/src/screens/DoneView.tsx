import { d, errorMessage, saleReceipt, type Sale } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { useState } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReceiptView } from '../components/ReceiptView';
import { receiptHtml } from '../lib/receiptHtml';
import { useApi, useAuth, useMoneyIn, useShop } from '../session';
import { Banner, Button, Header, Loading, s } from '../ui';

/**
 * expo-print on the web prints the whole page; print just the receipt from a hidden frame instead.
 */
function printHtmlOnWeb(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

async function printHtml(html: string) {
  if (Platform.OS === 'web') printHtmlOnWeb(html);
  else await Print.printAsync({ html });
}

export function DoneView({ sale, onNewSale }: { sale: Sale; onNewSale: () => void }) {
  const api = useApi();
  const { user } = useAuth();
  const shop = useShop();
  const moneyIn = useMoneyIn();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'print' | 'share' | null>(null);

  // The fiscal tax invoice is issued with the sale; a shop without a fiscal device has none.
  const fiscal = useQuery({
    queryKey: ['sale-fiscal', sale.id],
    queryFn: () => api.fiscal.forSale(sale.id),
    retry: 1,
  });
  const invoice = fiscal.data?.find((x) => x.source_type === 'sale') ?? null;
  const doc = saleReceipt({
    sale,
    shop: { name: shop?.name ?? '', currency: shop?.default_currency ?? 'USD', locale: shop?.locale?.replace('_', '-') },
    cashier: user?.name ?? null,
    fiscal: invoice,
  });
  const title = `Receipt ${sale.sale_number}`;
  const change = sale.payments.reduce((a, p) => a.plus(d(p.change_given)), d(0));

  async function print() {
    setBusy('print');
    setError(null);
    try {
      await printHtml(receiptHtml(doc, title));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  /** As a PDF through the phone's share sheet: WhatsApp, email, a Bluetooth printer's app, … */
  async function share() {
    setBusy('share');
    setError(null);
    try {
      if (Platform.OS === 'web' || !(await Sharing.isAvailableAsync())) {
        await printHtml(receiptHtml(doc, title));
        return;
      }
      const { uri } = await Print.printToFileAsync({ html: receiptHtml(doc, title), width: 300 });
      await Sharing.shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: title, UTI: 'com.adobe.pdf' });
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
        {fiscal.isPending ? <Loading /> : <ReceiptView doc={doc} />}
      </ScrollView>
      <View style={[s.row, { padding: 12 }]}>
        <Button title="Print" disabled={fiscal.isPending} loading={busy === 'print'} onPress={() => void print()} />
        <Button title="Share" label="Share receipt" disabled={fiscal.isPending} loading={busy === 'share'} onPress={() => void share()} />
        <Button style={{ flex: 1 }} variant="primary" title="New sale" onPress={onNewSale} />
      </View>
    </SafeAreaView>
  );
}
