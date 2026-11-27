import { P, errorMessage, formatDateTime, type Sale } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlatList, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApi, useAuth, useMoneyIn } from '../session';
import { Banner, Button, C, Header, s } from '../ui';

/** Sales put aside (the customer went to fetch something): resume one, or throw it away. */
export function ParkedSales({ onResume, onBack }: { onResume: (s: Sale) => void; onBack: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const { can } = useAuth();
  const money = useMoneyIn();
  const q = useQuery({ queryKey: ['sales', 'drafts'], queryFn: () => api.sales.page({ status: 'draft', pageSize: 50 }), staleTime: 0 });
  const cancel = useMutation({
    mutationFn: (id: number) => api.sales.cancel(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['sales'] }),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Parked sales" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      {cancel.isError && <View style={s.pad}><Banner tone="danger">{errorMessage(cancel.error)}</Banner></View>}
      <FlatList
        contentContainerStyle={[s.pad, { flexGrow: 1 }]}
        data={q.data?.items ?? []}
        keyExtractor={(x) => String(x.id)}
        ListEmptyComponent={<View style={s.center}><Text style={s.muted}>{q.isPending ? 'Loading…' : q.isError ? errorMessage(q.error) : 'No parked sales.'}</Text></View>}
        renderItem={({ item: x }) => (
          <View style={{ backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 12, gap: 6 }} testID="parked-sale">
            <View style={s.spread}>
              <Text style={s.h2}>#{x.sale_number}{x.customer_id ? ' · customer' : ''}</Text>
              <Text style={[s.text, { fontWeight: '700' }]}>{money(x.total_amount, x.currency_code)}</Text>
            </View>
            <Text style={s.muted}>{x.items.length} line{x.items.length === 1 ? '' : 's'} · {formatDateTime(x.created_at)}</Text>
            <View style={s.row}>
              <Button small variant="primary" style={{ flex: 1 }} title="Resume" label={`Resume sale ${x.sale_number}`} onPress={() => onResume(x)} />
              {can(P.salesCancel) && <Button small title="Throw away" label={`Throw away sale ${x.sale_number}`} loading={cancel.isPending && cancel.variables === x.id} onPress={() => cancel.mutate(x.id)} />}
            </View>
          </View>
        )}
      />
    </SafeAreaView>
  );
}
