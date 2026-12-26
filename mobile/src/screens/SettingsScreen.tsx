import { P, errorMessage, formatDateTime } from '@chimppos/core';
import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OpenShift } from '../components/OpenShift';
import { AlertsCard } from '../notifications/AlertsCard';
import { beforeSignOut } from '../notifications/alerts';
import { PrinterCard } from '../printer/PrinterCard';
import { useTill } from '../lib/till';
import { localStore } from '../storage/localStore';
import { useApi, useAuth, useClient, useConfig, useCurrencies, useMoneyIn, useOffline } from '../session';
import { Banner, Button, Card, Header, s } from '../ui';

export function SettingsScreen({ onBack, onDisconnect }: { onBack: () => void; onDisconnect: () => void }) {
  const { auth } = useClient();
  const { user, can } = useAuth();
  const [config, setConfig] = useConfig();
  const till = useTill();
  const off = useOffline();
  const waiting = off.outbox.filter((o) => o.status === 'pending').length;
  const mine = off.outbox.filter((o) => o.status === 'pending' && o.user_id === user?.user_id).length;
  const api = useApi();
  // this person's alerts stop coming to this phone
  const signOut = () => beforeSignOut(api, config.companyId, user?.user_id).finally(() => auth.logout());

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

        {(can(P.salesCreate) || can(P.salesView)) && <PrinterCard />}

        {can(P.reportsView) && <AlertsCard />}

        <OfflineCard />

        <Card>
          <Text style={s.h2}>Signed in</Text>
          <Text style={s.text}>{user?.name} ({user?.username})</Text>
          <Text style={s.muted}>{user?.company.name} · {config.baseUrl}</Text>
          {mine > 0 && <Banner tone="warn">{mine} sale{mine === 1 ? '' : 's'} made offline {mine === 1 ? 'is' : 'are'} still on this phone. Signing out keeps {mine === 1 ? 'it' : 'them'}: {mine === 1 ? 'it is' : 'they are'} sent the next time you sign in here.</Banner>}
          {!off.online && <Banner tone="warn">Offline: after signing out, nobody can sign in on this phone until the connection is back.</Banner>}
          <Button title="Sign out" onPress={() => void signOut()} />
          <Button variant="ghost" title="Connect to a different server or shop" disabled={waiting > 0}
            onPress={() => void signOut().finally(onDisconnect)} />
          {waiting > 0 && <Text style={s.hint}>Send the sales made offline before connecting elsewhere.</Text>}
        </Card>
        <Text style={[s.hint, { textAlign: 'center' }]}>ChimpPOS mobile 0.18.0 · {config.deviceLabel}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function ShiftCard() {
  const till = useTill();
  const off = useOffline();
  const cur = useCurrencies();
  const moneyIn = useMoneyIn();
  const session = till.session.data;
  return (
    <Card>
      <Text style={s.h2}>Shift</Text>
      {!off.online ? (
        <Text style={s.muted} testID="shift-offline">Offline: {till.register!.name} was {till.cashOpen ? 'open' : 'closed'} when last checked.{till.cashOpen ? ' Cash sales are added to that shift when they are sent.' : ' Open the shift when the connection is back to take cash.'}</Text>
      ) : till.session.isPending ? <Text style={s.muted}>Checking…</Text> : session ? (
        <>
          <Banner tone="success" testID="shift-open">{till.register!.name} is open since {formatDateTime(session.opened_at)}.</Banner>
          <Text style={s.muted}>Opening float {moneyIn(session.opening_float, cur.base)}. On the Sell screen, tap the register’s name for cash in and out, expenses, and closing the shift.</Text>
        </>
      ) : <OpenShift />}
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
  const [kept, setKept] = useState<string | null>(null);
  useEffect(() => {
    void localStore.describe().then(setKept);
  }, []);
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
      {kept && <Text style={s.muted} testID="offline-kept" selectable>Kept in: {kept}</Text>}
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
