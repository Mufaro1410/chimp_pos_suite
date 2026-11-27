import { d, errorMessage, formatQty } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Scanner } from '../../components/Scanner';
import { ProductSearch } from '../../components/StockUi';
import type { Pick } from '../../lib/cart';
import { findByCode, pickName } from '../../lib/lookup';
import { useApi, useMoneyIn } from '../../session';
import { Banner, Button, Card, Header, Loading, s } from '../../ui';

/** Scan anything on the shelf: its price, codes and stock at every location. */
export function LookupScreen({ onBack }: { onBack: () => void }) {
  const api = useApi();
  const money = useMoneyIn();
  const [pick, setPick] = useState<Pick | null>(null);
  const [scanning, setScanning] = useState(false);
  const stock = useQuery({
    queryKey: ['stock', 'lookup', pick?.v.id],
    enabled: !!pick,
    queryFn: () => api.inventory.stockPage({ variantId: pick!.v.id, pageSize: 100 }),
  });

  if (scanning) {
    return (
      <Scanner
        title="Look up an item"
        hint="Point the camera at a barcode."
        onClose={() => setScanning(false)}
        onCode={async (code) => {
          const r = await findByCode(api, code);
          if (r.ok) setPick(r.pick);
          return r.ok ? { ok: true, message: pickName(r.pick) } : r;
        }}
      />
    );
  }

  const rows = stock.data?.items ?? [];
  const total = rows.reduce((a, r) => a.plus(d(r.quantity_on_hand)), d(0));
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Look up an item" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
        <ProductSearch onPick={setPick} onScan={() => setScanning(true)} />
        {!pick ? (
          <Text style={[s.muted, { textAlign: 'center', marginTop: 24 }]}>Scan a barcode or search for a product.</Text>
        ) : (
          <Card>
            <Text style={s.h2} testID="lookup-name">{pickName(pick)}</Text>
            <View style={s.spread}><Text style={s.muted}>Price</Text><Text style={[s.text, { fontWeight: '700' }]} testID="lookup-price">{money(pick.v.selling_price)}</Text></View>
            {pick.v.sku ? <View style={s.spread}><Text style={s.muted}>SKU</Text><Text style={s.text}>{pick.v.sku}</Text></View> : null}
            {pick.v.barcode ? <View style={s.spread}><Text style={s.muted}>Barcode</Text><Text style={s.text}>{pick.v.barcode}</Text></View> : null}
            {!pick.p.track_inventory ? (
              <Banner tone="info">Stock is not tracked for this product.</Banner>
            ) : stock.isPending ? <Loading /> : stock.isError ? <Banner tone="danger">{errorMessage(stock.error)}</Banner> : (
              <View style={{ gap: 6, marginTop: 6 }} testID="lookup-stock">
                <Text style={s.label}>In stock</Text>
                {rows.length === 0 && <Text style={s.muted}>None anywhere.</Text>}
                {rows.map((r) => (
                  <View key={r.location_id} style={s.spread}>
                    <Text style={s.text}>{r.location_name}</Text>
                    <Text style={[s.text, { fontWeight: '600' }]}>{formatQty(r.quantity_on_hand)} {r.unit_code}{d(r.reserved_quantity).gt(0) ? ` (${formatQty(r.reserved_quantity)} reserved)` : ''}</Text>
                  </View>
                ))}
                {rows.length > 1 && <View style={s.spread}><Text style={s.muted}>All locations</Text><Text style={s.text}>{formatQty(total.toFixed())} {rows[0]!.unit_code}</Text></View>}
              </View>
            )}
          </Card>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
