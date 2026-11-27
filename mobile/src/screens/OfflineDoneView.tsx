import { errorMessage, type ReceiptDoc } from '@chimppos/core';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReceiptView } from '../components/ReceiptView';
import { printHtml, shareHtml } from '../lib/print';
import { receiptHtml } from '../lib/receiptHtml';
import { Banner, Button, Header, s } from '../ui';

/** A sale made without a connection: saved on the phone, sent when the server can be reached. */
export function OfflineDoneView({ number, change, doc, onNewSale }: { number: string; change: string | null; doc: ReceiptDoc; onNewSale: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const title = `Receipt ${number}`;
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={`Sale ${number} saved`} />
      <ScrollView contentContainerStyle={s.pad}>
        {change && (
          <View style={{ alignItems: 'center', paddingVertical: 8 }}>
            <Text style={s.muted}>Change due</Text>
            <Text style={[s.big, { fontSize: 44 }]} testID="change-due">{change}</Text>
          </View>
        )}
        <Banner tone="warn" testID="offline-saved">Saved on this phone. It is sent to the server automatically when the connection is back.</Banner>
        {error && <Banner tone="danger">{error}</Banner>}
        <ReceiptView doc={doc} />
      </ScrollView>
      <View style={[s.row, { padding: 12 }]}>
        <Button title="Print" onPress={() => void printHtml(receiptHtml(doc, title)).catch((e) => setError(errorMessage(e)))} />
        <Button title="Share" label="Share receipt" onPress={() => void shareHtml(receiptHtml(doc, title), title).catch((e) => setError(errorMessage(e)))} />
        <Button style={{ flex: 1 }} variant="primary" title="New sale" onPress={onNewSale} />
      </View>
    </SafeAreaView>
  );
}
