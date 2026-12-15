/** First run: which ChimpPOS server and shop this phone works with. Scan the code the desktop app shows, or type it. */
import { UUID_RE, checkHealth, defaultServer, isLoopback, normalizeBaseUrl, parseConnectCode } from '@chimppos/core';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Scanner } from '../components/Scanner';
import { defaultDeviceLabel, type AppConfig } from '../config';
import { Banner, Button, Card, Field, s } from '../ui';
import { ChimpMark } from '../components/ChimpMark';

export function ConnectScreen({ initial, onConnected }: { initial?: AppConfig | null; onConnected: (c: AppConfig) => void }) {
  // release builds start with the hosted server; EXPO_PUBLIC_DEFAULT_SERVER chooses another
  const [server, setServer] = useState(initial?.baseUrl ?? defaultServer({ dev: __DEV__, override: process.env.EXPO_PUBLIC_DEFAULT_SERVER }));
  const [company, setCompany] = useState(initial?.companyId ?? '');
  const [label, setLabel] = useState(initial?.deviceLabel ?? defaultDeviceLabel());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);

  async function connect(baseUrl: string, companyId: string): Promise<string | null> {
    setBusy(true);
    setError(null);
    try {
      const health = await checkHealth(baseUrl);
      if (!health.ok) {
        const why = health.error ?? 'Cannot reach the server.';
        return isLoopback(baseUrl)
          ? `${why} “${baseUrl}” means this phone itself. Use the server computer’s network address instead, e.g. http://192.168.1.5:3000.`
          : `${why} Check the phone is connected (the shop’s Wi-Fi, or mobile data for a server on the internet) and the server is running.`;
      }
      onConnected({ baseUrl, companyId, deviceLabel: label.trim() || defaultDeviceLabel(), registerId: null, locationId: null });
      return null;
    } finally {
      setBusy(false);
    }
  }

  // The desktop's connect code is a chimppos://connect link: scanned with the phone's own camera, it opens
  // ChimpPOS here and connects, as if scanned inside the app.
  useEffect(() => {
    let done = false;
    const take = async (url: string | null | undefined) => {
      const c = url ? parseConnectCode(url) : null;
      if (!c || done) return;
      done = true;
      setServer(c.baseUrl);
      setCompany(c.companyId);
      const problem = await connect(c.baseUrl, c.companyId);
      if (problem) {
        setError(problem);
        done = false;
      }
    };
    void Linking.getInitialURL().then(take).catch(() => undefined);
    const sub = Linking.addEventListener('url', (e) => void take(e.url));
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit() {
    const baseUrl = normalizeBaseUrl(server);
    if (!baseUrl) return setError('Enter the server address, e.g. 192.168.1.5:3000 or https://pos.yourshop.co.zw.');
    if (!UUID_RE.test(company.trim())) return setError('The shop ID is the long code shown in the desktop app under Settings → Connect a phone.');
    const problem = await connect(baseUrl, company.trim().toLowerCase());
    if (problem) setError(problem);
  }

  if (scanning) {
    return (
      <Scanner
        title="Scan the connect code"
        hint="On the desktop app open Settings → Connect a phone, then point the camera at the code."
        types={['qr']}
        onClose={() => setScanning(false)}
        onCode={async (code) => {
          const c = parseConnectCode(code);
          if (!c) return { ok: false, message: 'That is not a ChimpPOS connect code.' };
          setServer(c.baseUrl);
          setCompany(c.companyId);
          const problem = await connect(c.baseUrl, c.companyId);
          if (problem) setError(problem);
          return problem ? { ok: false, message: problem } : { ok: true, message: 'Connected' };
        }}
      />
    );
  }

  return (
    <SafeAreaView style={s.screen}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[s.pad, { paddingTop: 32 }]} keyboardShouldPersistTaps="handled">
          <View style={{ alignItems: 'center' }}><ChimpMark size={64} /></View>
          <Text style={s.h1} accessibilityRole="header">Connect to your shop</Text>
          <Text style={s.muted}>This phone works with the ChimpPOS server your desktop app uses. You only do this once.</Text>
          {error && <Banner tone="danger">{error}</Banner>}
          <Card>
            <Text style={s.h2}>Quickest: scan the code</Text>
            <Text style={s.muted}>On the desktop app open Settings → Connect a phone. The phone’s own camera works too: it opens ChimpPOS.</Text>
            <Button variant="primary" title="Scan connect code" onPress={() => { setError(null); setScanning(true); }} />
          </Card>
          <Card>
            <Text style={s.h2}>Or type it in</Text>
            <Field label="Server address" value={server} onChangeText={setServer} placeholder="https://app.chimppos.com or 192.168.1.5:3000" autoCapitalize="none" keyboardType="url" />
            <Field label="Shop ID" value={company} onChangeText={setCompany} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autoCapitalize="none" />
            <Field label="Name for this phone" value={label} onChangeText={setLabel} hint="Shown in the list of signed-in devices." />
            <View style={{ height: 4 }} />
            <Button variant="primary" title="Connect" loading={busy} onPress={() => void submit()} />
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
