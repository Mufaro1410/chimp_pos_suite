import { errorMessage, type Customer } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApi, useMoneyIn } from '../session';
import { Button, C, Header, s } from '../ui';

/** Choose who the sale is for: their name goes on the receipt, and credit customers can buy on account. */
export function CustomerPicker({ onPick, onBack }: { onPick: (c: Customer) => void; onBack: () => void }) {
  const api = useApi();
  const money = useMoneyIn();
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const q = useQuery({
    queryKey: ['customers', { search: term, active: true }],
    queryFn: ({ signal }) => api.customers.page({ search: term || undefined, active: true, pageSize: 30, signal }),
  });
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Choose customer" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <View style={{ padding: 12, backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border }}>
        <TextInput style={s.input} placeholder="Name, phone or email" placeholderTextColor={C.muted} accessibilityLabel="Find a customer"
          value={text} onChangeText={setText} autoCorrect={false} autoFocus />
      </View>
      <FlatList
        data={q.data?.items ?? []}
        keyExtractor={(c) => String(c.id)}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text style={[s.muted, { padding: 16 }]}>{q.isPending ? 'Searching…' : q.isError ? errorMessage(q.error) : 'No customers found. Add customers in the desktop app.'}</Text>}
        renderItem={({ item: c }) => (
          <Pressable accessibilityRole="button" accessibilityLabel={`Choose ${c.name}`} onPress={() => onPick(c)}
            style={({ pressed }) => [{ padding: 14, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: pressed ? C.primarySoft : C.surface, gap: 2 }]}>
            <Text style={[s.text, { fontWeight: '600' }]}>{c.name}</Text>
            <Text style={s.muted}>{[c.phone, c.email].filter(Boolean).join(' · ') || `Customer #${c.customer_number}`}{c.credit_enabled ? ` · credit up to ${money(c.credit_limit)}` : ''}</Text>
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}
