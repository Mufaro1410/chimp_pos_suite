import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
    removeItem: async (k: string) => void store.delete(k),
  },
}));
let phoneToken = 'ExponentPushToken[aaa]';
let unavailable: string | null = null;
vi.mock('../src/notifications/push', () => ({
  push: {
    unavailable: () => unavailable,
    token: async () => ({ token: phoneToken, platform: 'android', deviceName: 'Pixel' }),
    onTap: () => () => undefined,
  },
}));
const { alertsState, beforeSignOut, refreshRegistration, turnOff, turnOn } = await import('../src/notifications/alerts');

function fakeApi() {
  const calls: string[] = [];
  const api = {
    notifications: {
      register: vi.fn(async (b: { token: string }) => {
        calls.push(`register ${b.token}`);
        return { id: 1, platform: 'android', device_name: 'Pixel', created_at: '', push_enabled: true, check_every_seconds: 300 };
      }),
      unregister: vi.fn(async (t: string) => void calls.push(`unregister ${t}`)),
    },
  };
  return { api: api as never, calls };
}

describe('alerts on this phone', () => {
  beforeEach(() => {
    store.clear();
    phoneToken = 'ExponentPushToken[aaa]';
    unavailable = null;
  });

  it('turning on registers the token for this person and shop; off removes it', async () => {
    const { api, calls } = fakeApi();
    const v = await turnOn(api, 'shop1', 'olivia');
    expect(v).toEqual({ token: 'ExponentPushToken[aaa]', userId: 'olivia', checkEverySeconds: 300, pushEnabled: true });
    expect(await alertsState('shop1')).toEqual(v);
    expect(await alertsState('shop2')).toBeNull();
    await turnOff(api, 'shop1');
    expect(calls).toEqual(['register ExponentPushToken[aaa]', 'unregister ExponentPushToken[aaa]']);
    expect(await alertsState('shop1')).toBeNull();
  });

  it('signing out stops alerts only for the person who turned them on', async () => {
    const { api, calls } = fakeApi();
    await turnOn(api, 'shop1', 'olivia');
    await beforeSignOut(api, 'shop1', 'chipo');
    expect(await alertsState('shop1')).not.toBeNull();
    await beforeSignOut(api, 'shop1', 'olivia');
    expect(await alertsState('shop1')).toBeNull();
    expect(calls.at(-1)).toBe('unregister ExponentPushToken[aaa]');
  });

  it('signing out does not wait for a server that cannot be reached', async () => {
    const { api } = fakeApi();
    await turnOn(api, 'shop1', 'olivia');
    (api as { notifications: { unregister: unknown } }).notifications.unregister = () => Promise.reject(new Error('offline'));
    await beforeSignOut(api, 'shop1', 'olivia');
    expect(await alertsState('shop1')).toBeNull();
  });

  it('on start, a changed token is registered and the old one removed', async () => {
    const { api, calls } = fakeApi();
    await turnOn(api, 'shop1', 'olivia');
    phoneToken = 'ExponentPushToken[bbb]';
    const v = await refreshRegistration(api, 'shop1', 'olivia');
    expect(v?.token).toBe('ExponentPushToken[bbb]');
    expect(calls).toEqual(['register ExponentPushToken[aaa]', 'register ExponentPushToken[bbb]', 'unregister ExponentPushToken[aaa]']);
  });

  it('on start, nothing is registered for someone else, or where notifications cannot work', async () => {
    const { api, calls } = fakeApi();
    await turnOn(api, 'shop1', 'olivia');
    calls.length = 0;
    await refreshRegistration(api, 'shop1', 'chipo');
    unavailable = 'Expo Go';
    await refreshRegistration(api, 'shop1', 'olivia');
    expect(calls).toEqual([]);
  });
});
