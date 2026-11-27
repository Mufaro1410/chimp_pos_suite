import { P, errorMessage, formatDateTime, isDecimalString, d } from '@chimppos/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTill } from '../lib/till';
import { useApi, useAuth, useClient, useConfig, useCurrencies, useMoneyIn, useOffline } from '../session';
import { Banner, Button, Card, Field, Header, s } from '../ui';

export function SettingsScreen({ onBack, onDisconnect }: { onBack: () => void; onDisconnect: () => void }) {
  const { auth } = useClient();
  const { user, can } = useAuth();
  const [config, setConfig] = useConfig();
  const till = useTill();
  const off = useOffline();
  const waiting = off.outbox.filter((o) => o.status === 'pending').length;
  const mine = off.outbox.filter((o) => o.status === 'pending' && o.user_id === user?.user_id).length;

  return (
    <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
      <Header title="Settings" left={<Button small variant="ghost" title="Back" onPress={onBack} />} />
      <ScrollView contentContainerStyle={s.pad}>
        <Card>
          <Text style={s.h2}>This phone’s register</Text>
          <Text style={s.muted}>Cash taken on this phone goes into this register’s drawer. Sales come out of its shop’s stock.</Text>
          {!can(P.cashView) ? (
            <Text style={s.muted}>Your role cannot see cash registers: this phone takes card and mobile money only.</Text>
          ) : till.registers.isError && till.registerList.length === 0 ? (
            <Banner tone="danger">{errorMessage(till.registers.error)}</Banner>
          ) : (
            <View style={{ gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel="Register">
              {till.registerList.filter((r) => r.is_active).map((r) => {
                const loc = till.locationList.find((l) => l.id === r.location_id);
                return (
                  <Button key={r.id} title={`${r.name}${loc ? ` · ${loc.name}` : ''}`} pressed={config.registerId === r.id}
                    onPress={() => setConfig({ ...config, registerId: config.registerId === r.id ? null : r.id })} />
                );
              })}
              {till.registerList.length === 0 && !till.registers.isPending && <Text style={s.muted}>No registers yet. Add one in the desktop app under Cash.</Text>}
            </View>
          )}
        </Card>

        {!till.register && till.locationList.filter((l) => l.is_active).length > 1 && (
          <Card>
            <Text style={s.h2}>Sell from</Text>
            <View style={{ gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel="Stock location">
              {till.locationList.filter((l) => l.is_active).map((l) => (
                <Button key={l.id} title={l.name} pressed={till.locationId === l.id} onPress={() => setConfig({ ...config, locationId: l.id })} />
              ))}
            </View>
          </Card>
        )}

        {till.register && <ShiftCard />}

        <OfflineCard />

        <Card>
          <Text style={s.h2}>Signed in</Text>
          <Text style={s.text}>{user?.name} ({user?.username})</Text>
          <Text style={s.muted}>{user?.company.name} · {config.baseUrl}</Text>
          {mine > 0 && <Banner tone="warn">{mine} sale{mine === 1 ? '' : 's'} made offline {mine === 1 ? 'is' : 'are'} still on this phone. Signing out keeps {mine === 1 ? 'it' : 'them'}: {mine === 1 ? 'it is' : 'they are'} sent the next time you sign in here.</Banner>}
          {!off.online && <Banner tone="warn">Offline: after signing out, nobody can sign in on this phone until the connection is back.</Banner>}
          <Button title="Sign out" onPress={() => void auth.logout()} />
          <Button variant="ghost" title="Connect to a different server or shop" disabled={waiting > 0}
            onPress={() => void auth.logout().finally(onDisconnect)} />
          {waiting > 0 && <Text style={s.hint}>Send the sales made offline before connecting elsewhere.</Text>}
        </Card>
        <Text style={[s.hint, { textAlign: 'center' }]}>ChimpPOS mobile 0.10.0 · {config.deviceLabel}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function ShiftCard() {
  const api = useApi();
  const qc = useQueryClient();
  const { can } = useAuth();
  const till = useTill();
  const off = useOffline();
  const cur = useCurrencies();
  const moneyIn = useMoneyIn();
  const [float, setFloat] = useState('');
  const [others, setOthers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const open = useMutation({
    mutationFn: () => api.cash.open(till.register!.id, {
      opening_float: d(float || 0).toFixed(),
      currency_floats: Object.entries(others).filter(([, v]) => v.trim()).map(([currency_code, amount]) => ({ currency_code, amount: d(amount).toFixed() })),
    }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['open-session'] });
      setFloat('');
      setOthers({});
    },
    onError: (e) => setError(errorMessage(e)),
  });

  function submit() {
    setError(null);
    for (const v of [float, ...Object.values(others)]) {
      if (v.trim() && !isDecimalString(v.trim(), 2)) return setError('Enter amounts in units and cents, e.g. 20 or 20.50.');
    }
    open.mutate();
  }

  const session = till.session.data;
  return (
    <Card>
      <Text style={s.h2}>Shift</Text>
      {!off.online ? (
        <Text style={s.muted} testID="shift-offline">Offline: {till.register!.name} was {till.cashOpen ? 'open' : 'closed'} when last checked.{till.cashOpen ? ' Cash sales are added to that shift when they are sent.' : ' Open the shift when the connection is back to take cash.'}</Text>
      ) : till.session.isPending ? <Text style={s.muted}>Checking…</Text> : session ? (
        <>
          <Banner tone="success" testID="shift-open">{till.register!.name} is open since {formatDateTime(session.opened_at)}.</Banner>
          <Text style={s.muted}>Opening float {moneyIn(session.opening_float, cur.base)}. Close the shift and count the drawer on the desktop app.</Text>
        </>
      ) : can(P.cashOpen) ? (
        <>
          <Text style={s.muted}>{till.register!.name} is closed. Count the cash in the drawer to open it.</Text>
          {error && <Banner tone="danger">{error}</Banner>}
          <Field label={`Opening float (${cur.base})`} value={float} onChangeText={setFloat} keyboardType="decimal-pad" placeholder="0.00" />
          {cur.sellable.map((c) => (
            <Field key={c.currency_code} label={`Opening float (${c.currency_code})`} value={others[c.currency_code] ?? ''} keyboardType="decimal-pad" placeholder="0.00"
              onChangeText={(v) => setOthers((o) => ({ ...o, [c.currency_code]: v }))} />
          ))}
          <Button variant="primary" title="Open shift" loading={open.isPending} onPress={submit} />
        </>
      ) : (
        <Text style={s.muted}>{till.register!.name} is closed, and your role cannot open it. Ask a manager.</Text>
      )}
    </Card>
  );
}

/** The phone's copy of the products and the sales waiting to be sent. */
function OfflineCard() {
  const off = useOffline();
  const money = useMoneyIn();
  const cat = off.engine.getCatalog();
  const waiting = off.outbox.filter((o) => o.status === 'pending');
  const rejected = off.outbox.filter((o) => o.status === 'rejected');
  const products = Object.keys(cat.variants).length;
  return (
    <Card>
      <Text style={s.h2}>Working offline</Text>
      <Text style={s.muted} testID="offline-copy">
        {off.catalogAt ? `${products} products on this phone, updated ${formatDateTime(off.catalogAt)}.` : 'No copy of the products on this phone yet.'}
        {' '}When the connection drops, the till keeps selling from this copy (in {cat.currency}) and sends the sales later.
      </Text>
      <Text style={[s.text, { fontWeight: '600' }]} testID="offline-status-line">
        {off.online ? (off.syncing ? 'Online · updating…' : 'Online') : 'Offline'}
        {waiting.length ? ` · ${waiting.length} sale${waiting.length === 1 ? '' : 's'} waiting to be sent` : ' · nothing waiting'}
      </Text>
      {waiting.map((o) => (
        <View key={o.client_op_id} style={s.spread}>
          <Text style={s.muted}>{o.local_number} · {formatDateTime(o.client_created_at)} · {o.user_name}</Text>
          <Text style={s.text}>{money(o.total, o.currency)}</Text>
        </View>
      ))}
      <Button title={off.online ? 'Send and update now' : 'Try to connect now'} loading={off.syncing} onPress={() => void off.engine.tick(true)} />
      {rejected.length > 0 && (
        <View style={{ gap: 6, marginTop: 6 }} testID="offline-rejected">
          <Banner tone="danger">The server did not accept {rejected.length === 1 ? 'this sale' : 'these sales'}. Nothing is lost: a manager decides on the desktop app under Administration → Sync issues.</Banner>
          {rejected.map((o) => (
            <Text key={o.client_op_id} style={s.text}>{o.local_number} {money(o.total, o.currency)}: {o.error?.message ?? o.error?.code}</Text>
          ))}
          <Button small variant="ghost" title="Clear these from this phone" onPress={() => void off.engine.clearRejected()} />
        </View>
      )}
    </Card>
  );
}
