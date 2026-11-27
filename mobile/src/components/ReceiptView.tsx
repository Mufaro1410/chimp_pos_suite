import type { ReceiptBlock, ReceiptDoc } from '@chimppos/core';
import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { qrPath } from '../lib/receiptHtml';
import { C } from '../ui';

function Qr({ data, alt }: { data: string; alt: string }) {
  const { size, path } = useMemo(() => qrPath(data), [data]);
  return (
    <View style={{ alignItems: 'center', marginVertical: 6 }} accessibilityRole="image" accessibilityLabel={alt}>
      <Svg width={150} height={150} viewBox={`-2 -2 ${size + 4} ${size + 4}`}>
        <Rect x={-2} y={-2} width={size + 4} height={size + 4} fill="#fff" />
        <Path d={path} fill="#000" />
      </Svg>
    </View>
  );
}

function Block({ b }: { b: ReceiptBlock }) {
  switch (b.t) {
    case 'text':
      return <Text testID={b.testId} style={[r.t, b.align === 'center' && r.c, b.bold && r.b, b.big && r.big]}>{b.text}</Text>;
    case 'pair':
      return (
        <View style={r.pair}>
          <Text style={[r.t, r.left, b.bold && r.b, b.big && r.big]}>{b.left}</Text>
          <Text style={[r.t, r.right, b.bold && r.b, b.big && r.big]}>{b.right}</Text>
        </View>
      );
    case 'rule':
      return <View style={r.rule} />;
    case 'banner':
      return (
        <View style={r.banner}>
          {b.lines.map((l, i) => <Text key={i} style={[r.t, r.c, i === 0 && r.big]}>{l}</Text>)}
        </View>
      );
    case 'qr':
      return <Qr data={b.data} alt={b.alt} />;
  }
}

/** The receipt on screen, from the same description that is printed and shared. */
export function ReceiptView({ doc }: { doc: ReceiptDoc }) {
  return (
    <View style={r.paper} testID={doc.testId} accessibilityLabel="Receipt">
      {doc.blocks.map((b, i) => <Block key={i} b={b} />)}
    </View>
  );
}

const mono = { fontFamily: 'monospace' } as const;
const r = StyleSheet.create({
  paper: { backgroundColor: '#fff', borderWidth: 1, borderColor: C.border, borderRadius: 6, padding: 14, gap: 2 },
  t: { ...mono, fontSize: 13, color: '#000' },
  c: { textAlign: 'center' },
  b: { fontWeight: '700' },
  big: { fontSize: 16, fontWeight: '700' },
  pair: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  left: { flexShrink: 1 },
  right: { textAlign: 'right' },
  rule: { borderTopWidth: 1, borderStyle: 'dashed', borderColor: '#000', marginVertical: 6 },
  banner: { borderWidth: 2, borderColor: '#000', padding: 4, marginVertical: 6 },
});
