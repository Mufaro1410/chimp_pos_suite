/**
 * Alerts on this phone: whether they are on (per shop, for the person who turned them on), and
 * registering the phone's push token with the server.
 */
import type { Api, PushDevice } from '@chimppos/core';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { push } from './push';

export { push } from './push';

export interface AlertsOn {
  token: string;
  userId: string;
  /** what the server said when the phone was registered */
  checkEverySeconds: number;
  pushEnabled: boolean;
}

const key = (companyId: string) => `chimppos.mobile.push.${companyId}`;

export async function alertsState(companyId: string): Promise<AlertsOn | null> {
  try {
    const raw = await AsyncStorage.getItem(key(companyId));
    const v = raw ? (JSON.parse(raw) as AlertsOn) : null;
    return v && typeof v.token === 'string' && typeof v.userId === 'string' ? v : null;
  } catch {
    return null;
  }
}

async function save(companyId: string, v: AlertsOn | null) {
  if (v) await AsyncStorage.setItem(key(companyId), JSON.stringify(v));
  else await AsyncStorage.removeItem(key(companyId));
}

const fromDevice = (token: string, userId: string, d: PushDevice): AlertsOn => ({
  token,
  userId,
  checkEverySeconds: d.check_every_seconds,
  pushEnabled: d.push_enabled,
});

export async function turnOn(api: Api, companyId: string, userId: string): Promise<AlertsOn> {
  const t = await push.token();
  const d = await api.notifications.register({ token: t.token, platform: t.platform, device_name: t.deviceName });
  const v = fromDevice(t.token, userId, d);
  await save(companyId, v);
  return v;
}

export async function turnOff(api: Api, companyId: string) {
  const v = await alertsState(companyId);
  if (v) await api.notifications.unregister(v.token);
  await save(companyId, null);
}

/** Before signing out, so the next person on this phone does not get this person's alerts. */
export async function beforeSignOut(api: Api, companyId: string, userId: string | undefined) {
  const v = await alertsState(companyId);
  if (!v || v.userId !== userId) return;
  // best effort: signing out must not wait long for a server that cannot be reached
  await Promise.race([api.notifications.unregister(v.token).catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
  await save(companyId, null);
}

/**
 * When the app starts with alerts on for the signed-in person: register again, since a push token
 * can change (after reinstalling, or restoring the phone). Quiet when anything is missing.
 */
export async function refreshRegistration(api: Api, companyId: string, userId: string): Promise<AlertsOn | null> {
  const v = await alertsState(companyId);
  if (!v || v.userId !== userId || push.unavailable()) return v;
  try {
    const t = await push.token();
    const d = await api.notifications.register({ token: t.token, platform: t.platform, device_name: t.deviceName });
    if (t.token !== v.token) await api.notifications.unregister(v.token).catch(() => undefined);
    const next = fromDevice(t.token, userId, d);
    await save(companyId, next);
    return next;
  } catch {
    return v;
  }
}
