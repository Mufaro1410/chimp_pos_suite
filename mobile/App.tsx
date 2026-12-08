import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { clearConfig, loadConfig, saveConfig, type AppConfig } from './src/config';
import { ConnectScreen } from './src/screens/ConnectScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { ChangePasswordScreen, SignInScreen } from './src/screens/SignInScreen';
import { TillScreen } from './src/screens/TillScreen';
import { StockScreen } from './src/screens/stock/StockScreen';
import { OverviewScreen } from './src/screens/owner/OverviewScreen';
import { SalesScreen } from './src/screens/sales/SalesScreen';
import { Tabs, type Tab } from './src/components/Tabs';
import { P } from '@chimppos/core';
import { push, refreshRegistration } from './src/notifications/alerts';
import { ClientProvider, useApi, useAuth, useConfig } from './src/session';
import { Loading, s, scheme } from './src/ui';
import { Splash, holdNativeSplash } from './src/components/Splash';

holdNativeSplash();

export default function App() {
  const [config, setConfigState] = useState<AppConfig | null | undefined>(undefined);
  const [reconnect, setReconnect] = useState(false);
  const [splash, setSplash] = useState(true);
  const splashDone = useCallback(() => setSplash(false), []);

  useEffect(() => {
    void loadConfig().then(setConfigState);
  }, []);

  const setConfig = useCallback((c: AppConfig) => {
    setConfigState(c);
    void saveConfig(c);
  }, []);

  let body;
  if (config === undefined) body = <Loading />;
  else if (config === null || reconnect) {
    body = <ConnectScreen initial={config} onConnected={(c) => { setReconnect(false); setConfig(c); }} />;
  } else {
    body = (
      <ClientProvider config={config} setConfig={setConfig}>
        <Signed onChangeServer={() => setReconnect(true)} onDisconnect={() => { void clearConfig(); setConfigState(null); }} />
      </ClientProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {body}
      {splash && <Splash ready={config !== undefined} onDone={splashDone} />}
    </SafeAreaProvider>
  );
}

function Signed({ onChangeServer, onDisconnect }: { onChangeServer: () => void; onDisconnect: () => void }) {
  const { status, mustChangePassword, user } = useAuth();
  if (status === 'initializing') return <Loading text="Connecting…" />;
  if (status === 'signed_out') return <SignInScreen onChangeServer={onChangeServer} />;
  if (mustChangePassword) return <ChangePasswordScreen />;
  // keyed by the person: whoever signs in next starts on an empty till
  return <Workspace key={user?.user_id} onDisconnect={onDisconnect} />;
}

function Workspace({ onDisconnect }: { onDisconnect: () => void }) {
  const { can, user } = useAuth();
  const api = useApi();
  const [config] = useConfig();
  const [settings, setSettings] = useState(false);
  const [tab, setTab] = useState<Tab | null>(null);
  const [urgent, setUrgent] = useState(0);
  const owner = can(P.reportsView);

  // alerts on this phone: keep the push token registered, and open the Overview when one is tapped
  useEffect(() => {
    if (owner && user) void refreshRegistration(api, config.companyId, user.user_id);
  }, [owner, user?.user_id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!owner) return;
    return push.onTap((data) => {
      if (data.kind === 'alerts' || data.kind === 'test') {
        setSettings(false);
        setTab('overview');
      }
    });
  }, [owner]);
  const available: { id: Tab; title: string; badge?: number }[] = [
    ...(owner ? [{ id: 'overview' as const, title: 'Overview', badge: urgent }] : []),
    ...(can(P.salesCreate) ? [{ id: 'sell' as const, title: 'Sell' }] : []),
    ...(can(P.salesView) ? [{ id: 'sales' as const, title: 'Sales' }] : []),
    ...(can(P.inventoryView) ? [{ id: 'stock' as const, title: 'Stock' }] : []),
  ];
  const current = available.some((t) => t.id === tab) ? tab! : available[0]?.id ?? 'sell';
  const tabs = <Tabs tabs={available} value={current} onChange={setTab} />;
  const shown = (t: Tab) => !settings && current === t;
  return (
    <View style={s.screen}>
      {/* every tab stays mounted behind Settings and the others, so a cart or a count survives switching */}
      {owner && (
        <View style={[s.screen, !shown('overview') && { display: 'none' }]}>
          <OverviewScreen tabs={tabs} active={shown('overview')} onUrgent={setUrgent} onSettings={() => setSettings(true)} />
        </View>
      )}
      <View style={[s.screen, !shown('sell') && { display: 'none' }]}>
        <TillScreen tabs={tabs} active={shown('sell')} onSettings={() => setSettings(true)} />
      </View>
      {can(P.salesView) && (
        <View style={[s.screen, !shown('sales') && { display: 'none' }]}>
          <SalesScreen tabs={tabs} active={shown('sales')} onSettings={() => setSettings(true)} />
        </View>
      )}
      {can(P.inventoryView) && (
        <View style={[s.screen, !shown('stock') && { display: 'none' }]}>
          <StockScreen tabs={tabs} active={shown('stock')} onSettings={() => setSettings(true)} />
        </View>
      )}
      {settings && <SettingsScreen onBack={() => setSettings(false)} onDisconnect={onDisconnect} />}
    </View>
  );
}
