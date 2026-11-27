import { errorMessage, formatDateTime, payLabel } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReceiptView } from '../../components/ReceiptView';
import { shareHtml } from '../../lib/print';
import { receiptHtml } from '../../lib/receiptHtml';
import { useSaleReceipt } from '../../lib/useReceipt';
import { useApi, useMoneyIn } from '../../session';
import { Banner, Button, Card, Header, Loading, s } from '../../ui';

/** One sale, as its receipt, with how it was paid; share it again if a customer asks. */
export function SaleDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const api = useApi();
  const money = useMoneyIn();
  const sale = useQuery({ queryKey: ['sales', id], queryFn: () => api.sales.get(id) });
  const { doc, loading } = useSaleReceipt(sale.data, null);
  const [error, setError] = useState<string | null>(null);
  const x = sale.data;
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={x ? `Sale #${x.sale_number}` : 'Sale'} left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      {sale.isError ? <View style={s.pad}><Banner tone="danger">{errorMessage(sale.error)}</Banner></View> : !x || loading || !doc ? <Loading /> : (
        <ScrollView contentContainerStyle={s.pad}>
          {x.status !== 'completed' && <Banner tone="warn">This sale is {x.status.replace('_', ' ')}.</Banner>}
          {error && <Banner tone="danger">{error}</Banner>}
          <Card>
            <View style={s.spread}><Text style={s.muted}>Completed</Text><Text style={s.text}>{formatDateTime(x.completed_at)}</Text></View>
            {x.payments.map((p) => (
              <View key={p.id} style={s.spread}>
                <Text style={s.muted}>{payLabel(p.payment_method)}{p.reference ? ` · ${p.reference}` : ''}</Text>
                <Text style={s.text}>{money(p.amount, x.currency_code)}</Text>
              </View>
            ))}
          </Card>
          <ReceiptView doc={doc} />
          <Button title="Share receipt" onPress={() => void shareHtml(receiptHtml(doc, `Receipt ${x.sale_number}`), `Receipt ${x.sale_number}`).catch((e) => setError(errorMessage(e)))} />
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
