/**
 * The owner's overview: how trading is going (today, 7 or 30 days), which tills are open, what needs
 * attention, and the latest sales. Pull down to refresh; it also refreshes itself every 5 minutes.
 */
import { TIMING, d, errorMessage, formatDateTime, payLabel, type Numeric } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TrendChart } from '../../components/TrendChart';
import { PERIODS, alertList, bars, change, previousRange, range, type Alert, type Period } from '../../lib/owner';
import { useTill } from '../../lib/till';
import { useApi, useMoneyIn, useOffline, useShop } from '../../session';
import { Banner, Button, C, Card, Header, Loading, s } from '../../ui';
import { SaleDetail } from '../sales/SaleDetail';

// pull to refresh and coming back to the tab still refresh at once

export function OverviewScreen({ tabs, onSettings, active, onUrgent }: {
  tabs: ReactNode;
  onSettings: () => void;
  active: boolean;
  /** how many alerts need doing something about (for the tab badge) */
  onUrgent: (n: number) => void;
}) {
  const api = useApi();
  const shop = useShop();
  const moneyIn = useMoneyIn();
  const off = useOffline();
  const [period, setPeriod] = useState<Period>('today');
  const [openSale, setOpenSale] = useState<number | null>(null);
  const live = { refetchInterval: active ? TIMING.overview : (false as const) };
  // Branch: this phone's branch (its register's) to start with, when the shop has more than one
  const till = useTill();
  const branches = till.locationList.filter((l) => l.is_active);
  const [choice, setChoice] = useState<'auto' | 'all' | number>('auto');
  const branch: number | undefined = branches.length < 2 ? undefined
    : choice === 'auto' ? till.register?.location_id ?? undefined : choice === 'all' ? undefined : choice;
  const b = branch === undefined ? {} : { location_id: branch };

  const dash = useQuery({ queryKey: ['dashboard', branch], queryFn: () => api.reports.dashboard(b), ...live });
  const today = dash.data?.date;
  const r = today ? range(period, today) : null;
  const prev = today ? previousRange(period, today) : null;
  const trendRange = today ? range(period === 'month' ? 'month' : 'week', today) : null;
  const enabled = !!today;

  const summary = useQuery({ queryKey: ['report', 'owner-summary', r, branch], enabled, queryFn: () => api.reports.salesSummary({ ...r!, interval: 'day', ...b }), ...live });
  const before = useQuery({ queryKey: ['report', 'owner-previous', prev, branch], enabled, queryFn: () => api.reports.salesSummary({ ...prev!, interval: 'day', ...b }) });
  const trend = useQuery({ queryKey: ['report', 'owner-trend', trendRange, branch], enabled, queryFn: () => api.reports.salesSummary({ ...trendRange!, interval: 'day', ...b }), ...live });
  const profit = useQuery({ queryKey: ['report', 'owner-profit', r, branch], enabled, queryFn: () => api.reports.get('sales/gross-profit', { ...r!, limit: 1, ...b }), ...live });
  const best = useQuery({ queryKey: ['report', 'owner-best', r, branch], enabled, queryFn: () => api.reports.get('sales/by-product', { ...r!, limit: 5, ...b }), ...live });
  const methods = useQuery({ queryKey: ['report', 'owner-methods', r, branch], enabled, queryFn: () => api.reports.get('sales/by-payment-method', { ...r!, ...b }), ...live });
  const tills = useQuery({ queryKey: ['report', 'owner-tills', branch], queryFn: () => api.reports.get('cash/sessions', { status: 'open', limit: 20, ...b }), ...live });
  const alertsQ = useQuery({ queryKey: ['alerts', branch], queryFn: () => api.reports.alerts(b), ...live });

  const money = (v: Numeric, cur?: string) => moneyIn(v, cur ?? dash.data?.currency_code);
  const alerts = alertsQ.data ? alertList(alertsQ.data, money, formatDateTime) : [];
  const urgent = alerts.filter((a) => a.tone !== 'info').length;
  useEffect(() => onUrgent(urgent), [urgent, onUrgent]);

  const all = [dash, summary, before, trend, profit, best, methods, tills, alertsQ];
  // back on screen: bring everything up to date at once
  useEffect(() => {
    if (active) for (const q of all) if (q.isEnabled) void q.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  const refreshing = all.some((q) => q.isRefetching && !q.isPending);
  const failed = all.find((q) => q.isError);

  if (openSale !== null) return <SaleDetail id={openSale} onBack={() => setOpenSale(null)} />;

  const sales = summary.data;
  const delta = sales && before.data ? change(sales.net_sales, before.data.net_sales) : null;
  const gp = profit.data as { gross_profit?: string; margin_percent?: string | null; lines_without_cost?: number } | undefined;
  const top = (best.data?.items ?? []) as { product_name: string; variant_name: string; quantity_sold: string; net_sales: string; variant_id: number }[];
  // payment methods per currency, in the shop's currency (amount) and the money taken (amount_in_currency)
  const pm = (methods.data?.items ?? []) as { payment_method: string; currency_code: string; amount: string; amount_in_currency: string; payments: number }[];
  const openTills = ((tills.data?.items ?? []) as { id: number; status: string; register_code: string; register_name: string; opened_at: string; calculated_expected_cash: string; currency_code: string }[]).filter((x) => x.status === 'open');
  const compareWord = period === 'today' ? 'yesterday' : `the ${period === 'week' ? '7' : '30'} days before`;

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title={shop?.name ?? 'Overview'} left={<Button small variant="ghost" title="Settings" onPress={onSettings} />} />
      {!dash.data && dash.isPending ? (off.online ? <Loading /> : <View style={s.pad}><Banner tone="warn">Offline: the overview needs a connection.</Banner></View>) : (
        <ScrollView
          contentContainerStyle={s.pad}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { for (const q of all) void q.refetch(); }} />}
        >
          {!off.online ? <Banner tone="warn" testID="overview-offline">Offline: these figures are from {dash.dataUpdatedAt ? new Date(dash.dataUpdatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : 'earlier'} and update when the connection is back.</Banner>
            : failed && <Banner tone="danger">{errorMessage(failed.error)}</Banner>}
          {branches.length > 1 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel="Branch" testID="overview-branches">
              <Button small title="All branches" pressed={branch === undefined} onPress={() => setChoice('all')} />
              {branches.map((l) => <Button key={l.id} small title={l.name} pressed={branch === l.id} onPress={() => setChoice(l.id)} />)}
            </ScrollView>
          )}
          <View style={s.row} accessibilityRole="radiogroup" accessibilityLabel="Period">
            {PERIODS.map((p) => <Button key={p.id} small style={{ flex: 1 }} title={p.title} pressed={period === p.id} onPress={() => setPeriod(p.id)} />)}
          </View>

          <Card>
            <Text style={s.muted}>Sales{period === 'today' ? ' today' : ''}</Text>
            <View style={[s.spread, { alignItems: 'flex-end' }]}>
              <Text style={s.big} testID="owner-sales">{sales ? money(sales.net_sales) : '…'}</Text>
              {delta !== null && (
                <Text style={{ color: delta >= 0 ? C.success : C.danger, fontWeight: '700', marginBottom: 6 }} testID="owner-change"
                  accessibilityLabel={`${Math.abs(delta)} percent ${delta >= 0 ? 'up' : 'down'} on ${compareWord}`}>
                  {delta >= 0 ? '▲' : '▼'} {Math.abs(delta)}%
                </Text>
              )}
            </View>
            {sales && (
              <Text style={s.muted} testID="owner-sales-detail">
                {sales.transaction_count} sale{sales.transaction_count === 1 ? '' : 's'} · average {money(d(sales.average_transaction_value).toFixed(2))}
                {d(sales.returns).gt(0) ? ` · returns ${money(sales.returns)}` : ''}
              </Text>
            )}
            {delta !== null && <Text style={s.hint}>Compared with {compareWord}</Text>}
            {gp?.gross_profit !== undefined && (
              <View style={[s.spread, { marginTop: 6 }]}>
                <Text style={s.text}>Gross profit</Text>
                <Text style={[s.text, { fontWeight: '700' }]} testID="owner-profit">{money(d(gp.gross_profit).toFixed(2))}{gp.margin_percent ? ` · ${gp.margin_percent}%` : ''}</Text>
              </View>
            )}
            {!!gp?.lines_without_cost && <Text style={s.hint}>Some products have no cost price, so profit is understated.</Text>}
          </Card>

          {trend.data && trendRange && (
            <Card>
              <Text style={s.h2}>{period === 'month' ? 'Last 30 days' : 'Last 7 days'}</Text>
              <TrendChart bars={bars(trend.data.breakdown, trendRange.from, trendRange.to)} money={(v) => money(v.toFixed(2))} />
            </Card>
          )}

          <Section title={alerts.length ? 'Needs attention' : 'All clear'} testID="owner-alerts">
            {alertsQ.isPending ? <Loading /> : alerts.length === 0 ? (
              <Text style={s.muted}>No low stock, till shortfalls, voids or other problems.</Text>
            ) : alerts.map((a) => <AlertRow key={a.key} alert={a} />)}
          </Section>

          {pm.length > 0 && (
            <Section title="How customers paid">
              {pm.map((m) => (
                <View key={`${m.payment_method}-${m.currency_code}`} style={s.spread}>
                  <Text style={s.text}>{payLabel(m.payment_method)}{m.currency_code !== dash.data?.currency_code ? ` (${m.currency_code})` : ''}</Text>
                  <Text style={s.text}>{money(m.amount_in_currency, m.currency_code)}</Text>
                </View>
              ))}
            </Section>
          )}

          {top.length > 0 && (
            <Section title="Best sellers" testID="owner-best">
              {top.map((t, i) => (
                <View key={t.variant_id} style={s.spread}>
                  <Text style={[s.text, { flex: 1 }]} numberOfLines={1}>{i + 1}. {t.product_name}{t.variant_name !== 'Default' ? ` ${t.variant_name}` : ''}</Text>
                  <Text style={s.muted}>{d(t.quantity_sold).toFixed()} · </Text>
                  <Text style={s.text}>{money(t.net_sales)}</Text>
                </View>
              ))}
            </Section>
          )}

          <Section title="Tills" testID="owner-tills">
            {(dash.data?.cash_registers ?? []).filter((t) => t.is_active).map((t) => {
              const open = openTills.find((x) => x.register_code === t.code);
              return (
                <View key={t.register_id} style={s.spread}>
                  <Text style={s.text}>{t.name}</Text>
                  <Text style={[s.text, { color: open ? C.success : C.muted }]}>
                    {open ? `Open · ${money(open.calculated_expected_cash)} in the drawer` : 'Closed'}
                  </Text>
                </View>
              );
            })}
            {(dash.data?.cash_registers ?? []).length === 0 && <Text style={s.muted}>No cash registers yet.</Text>}
          </Section>

          <Section title="Latest sales" testID="owner-recent">
            {(dash.data?.recent_sales ?? []).length === 0 && <Text style={s.muted}>No sales yet.</Text>}
            {(dash.data?.recent_sales ?? []).map((x) => (
              <Pressable key={x.id} accessibilityRole="button" accessibilityLabel={`Sale ${x.sale_number}`} onPress={() => setOpenSale(x.id)}
                style={({ pressed }) => [s.spread, { paddingVertical: 6 }, pressed && { backgroundColor: C.primarySoft }]}>
                <Text style={s.text}>#{x.sale_number} · {formatDateTime(x.completed_at)}</Text>
                <Text style={[s.text, { fontWeight: '600' }]}>{money(x.total_amount, x.currency_code)} ›</Text>
              </Pressable>
            ))}
          </Section>
          <Text style={[s.hint, { textAlign: 'center' }]}>Updated {dash.dataUpdatedAt ? new Date(dash.dataUpdatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—'} · pull down to refresh</Text>
        </ScrollView>
      )}
      {tabs}
    </SafeAreaView>
  );
}

function Section({ title, children, testID }: { title: string; children: ReactNode; testID?: string }) {
  return (
    <Card>
      <Text style={s.h2} accessibilityRole="header">{title}</Text>
      <View style={{ gap: 6 }} testID={testID}>{children}</View>
    </Card>
  );
}

function AlertRow({ alert: a }: { alert: Alert }) {
  const [open, setOpen] = useState(false);
  const color = a.tone === 'danger' ? C.danger : a.tone === 'warn' ? C.warn : C.primary;
  const bg = a.tone === 'danger' ? C.dangerSoft : a.tone === 'warn' ? C.warnSoft : C.primarySoft;
  return (
    <View style={[st.alert, { backgroundColor: bg }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={a.title} accessibilityState={{ expanded: open }} onPress={() => setOpen((o) => !o)} style={s.spread}>
        <Text style={{ color, fontWeight: '700', flex: 1 }}>{a.title}</Text>
        <Text style={{ color }}>{open ? '▴' : '▾'}</Text>
      </Pressable>
      {open && a.lines.map((l, i) => <Text key={i} style={[s.text, { fontSize: 14 }]} testID="alert-line">{l}</Text>)}
    </View>
  );
}

const st = StyleSheet.create({
  alert: { borderRadius: 10, padding: 10, gap: 4 },
});
