import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { clearConfig, loadConfig, saveConfig, type AppConfig } from './src/config';
import { ConnectScreen } from './src/screens/ConnectScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { ChangePasswordScreen, SignInScreen } from './src/screens/SignInScreen';
import { TillScreen } from './src/screens/TillScreen';
import { ClientProvider, useAuth } from './src/session';
import { Loading, s } from './src/ui';

export default function App() {
  const [config, setConfigState] = useState<AppConfig | null | undefined>(undefined);
  const [reconnect, setReconnect] = useState(false);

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
      <StatusBar style="dark" />
      {body}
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
  const [settings, setSettings] = useState(false);
  return (
    <View style={s.screen}>
      {/* the till stays mounted behind Settings so the cart survives a visit there */}
      <View style={[s.screen, settings && { display: 'none' }]}>
        <TillScreen onSettings={() => setSettings(true)} />
      </View>
      {settings && <SettingsScreen onBack={() => setSettings(false)} onDisconnect={onDisconnect} />}
    </View>
  );
}
