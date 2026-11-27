/** The Stock tab: look up an item, count stock, receive deliveries, move stock between locations. */
import { P } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Choice } from '../../components/StockUi';
import { useTill } from '../../lib/till';
import { useApi, useAuth, useOffline } from '../../session';
import { Banner, Button, C, Header, s } from '../../ui';
import { CountScreen } from './CountScreen';
import { LookupScreen } from './LookupScreen';
import { OrdersScreen } from './OrdersScreen';
import { TransfersScreen } from './TransfersScreen';

type Route = 'home' | 'lookup' | 'count' | 'orders' | 'transfers';

export function StockScreen({ tabs, onSettings, active }: { tabs: ReactNode; onSettings: () => void; /** the tab is on screen */ active: boolean }) {
  const api = useApi();
  const { can } = useAuth();
  const till = useTill();
  const off = useOffline();
  const [route, setRoute] = useState<Route>('home');
  const [chosen, setChosen] = useState<number | null>(null);
  const locations = till.locationList.filter((l) => l.is_active);
  const locationId = chosen ?? till.locationId;
  const location = locations.find((l) => l.id === locationId) ?? null;

  // what is waiting here: deliveries to receive and transfers on their way in
  const orders = useQuery({
    queryKey: ['receivable-orders'],
    enabled: can(P.purchasesView) && can(P.purchasesReceive),
    queryFn: async () => (await Promise.all([api.purchases.page({ status: 'ordered', pageSize: 100 }), api.purchases.page({ status: 'partially_received', pageSize: 100 })])).flatMap((p) => p.items),
  });
  const incoming = useQuery({
    queryKey: ['incoming-transfers', locationId],
    enabled: !!locationId,
    queryFn: () => api.inventory.transfers({ status: 'in_transit', locationId: locationId!, limit: 100 }),
  });
  const arriving = (incoming.data ?? []).filter((t) => t.to_location_id === locationId).length;

  // The tab stays mounted while hidden: bring the home screen up to date whenever it comes back into view
  // (a delivery or a transfer may have been entered on the desktop meanwhile).
  const home = active && route === 'home';
  useEffect(() => {
    if (!home) return;
    void till.locations.refetch();
    if (orders.isEnabled) void orders.refetch();
    if (incoming.isEnabled) void incoming.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home]);

  const back = () => setRoute('home');
  if (location && route === 'lookup') return <LookupScreen onBack={back} />;
  if (location && route === 'count') return <CountScreen location={location} onBack={back} />;
  if (location && route === 'orders') return <OrdersScreen location={location} onBack={back} />;
  if (location && route === 'transfers') return <TransfersScreen location={location} locations={locations} onBack={back} />;

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Stock" left={<Button small variant="ghost" title="Settings" onPress={onSettings} />} />
      <ScrollView contentContainerStyle={s.pad}>
        {!off.online && <Banner tone="warn" testID="stock-offline">Offline: stock work needs a connection. Selling still works.</Banner>}
        {locations.length > 1 ? (
          <Choice label="Working at" options={locations.map((l) => ({ id: l.id, name: l.name }))} value={locationId} onChange={setChosen} />
        ) : (
          <Text style={s.muted}>{location ? `Working at ${location.name}` : 'No stock location is set up.'}</Text>
        )}
        <Tile title="Look up an item" text="Scan a barcode to see its price and stock everywhere." onPress={() => setRoute('lookup')} />
        {can(P.inventoryAdjust) && <Tile title="Count stock" text="Scan the shelves and post what you counted." onPress={() => setRoute('count')} />}
        {can(P.purchasesView) && can(P.purchasesReceive) && (
          <Tile title="Receive a delivery" text="Check a supplier’s delivery against the order." badge={orders.data?.length || null} onPress={() => setRoute('orders')} />
        )}
        {(can(P.inventoryTransfer) || can(P.inventoryReceive)) && locations.length > 1 && (
          <Tile title="Transfers" text="Send stock to another location, or receive what is on its way here." badge={arriving || null} onPress={() => setRoute('transfers')} />
        )}
      </ScrollView>
      {tabs}
    </SafeAreaView>
  );
}

function Tile({ title, text, badge, onPress }: { title: string; text: string; badge?: number | null; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      style={({ pressed }) => [st.tile, pressed && { backgroundColor: C.primarySoft }]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.h2}>{title}</Text>
        <Text style={s.muted}>{text}</Text>
      </View>
      {badge ? <Text style={st.badge} accessibilityLabel={`${badge} waiting`}>{badge}</Text> : null}
      <Text style={[s.h2, { color: C.muted }]}>›</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  tile: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 16 },
  badge: { minWidth: 26, textAlign: 'center', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: C.primary, color: C.primaryText, fontWeight: '700', overflow: 'hidden' },
});
