/** Pieces the stock screens share: a quantity row and an inline product search. */
import { errorMessage } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { sellable, type Pick } from '../lib/cart';
import { useApi } from '../session';
import { Button, C, s } from '../ui';

/** A product line with a quantity box and − / + buttons. */
export function QtyRow({ name, sub, value, onChange, onStep, allowsDecimal, error, right, testID, label }: {
  name: string;
  sub?: ReactNode;
  value: string;
  onChange: (v: string) => void;
  onStep: (by: 1 | -1) => void;
  allowsDecimal: boolean;
  error?: string | null;
  right?: ReactNode;
  testID?: string;
  /** what the quantity is, for screen readers and tests ("Counted", "Received", …) */
  label: string;
}) {
  return (
    <View style={[st.row, error ? { borderColor: C.danger } : null]} testID={testID}>
      <View style={s.spread}>
        <Text style={[s.text, { flex: 1, fontWeight: '600' }]} numberOfLines={2}>{name}</Text>
        {right}
      </View>
      <View style={s.spread}>
        <View style={s.row}>
          <Button small title="−" label={`One less ${name}`} onPress={() => onStep(-1)} />
          <TextInput
            style={[s.input, st.qty, error ? s.inputBad : null]}
            value={value}
            onChangeText={onChange}
            keyboardType={allowsDecimal ? 'decimal-pad' : 'number-pad'}
            accessibilityLabel={`${label} ${name}`}
            selectTextOnFocus
          />
          <Button small title="+" label={`One more ${name}`} onPress={() => onStep(1)} />
        </View>
        {sub ? <Text style={[s.muted, { flexShrink: 1, textAlign: 'right' }]}>{sub}</Text> : null}
      </View>
      {error ? <Text style={s.error}>{error}</Text> : null}
    </View>
  );
}

/** Search box with a results list, for products without a barcode. */
export function ProductSearch({ onPick, placeholder = 'Search name or SKU', onScan }: { onPick: (p: Pick) => void; placeholder?: string; onScan?: () => void }) {
  const api = useApi();
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const q = useQuery({
    queryKey: ['stock-products', term],
    enabled: term.length > 0,
    queryFn: ({ signal }) => api.products.page({ search: term, pageSize: 20, signal }),
    staleTime: 30_000,
  });
  // only products whose stock is tracked can be counted, sent or looked up for stock
  const picks = sellable(q.data?.items ?? []).filter((x) => x.p.track_inventory);
  return (
    <View style={{ gap: 6 }}>
      <View style={s.row}>
        <TextInput
          style={[s.input, { flex: 1 }]}
          placeholder={placeholder}
          placeholderTextColor={C.muted}
          accessibilityLabel="Find a product"
          value={text}
          onChangeText={setText}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
        {onScan && <Button variant="primary" title="Scan" label="Scan barcodes" onPress={onScan} />}
      </View>
      {text.trim().length > 0 && (
        <View style={st.results}>
          {picks.length === 0 ? (
            <Text style={[s.muted, { padding: 12 }]}>{q.isFetching || term !== text.trim() ? 'Searching…' : q.isError ? errorMessage(q.error) : 'No matching products.'}</Text>
          ) : (
            picks.slice(0, 8).map((x) => (
              <Pressable
                key={x.v.id}
                style={({ pressed }) => [st.result, pressed && { backgroundColor: C.primarySoft }]}
                accessibilityRole="button"
                accessibilityLabel={`Choose ${x.p.name} ${x.v.name}`}
                onPress={() => { onPick(x); setText(''); setTerm(''); }}
              >
                <Text style={s.text} numberOfLines={1}>{x.p.name}</Text>
                <Text style={s.muted} numberOfLines={1}>{x.v.name}{x.v.sku ? ` · ${x.v.sku}` : ''}</Text>
              </Pressable>
            ))
          )}
        </View>
      )}
    </View>
  );
}

/** A row of choices (locations, …) as toggle buttons. */
export function Choice<T extends string | number>({ label, options, value, onChange }: { label: string; options: { id: T; name: string }[]; value: T | null; onChange: (v: T) => void }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.label}>{label}</Text>
      <View style={[s.row, { flexWrap: 'wrap' }]} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((o) => <Button key={String(o.id)} small title={o.name} pressed={value === o.id} onPress={() => onChange(o.id)} />)}
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  row: { backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 12, gap: 8 },
  qty: { width: 72, minHeight: 36, textAlign: 'center', paddingHorizontal: 4 },
  results: { backgroundColor: C.surface, borderRadius: 10, borderWidth: 1, borderColor: C.border, overflow: 'hidden' },
  result: { paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border },
});
