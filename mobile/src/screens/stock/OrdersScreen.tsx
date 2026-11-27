/** Receive a supplier's delivery against its purchase order, into this location. */
import { errorMessage, formatDateTime, formatQty, uuid, type GoodsReceipt, type Location, type PurchaseOrder } from '@chimppos/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ReceiveList } from '../../components/ReceiveList';
import { orderReceiptItems, receiveLinesFromOrder, type ReceiveLine } from '../../lib/stock';
import { useApi } from '../../session';
import { Banner, Button, C, Field, Header, Loading, s } from '../../ui';

export function OrdersScreen({ location, onBack }: { location: Location; onBack: () => void }) {
  const api = useApi();
  const [open, setOpen] = useState<number | null>(null);
  const orders = useQuery({
    queryKey: ['receivable-orders'],
    queryFn: async () => (await Promise.all([api.purchases.page({ status: 'ordered', pageSize: 100 }), api.purchases.page({ status: 'partially_received', pageSize: 100 })]))
      .flatMap((p) => p.items)
      .sort((a, b) => a.order_number - b.order_number),
  });

  if (open !== null) return <ReceiveOrder id={open} location={location} onBack={() => setOpen(null)} />;

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Receive a delivery" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      {orders.isPending ? <Loading /> : orders.isError ? <View style={s.pad}><Banner tone="danger">{errorMessage(orders.error)}</Banner></View> : (
        <FlatList
          contentContainerStyle={[s.pad, { flexGrow: 1 }]}
          data={orders.data}
          keyExtractor={(o) => String(o.id)}
          ListHeaderComponent={<Text style={s.muted}>Orders waiting for delivery. Goods go into {location.name}.</Text>}
          ListEmptyComponent={<View style={s.center}><Text style={s.h2}>Nothing to receive</Text><Text style={[s.muted, { textAlign: 'center', marginTop: 6 }]}>Purchase orders placed on the desktop app appear here until they are delivered.</Text></View>}
          renderItem={({ item: o }) => <OrderRow order={o} onPress={() => setOpen(o.id)} />}
        />
      )}
    </SafeAreaView>
  );
}

function OrderRow({ order: o, onPress }: { order: PurchaseOrder; onPress: () => void }) {
  const lines = o.items.filter((i) => Number(i.outstanding_quantity) > 0).length;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`Order ${o.order_number} from ${o.supplier_name}`}
      style={({ pressed }) => [{ backgroundColor: pressed ? C.primarySoft : C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 14, gap: 4 }]}>
      <View style={s.spread}>
        <Text style={s.h2}>PO #{o.order_number} · {o.supplier_name}</Text>
        {o.status === 'partially_received' && <Text style={{ color: C.warn, fontSize: 12, fontWeight: '600' }}>PART RECEIVED</Text>}
      </View>
      <Text style={s.muted}>{lines} line{lines === 1 ? '' : 's'} to come · ordered {o.order_date}{o.expected_delivery_date ? ` · due ${o.expected_delivery_date}` : ''}</Text>
    </Pressable>
  );
}

function ReceiveOrder({ id, location, onBack }: { id: number; location: Location; onBack: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const po = useQuery({ queryKey: ['purchase', id], queryFn: () => api.purchases.get(id), staleTime: 0 });
  const [lines, setLines] = useState<ReceiveLine[] | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<GoodsReceipt | null>(null);
  // one key for this delivery: pressing again after a lost response can never receive it twice
  const [key] = useState(uuid);

  if (po.isPending) return <Loading />;
  if (po.isError) return <SafeAreaView style={s.screen}><View style={s.pad}><Banner tone="danger">{errorMessage(po.error)}</Banner><Button title="Back" onPress={onBack} /></View></SafeAreaView>;
  const current = lines ?? receiveLinesFromOrder(po.data);

  if (done) {
    return (
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        <Header title="Delivery received" />
        <View style={s.pad}>
          <Banner tone="success" testID="receipt-done">
            Received into {location.name}: {done.items.map((i) => `${formatQty(i.quantity_received)} ${current.find((l) => l.itemId === i.purchase_order_item_id)?.name ?? ''}`).join(', ')}.
          </Banner>
          <Text style={s.muted}>PO #{po.data.order_number} · {formatDateTime(done.received_at)}</Text>
          <Button variant="primary" title="Done" onPress={onBack} />
        </View>
      </SafeAreaView>
    );
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.purchases.receive(id, { location_id: location.id, idempotency_key: key, notes: notes.trim() || null, items: orderReceiptItems(current) });
      for (const k of ['receivable-orders', 'purchase', 'purchases', 'stock', 'movements', 'dashboard', 'report', 'alerts']) void qc.invalidateQueries({ queryKey: [k] });
      setDone(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ReceiveList
      title={`PO #${po.data.order_number}`}
      intro={<Text style={s.muted}>{po.data.supplier_name} · into {location.name}</Text>}
      lines={current}
      setLines={setLines}
      error={error}
      busy={busy}
      submitTitle="Receive delivery"
      canSubmit={(sum) => sum.any}
      onSubmit={() => void submit()}
      onBack={onBack}
      footer={<Field label="Notes" value={notes} onChangeText={setNotes} placeholder="e.g. Delivery note 4471, one box damaged" />}
    />
  );
}
