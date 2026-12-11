import { addCustomerAtTill, canAddCustomerAtTill, errorMessage, type Customer } from '@chimppos/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApi, useAuth, useMoneyIn } from '../session';
import { Button, C, Header, s } from '../ui';

/** Choose who the sale is for: their name goes on the receipt, and credit customers can buy on account. */
export function CustomerPicker({ onPick, onBack }: { onPick: (c: Customer) => void; onBack: () => void }) {
  const api = useApi();
  const money = useMoneyIn();
  const { user, can } = useAuth();
  const mayAdd = canAddCustomerAtTill(user, can);
  const [adding, setAdding] = useState(false);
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
  if (adding) return <NewCustomer start={text.trim()} onAdded={onPick} onBack={() => setAdding(false)} />;
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Choose customer" left={<Button small variant="ghost" title="Back" onPress={onBack} />}
        right={mayAdd ? <Button small title="New customer" onPress={() => setAdding(true)} /> : undefined} />
      <View style={{ padding: 12, backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border }}>
        <TextInput style={s.input} placeholder="Name, phone or email" placeholderTextColor={C.muted} accessibilityLabel="Find a customer"
          value={text} onChangeText={setText} autoCorrect={false} autoFocus />
      </View>
      <FlatList
        data={q.data?.items ?? []}
        keyExtractor={(c) => String(c.id)}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text style={[s.muted, { padding: 16 }]}>{q.isPending ? 'Searching…' : q.isError ? errorMessage(q.error) : (mayAdd ? 'No customers found. Tap New to add them.' : 'No customers found. Ask a manager to add the customer.')}</Text>}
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

/** Add a customer at the till: name, phone and (for VAT-registered businesses) TIN. */
function NewCustomer({ start, onAdded, onBack }: { start: string; onAdded: (c: Customer) => void; onBack: () => void }) {
  const api = useApi();
  const { can } = useAuth();
  const qc = useQueryClient();
  const digits = /\d/.test(start);
  const [name, setName] = useState(digits ? '' : start);
  const [phone, setPhone] = useState(digits ? start : '');
  const [tin, setTin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => addCustomerAtTill(api, can, { name, phone, tax_number: tin }),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: ['customers'] }); onAdded(c); },
    onError: (e) => setError(errorMessage(e)),
  });
  function save() {
    setError(null);
    if (name.trim().length < 2) return setError('Enter the customer’s name.');
    if (tin.trim() && !/^\d{10}$/.test(tin.trim())) return setError('A TIN has 10 digits.');
    add.mutate();
  }
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="New customer" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <View style={{ padding: 16, gap: 12 }}>
        {error && <Text style={{ color: C.danger }} accessibilityRole="alert">{error}</Text>}
        <View style={{ gap: 4 }}>
          <Text style={s.label}>Name</Text>
          <TextInput style={s.input} value={name} onChangeText={setName} accessibilityLabel="Name" autoFocus placeholderTextColor={C.muted} />
        </View>
        <View style={{ gap: 4 }}>
          <Text style={s.label}>Phone (optional)</Text>
          <TextInput style={s.input} value={phone} onChangeText={setPhone} accessibilityLabel="Phone" keyboardType="phone-pad" placeholderTextColor={C.muted} />
        </View>
        <View style={{ gap: 4 }}>
          <Text style={s.label}>TIN (VAT-registered businesses only)</Text>
          <TextInput style={s.input} value={tin} onChangeText={setTin} accessibilityLabel="TIN" keyboardType="number-pad" placeholderTextColor={C.muted} />
        </View>
        <Button title={add.isPending ? 'Adding…' : 'Add and choose'} onPress={save} disabled={add.isPending} />
      </View>
    </SafeAreaView>
  );
}
