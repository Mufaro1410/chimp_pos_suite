import { Pressable, StyleSheet, Text, View } from 'react-native';
import { C } from '../ui';

export type Tab = 'sell' | 'stock';

/** The bar at the bottom of the main screens. */
export function Tabs({ tabs, value, onChange }: { tabs: { id: Tab; title: string }[]; value: Tab; onChange: (t: Tab) => void }) {
  if (tabs.length < 2) return null;
  return (
    <View style={st.bar} accessibilityRole="tablist">
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <Pressable key={t.id} style={st.tab} accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on} accessibilityLabel={t.title} onPress={() => onChange(t.id)}>
            <View style={[st.dot, on && { backgroundColor: C.primary }]} />
            <Text style={[st.text, on && { color: C.primary, fontWeight: '700' }]}>{t.title}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const st = StyleSheet.create({
  bar: { flexDirection: 'row', backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 8, gap: 4, minHeight: 52 },
  dot: { width: 22, height: 4, borderRadius: 2, backgroundColor: 'transparent' },
  text: { fontSize: 14, color: C.muted },
});
