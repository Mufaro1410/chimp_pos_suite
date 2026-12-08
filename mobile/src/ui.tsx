/** The few building blocks every screen uses, in the desktop app's colours. */
import { type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, Appearance, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';

const LIGHT = {
  bg: '#f5f6f8', surface: '#ffffff', surface2: '#f0f2f5', border: '#dfe3e8', text: '#1a1d21', muted: '#667085',
  primary: '#1d6fdc', primaryText: '#ffffff', primarySoft: '#e6f0fd', chartSoft: '#9dbdf0',
  danger: '#c62828', dangerSoft: '#fdeaea', success: '#1b7f4b', successSoft: '#e4f5ec', warn: '#a15c00', warnSoft: '#fff3dc',
};
const DARK: typeof LIGHT = {
  // the desktop app's dark colours (desktop/src/styles.css)
  bg: '#0f1216', surface: '#171b21', surface2: '#1e242c', border: '#2a313b', text: '#e8ebef', muted: '#98a2b3',
  primary: '#4c9aff', primaryText: '#0b1220', primarySoft: '#14263d', chartSoft: '#2f4a74',
  danger: '#ff6b6b', dangerSoft: '#3a1b1b', success: '#46c17f', successSoft: '#16301f', warn: '#f0b45a', warnSoft: '#3a2c12',
};

/**
 * Light or dark, as the phone is set when ChimpPOS opens (app.json: userInterfaceStyle "automatic").
 * The styles below are made once, so a change of the phone's setting shows the next time the app opens.
 */
export const scheme: 'light' | 'dark' = Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
export const C = scheme === 'dark' ? DARK : LIGHT;

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ title, onPress, variant = 'secondary', disabled, loading, label, testID, small, style, pressed }: {
  title: string; onPress: () => void; variant?: Variant; disabled?: boolean; loading?: boolean;
  /** what a screen reader says (and what tests find it by), when the title alone is not enough */
  label?: string; testID?: string; small?: boolean; style?: StyleProp<ViewStyle>;
  /** a toggle button's state */
  pressed?: boolean;
}) {
  const off = disabled || loading;
  const v = pressed ? 'primary' : variant;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityState={{ disabled: !!off, selected: pressed }}
      aria-pressed={pressed}
      testID={testID}
      disabled={off}
      onPress={onPress}
      style={({ pressed: down }) => [s.btn, small && s.btnSmall, s[`btn_${v}`], off && s.btnOff, down && !off && s.btnDown, style]}
    >
      {loading ? <ActivityIndicator color={v === 'primary' || v === 'danger' ? C.primaryText : C.primary} /> : (
        <Text style={[s.btnText, small && s.btnTextSmall, s[`btnText_${v}`]]} numberOfLines={1}>{title}</Text>
      )}
    </Pressable>
  );
}

export function Field({ label, error, hint, onDark, ...input }: TextInputProps & { label: string; error?: string | null; hint?: string; onDark?: boolean }) {
  return (
    <View style={s.field}>
      <Text style={[s.label, onDark && { color: '#fff' }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={C.muted}
        autoCorrect={false}
        {...input}
        style={[s.input, error ? s.inputBad : null, input.style]}
      />
      {error ? <Text style={s.error}>{error}</Text> : hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Banner({ tone = 'info', children, testID }: { tone?: 'info' | 'danger' | 'success' | 'warn'; children: ReactNode; testID?: string }) {
  const bg = { info: C.primarySoft, danger: C.dangerSoft, success: C.successSoft, warn: C.warnSoft }[tone];
  const fg = { info: C.primary, danger: C.danger, success: C.success, warn: C.warn }[tone];
  return (
    <View style={[s.banner, { backgroundColor: bg }]} accessibilityRole={tone === 'danger' ? 'alert' : undefined} testID={testID}>
      <Text style={{ color: fg, fontSize: 14 }}>{children}</Text>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function Header({ title, left, right }: { title: string; left?: ReactNode; right?: ReactNode }) {
  return (
    <View style={s.header}>
      <View style={s.headerSide}>{left}</View>
      <Text style={s.headerTitle} accessibilityRole="header" numberOfLines={1}>{title}</Text>
      <View style={[s.headerSide, { alignItems: 'flex-end' }]}>{right}</View>
    </View>
  );
}

export function Loading({ text }: { text?: string }) {
  return (
    <View style={s.center}>
      <ActivityIndicator size="large" color={C.primary} />
      {text ? <Text style={[s.hint, { marginTop: 12 }]}>{text}</Text> : null}
    </View>
  );
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  pad: { padding: 16, gap: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  h1: { fontSize: 26, fontWeight: '700', color: C.text },
  h2: { fontSize: 18, fontWeight: '600', color: C.text },
  text: { fontSize: 15, color: C.text },
  muted: { fontSize: 14, color: C.muted },
  big: { fontSize: 32, fontWeight: '700', color: C.text },

  btn: { minHeight: 48, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  btnSmall: { minHeight: 36, paddingHorizontal: 12 },
  btn_primary: { backgroundColor: C.primary, borderColor: C.primary },
  btn_secondary: { backgroundColor: C.surface, borderColor: C.border },
  btn_ghost: { backgroundColor: 'transparent', borderColor: 'transparent' },
  btn_danger: { backgroundColor: C.danger, borderColor: C.danger },
  btnOff: { opacity: 0.45 },
  btnDown: { opacity: 0.75 },
  btnText: { fontSize: 16, fontWeight: '600' },
  btnTextSmall: { fontSize: 14 },
  btnText_primary: { color: C.primaryText },
  btnText_secondary: { color: C.text },
  btnText_ghost: { color: C.primary },
  btnText_danger: { color: C.primaryText },

  field: { gap: 4 },
  label: { fontSize: 14, fontWeight: '600', color: C.text },
  input: { minHeight: 48, borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, backgroundColor: C.surface, color: C.text },
  inputBad: { borderColor: C.danger },
  error: { fontSize: 13, color: C.danger },
  hint: { fontSize: 13, color: C.muted },

  banner: { padding: 12, borderRadius: 10 },
  card: { backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 14, gap: 8 },

  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, minHeight: 52, backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  headerSide: { width: 96 },
  headerTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '700', color: C.text },
});
