/**
 * Notifications in a browser: not available. The browser tests install a pretend phone
 * (window.__CHIMPPOS_FAKE_PUSH__) with a token, and simulate tapping a notification.
 */
import type { PushPlatform } from './platform';

interface FakePush {
  token: string;
  denied?: boolean;
}

type Tap = (data: Record<string, unknown>) => void;
/** the tests call window.__chimpposPushTap(data) to "tap" a notification */
const g = globalThis as { __chimpposPushTap?: Tap };

const fake = (): FakePush | undefined => (globalThis as { __CHIMPPOS_FAKE_PUSH__?: FakePush }).__CHIMPPOS_FAKE_PUSH__;

export const push: PushPlatform = {
  unavailable() {
    return fake() ? null : 'Alerts arrive in the ChimpPOS phone app, not in a browser.';
  },
  async token() {
    const f = fake();
    if (!f) throw new Error(push.unavailable()!);
    if (f.denied) throw new Error('Notifications are turned off for ChimpPOS. Turn them on in the phone\'s settings, then try again.');
    return { token: f.token, platform: 'android', deviceName: 'Test phone' };
  },
  onTap(cb) {
    g.__chimpposPushTap = cb;
    return () => {
      if (g.__chimpposPushTap === cb) g.__chimpposPushTap = undefined;
    };
  },
};
