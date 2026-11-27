/** Settings → Alerts on this phone: turn push notifications for the owner's alerts on or off. */
import { errorMessage } from '@chimppos/core';
import { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { useApi, useAuth, useConfig } from '../session';
import { Banner, Button, C, Card, s } from '../ui';
import { alertsState, push, turnOff, turnOn, type AlertsOn } from './alerts';

export function AlertsCard() {
  const api = useApi();
  const { user } = useAuth();
  const [config] = useConfig();
  const [state, setState] = useState<AlertsOn | null | undefined>(undefined);
  const [busy, setBusy] = useState<'switch' | 'test' | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warn'; text: string } | null>(null);
  const why = push.unavailable();

  useEffect(() => {
    void alertsState(config.companyId).then(setState);
  }, [config.companyId]);

  const mine = !!state && state.userId === user?.user_id;

  async function toggle(on: boolean) {
    if (!user) return;
    setBusy('switch');
    setMsg(null);
    try {
      if (on) {
        const v = await turnOn(api, config.companyId, user.user_id);
        setState(v);
        setMsg(v.pushEnabled
          ? { tone: 'success', text: 'Alerts are on. This phone will be told about new alerts.' }
          : { tone: 'warn', text: 'This phone is registered, but the server is set not to send notifications (PUSH_NOTIFICATIONS=off).' });
      } else {
        await turnOff(api, config.companyId);
        setState(null);
      }
    } catch (e) {
      setMsg({ tone: 'danger', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy('test');
    setMsg(null);
    try {
      const r = await api.notifications.test();
      setMsg(r.sent > 0
        ? { tone: 'success', text: 'Test sent. It should arrive in a few seconds.' }
        : { tone: 'danger', text: `The test was not delivered${r.errors[0] ? `: ${r.errors[0]}` : ''}. The server needs internet access to send notifications.` });
    } catch (e) {
      setMsg({ tone: 'danger', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  const minutes = state ? Math.max(1, Math.round(state.checkEverySeconds / 60)) : 5;
  return (
    <Card>
      <Text style={s.h2}>Alerts on this phone</Text>
      {why ? (
        <Text style={s.hint} testID="alerts-unavailable">{why}</Text>
      ) : (
        <>
          <View style={[s.row, { alignItems: 'center', justifyContent: 'space-between' }]}>
            <View style={{ flex: 1 }}>
              <Text style={s.text}>Tell me about new alerts</Text>
              <Text style={s.hint}>Low and out of stock, tills that count short or over, voids, overdue orders, fiscal problems. The server looks every {minutes} minute{minutes === 1 ? '' : 's'}.</Text>
            </View>
            <Switch value={mine} disabled={busy !== null || state === undefined} onValueChange={(v) => void toggle(v)}
              accessibilityLabel="Tell me about new alerts" trackColor={{ false: C.border, true: C.primary }} thumbColor="#ffffff" />
          </View>
          {state && !mine && <Text style={s.hint}>Someone else turned alerts on for this phone. Turning them on moves them to you.</Text>}
          {mine && <Button title="Send a test notification" loading={busy === 'test'} onPress={() => void test()} />}
        </>
      )}
      {msg && <Banner tone={msg.tone} testID="alerts-message">{msg.text}</Banner>}
    </Card>
  );
}
