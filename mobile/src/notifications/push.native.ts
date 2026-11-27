/** Notifications on Android and iOS through expo-notifications (Expo's push service). */
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import type { PushPlatform } from './platform';

type N = typeof import('expo-notifications');
let mod: N | null = null;

/** expo-notifications is loaded only where it works: Expo Go no longer receives push notifications. */
function notifications(): N {
  if (!mod) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('expo-notifications') as N;
    // show alerts as a banner even while ChimpPOS is open
    mod.setNotificationHandler({
      handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
    });
  }
  return mod;
}

const projectId = (): string | undefined =>
  (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;

export const push: PushPlatform = {
  unavailable() {
    if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) {
      return 'Alerts need the ChimpPOS app built for this phone (a development build). Expo Go cannot receive notifications.';
    }
    if (!Device.isDevice) return 'Notifications need a real phone, not a simulator.';
    if (!projectId()) return 'This build of ChimpPOS has no Expo project ID, so it cannot receive notifications. Run "npx eas init" in mobile/ and build again (see the README).';
    return null;
  },

  async token() {
    const why = push.unavailable();
    if (why) throw new Error(why);
    const n = notifications();
    if (Platform.OS === 'android') {
      // Android 13+ asks for permission only once a channel exists
      await n.setNotificationChannelAsync('alerts', { name: 'Shop alerts', importance: n.AndroidImportance.HIGH, vibrationPattern: [0, 250, 250, 250] });
    }
    let { status } = await n.getPermissionsAsync();
    if (status !== 'granted') status = (await n.requestPermissionsAsync()).status;
    if (status !== 'granted') throw new Error('Notifications are turned off for ChimpPOS. Turn them on in the phone\'s settings, then try again.');
    const { data } = await n.getExpoPushTokenAsync({ projectId: projectId() });
    return { token: data, platform: Platform.OS === 'ios' ? 'ios' : 'android', deviceName: Device.deviceName ?? Device.modelName ?? null };
  },

  onTap(cb) {
    if (push.unavailable()) return () => undefined;
    const n = notifications();
    let live = true;
    // a tap that opened the app from closed
    void n.getLastNotificationResponseAsync().then((r) => {
      if (live && r) cb((r.notification.request.content.data ?? {}) as Record<string, unknown>);
    });
    const sub = n.addNotificationResponseReceivedListener((r) => cb((r.notification.request.content.data ?? {}) as Record<string, unknown>));
    return () => {
      live = false;
      sub.remove();
    };
  },
};
