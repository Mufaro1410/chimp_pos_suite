/**
 * Checking goods in against a list (a purchase order, or a transfer on its way here): scan each item as
 * it is unpacked, or type the numbers, or mark everything as arrived. Shared by both screens.
 */
import { d, formatQty } from '@chimppos/core';
import { useRef, useState, type ReactNode } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { findByCode, pickName } from '../lib/lookup';
import { allArrived, receiveLineOk, receiveOne, receiveSummary, setReceived, stepReceived, type ReceiveLine } from '../lib/stock';
import { useApi } from '../session';
import { Banner, Button, C, Header, s } from '../ui';
import { Scanner } from './Scanner';
import { QtyRow } from './StockUi';

export function ReceiveList({ title, intro, lines, setLines, error, footer, submitTitle, busy, canSubmit, onSubmit, onBack }: {
  title: string;
  intro: ReactNode;
  lines: ReceiveLine[];
  setLines: (ls: ReceiveLine[]) => void;
  error: string | null;
  /** extra fields under the list (notes, …) */
  footer?: ReactNode;
  submitTitle: string;
  busy: boolean;
  /** false when nothing has arrived but something must (purchase orders) */
  canSubmit: (summary: ReturnType<typeof receiveSummary>) => boolean;
  onSubmit: () => void;
  onBack: () => void;
}) {
  const api = useApi();
  const [scanning, setScanning] = useState(false);
  const ref = useRef(lines);
  ref.current = lines;

  if (scanning) {
    return (
      <Scanner
        title={title}
        hint="Scan each item as you unpack it. Press Done when the delivery is checked."
        keepScanning
        repeatSameCode
        onClose={() => setScanning(false)}
        onCode={async (code) => {
          const found = await findByCode(api, code);
          if (!found.ok) return found;
          const r = receiveOne(ref.current, found.pick.v.id);
          if (!r.ok) {
            return { ok: false, message: r.reason === 'not_on_list' ? `${pickName(found.pick)} is not on this list.` : `All ${formatQty(r.line!.expected)} ${pickName(found.pick)} are already checked in.` };
          }
          ref.current = r.lines;
          setLines(r.lines);
          return { ok: true, message: `${r.line.name}: ${formatQty(r.line.received)} of ${formatQty(r.line.expected)}` };
        }}
      />
    );
  }

  const sum = receiveSummary(lines);
  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={title} left={<Button small variant="ghost" title="Back" disabled={busy} onPress={onBack} />} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          contentContainerStyle={[s.pad, { paddingBottom: 24 }]}
          data={lines}
          keyExtractor={(l) => String(l.itemId)}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={{ gap: 10 }}>
              {intro}
              {error && <Banner tone="danger" testID="receive-error">{error}</Banner>}
              <View style={s.row}>
                <Button style={{ flex: 1 }} variant="primary" title="Scan items" onPress={() => setScanning(true)} />
                <Button style={{ flex: 1 }} title="All arrived" onPress={() => setLines(allArrived(lines))} />
              </View>
            </View>
          }
          renderItem={({ item: l }) => {
            const full = receiveLineOk(l) && d(l.received).eq(d(l.expected));
            return (
              <QtyRow
                testID="receive-line"
                label="Received"
                name={l.name}
                value={l.received}
                allowsDecimal
                onChange={(q) => setLines(setReceived(lines, l.itemId, q))}
                onStep={(by) => setLines(stepReceived(lines, l.itemId, by))}
                sub={`of ${formatQty(l.expected)} ${l.unit}`}
                right={full ? <Text style={{ color: C.success, fontWeight: '700' }}>✓</Text> : undefined}
                error={receiveLineOk(l) ? null : `Enter 0 to ${formatQty(l.expected)}.`}
              />
            );
          }}
          ListFooterComponent={footer ? <View style={{ marginTop: 8 }}>{footer}</View> : undefined}
        />
        <View style={{ padding: 12, gap: 6, backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border }}>
          {sum.valid && sum.short > 0 && <Text style={[s.hint, { textAlign: 'center' }]} testID="receive-short">{sum.short} line{sum.short === 1 ? '' : 's'} short</Text>}
          <Button variant="primary" title={submitTitle} loading={busy} disabled={!sum.valid || !canSubmit(sum)} onPress={onSubmit} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
