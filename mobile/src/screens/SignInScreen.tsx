import { errorMessage } from '@chimppos/core';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth, useClient, useConfig } from '../session';
import { Banner, Button, Card, Field, s } from '../ui';
import { ChimpMark } from '../components/ChimpMark';

export function SignInScreen({ onChangeServer }: { onChangeServer: () => void }) {
  const { auth } = useClient();
  const { offline } = useAuth();
  const [config] = useConfig();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!username.trim() || !password) return setError('Enter your username and password.');
    setBusy(true);
    setError(null);
    try {
      await auth.login(username.trim(), password);
    } catch (e) {
      setError(errorMessage(e));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.screen}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[s.pad, { paddingTop: 48 }]} keyboardShouldPersistTaps="handled">
          <View style={{ alignItems: 'center' }}><ChimpMark size={64} /></View>
          <Text style={s.h1} accessibilityRole="header">Sign in</Text>
          <Text style={s.muted}>Server {config.baseUrl}</Text>
          {offline && <Banner tone="warn">Cannot reach the server right now. Check the Wi-Fi, then sign in.</Banner>}
          {error && <Banner tone="danger">{error}</Banner>}
          <Card>
            <Field label="Username" value={username} onChangeText={setUsername} autoCapitalize="none" autoComplete="username" textContentType="username" returnKeyType="next" />
            <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" textContentType="password" returnKeyType="go" onSubmitEditing={() => void submit()} />
            <Button variant="primary" title="Sign in" loading={busy} onPress={() => void submit()} />
          </Card>
          <Button variant="ghost" title="Use a different server or shop" onPress={onChangeServer} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** An administrator reset this password: choose a new one before anything else. */
export function ChangePasswordScreen() {
  const { auth } = useClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (next.length < 15) return setError('The new password must be at least 15 characters.');
    if (next !== again) return setError('The two new passwords are different.');
    setBusy(true);
    setError(null);
    try {
      await auth.changePassword(current, next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView contentContainerStyle={[s.pad, { paddingTop: 48 }]} keyboardShouldPersistTaps="handled">
        <Text style={s.h1} accessibilityRole="header">Choose a new password</Text>
        <Text style={s.muted}>Your password was reset. Choose your own before you carry on.</Text>
        {error && <Banner tone="danger">{error}</Banner>}
        <Card>
          <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry />
          <Field label="New password" value={next} onChangeText={setNext} secureTextEntry />
          <Field label="New password again" value={again} onChangeText={setAgain} secureTextEntry onSubmitEditing={() => void submit()} />
          <Button variant="primary" title="Save password" loading={busy} onPress={() => void submit()} />
        </Card>
        <Button variant="ghost" title="Sign out" onPress={() => void auth.logout()} />
      </ScrollView>
    </SafeAreaView>
  );
}
