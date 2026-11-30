import { Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import type { Bar } from '../lib/owner';
import { C, s } from '../ui';

/** Daily sales as bars; today (the last bar) in the accent colour. */
export function TrendChart({ bars, money, height = 120 }: { bars: Bar[]; money: (v: number) => string; height?: number }) {
  const n = bars.length;
  const gap = n > 10 ? 2 : 6;
  const width = 300;
  const w = (width - gap * (n - 1)) / n;
  const best = bars.reduce((a, b) => (b.value > a.value ? b : a), bars[0] ?? { value: 0, label: '', day: '', height: 0 });
  return (
    <View accessibilityRole="image" accessibilityLabel={`Sales by day. Best day ${best.day}: ${money(best.value)}`} testID="trend-chart">
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {bars.map((b, i) => {
          const h = Math.max(b.value > 0 ? 3 : 1, b.height * (height - 4));
          return <Rect key={b.day} x={i * (w + gap)} y={height - h} width={w} height={h} rx={n > 10 ? 1 : 3} fill={i === n - 1 ? C.primary : C.chartSoft} />;
        })}
      </Svg>
      <View style={[s.row, { gap: 0, marginTop: 4 }]}>
        {bars.map((b, i) => (
          <Text key={b.day} style={{ flex: 1, textAlign: 'center', fontSize: 11, color: C.muted }} numberOfLines={1}>
            {n <= 7 || i % 5 === 0 || i === n - 1 ? b.label : ''}
          </Text>
        ))}
      </View>
    </View>
  );
}
