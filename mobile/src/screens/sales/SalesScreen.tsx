/**
 * The Sales tab: completed sales, newest first (voided ones drop off the list); tap one for its receipt,
 * returns and voids. People who can't see reports (cashiers) see only today's sales.
 */
import { P, errorMessage, formatDateTime, payLabel, type Sale } from '@chimppos/core';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { FlatList, Pressable, RefreshControl, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApi, useAuth, useMoneyIn, useOffline } from '../../session';
import { Banner, Button, C, Header, s } from '../../ui';
import { SaleDetail } from './SaleDetail';

const PAGE = 30;

export function SalesScreen({ tabs, onSettings, active }: { tabs: ReactNode; onSettings: () => void; active: boolean }) {
  const api = useApi();
  const money = useMoneyIn();
  const off = useOffline();
  const [open, setOpen] = useState<number | null>(null);
  const [find, setFind] = useState('');
  const { can } = useAuth();
  const todayOnly = !can(P.reportsView);
  const q = useInfiniteQuery({
    queryKey: ['sales', 'history', todayOnly ? 'today' : 'all'],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.sales.page({ status: 'completed', today: todayOnly, page: pageParam, pageSize: PAGE, signal }),
    getNextPageParam: (last, all) => (last.hasMore ? all.length : undefined),
  });
  useEffect(() => {
    if (active && !open) void q.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, open]);

  if (open !== null) return <SaleDetail id={open} onBack={() => setOpen(null)} />;

  const all: Sale[] = (q.data?.pages ?? []).flatMap((p) => p.items);
  const term = find.trim().replace(/^#/, '');
  const shown = term ? all.filter((x) => String(x.sale_number) === term || String(x.sale_number).startsWith(term)) : all;

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={todayOnly ? 'Today’s sales' : 'Sales'} left={<Button small variant="ghost" title="Settings" onPress={onSettings} />} />
      <View style={{ padding: 12, gap: 8, backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border }}>
        <TextInput style={s.input} placeholder="Sale number" placeholderTextColor={C.muted} accessibilityLabel="Find a sale" value={find} onChangeText={setFind} keyboardType="number-pad" />
        {!off.online && <Banner tone="warn">Offline: sales history needs a connection.</Banner>}
      </View>
      <FlatList
        style={{ flex: 1 }}
        data={shown}
        keyExtractor={(x) => String(x.id)}
        refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} />}
        onEndReached={() => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage(); }}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={<Text style={[s.muted, { padding: 16 }]}>{q.isPending ? 'Loading…' : q.isError ? errorMessage(q.error) : term ? `No sale #${term} among ${todayOnly ? 'today’s' : 'the recent'} sales.` : todayOnly ? 'No sales yet today.' : 'No sales yet.'}</Text>}
        ListFooterComponent={q.hasNextPage ? <Button variant="ghost" title={q.isFetchingNextPage ? 'Loading…' : 'Show more'} onPress={() => void q.fetchNextPage()} /> : undefined}
        renderItem={({ item: x }) => {
          return (
            <Pressable accessibilityRole="button" accessibilityLabel={`Sale ${x.sale_number}`} onPress={() => setOpen(x.id)}
              style={({ pressed }) => [{ padding: 14, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: pressed ? C.primarySoft : C.surface, gap: 2 }]}>
              <View style={s.spread}>
                <Text style={[s.text, { fontWeight: '600' }]}>#{x.sale_number}</Text>
                <Text style={[s.text, { fontWeight: '700' }]}>{money(x.total_amount, x.currency_code)}</Text>
              </View>
              <Text style={s.muted}>{formatDateTime(x.completed_at ?? x.created_at)} · {x.payments.map((p) => payLabel(p.payment_method)).join(', ') || 'On account'}</Text>
            </Pressable>
          );
        }}
      />
      {tabs}
    </SafeAreaView>
  );
}
