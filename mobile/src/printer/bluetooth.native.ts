/** Bluetooth printers on Android and iOS, through react-native-ble-manager. */
import { PermissionsAndroid, Platform, TurboModuleRegistry } from 'react-native';
import { chunkSize, pickWriteTarget, sendInChunks } from './ble';
import type { BleTransport, Connected } from './transport';

type Manager = typeof import('react-native-ble-manager').default;

let manager: Manager | null = null;
let started: Promise<void> | null = null;

/** The native module is missing in Expo Go, so it is loaded only when it is there. */
function native(): Manager | null {
  if (manager) return manager;
  if (!TurboModuleRegistry.get('BleManager')) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  manager = (require('react-native-ble-manager') as { default: Manager }).default;
  return manager;
}

async function ready(): Promise<Manager> {
  const m = native();
  if (!m) throw new Error(EXPO_GO);
  started ??= m.start({ showAlert: false });
  await started;
  return m;
}

const EXPO_GO = 'Bluetooth printers need the ChimpPOS app built for this phone (a development build). Expo Go cannot reach Bluetooth; use Print to go through the phone\'s print service.';

export const bluetooth: BleTransport = {
  async unavailable() {
    const m = native();
    if (!m) return EXPO_GO;
    try {
      await ready();
      const state = String(await m.checkState());
      if (state === 'off' || state === 'turning_off') return 'Bluetooth is off. Turn it on in the phone\'s settings.';
      if (state === 'unsupported') return 'This phone has no Bluetooth Low Energy.';
      if (state === 'unauthorized') return 'ChimpPOS is not allowed to use Bluetooth. Allow it in the phone\'s settings.';
    } catch {
      // checkState is not available on every platform version; scanning will say what is wrong
    }
    return null;
  },

  async permit() {
    if (Platform.OS !== 'android') return true; // iOS asks by itself the first time Bluetooth is used
    const v = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
    const P = PermissionsAndroid.PERMISSIONS;
    const wanted = v >= 31 ? [P.BLUETOOTH_SCAN, P.BLUETOOTH_CONNECT] : [P.ACCESS_FINE_LOCATION];
    const got = await PermissionsAndroid.requestMultiple(wanted);
    return wanted.every((p) => got[p] === PermissionsAndroid.RESULTS.GRANTED);
  },

  async scan(seconds, onFound) {
    const m = await ready();
    const sub = m.onDiscoverPeripheral((p) => onFound({ id: p.id, name: p.name ?? p.advertising?.localName ?? '', rssi: p.rssi }));
    const done = new Promise<void>((resolve) => {
      const stop = m.onStopScan(() => { stop.remove(); resolve(); });
      setTimeout(resolve, (seconds + 2) * 1000); // in case the stop event never comes
    });
    // printers paired in Android's Bluetooth settings show up even when they are not advertising
    if (Platform.OS === 'android') {
      for (const p of await m.getBondedPeripherals().catch(() => [])) onFound({ id: p.id, name: p.name ?? '', rssi: p.rssi ?? -100 });
    }
    await m.scan({ serviceUUIDs: [], seconds });
    await done;
    sub.remove();
  },

  async stopScan() {
    await native()?.stopScan().catch(() => undefined);
  },

  async connect(id) {
    const m = await ready();
    await m.connect(id);
    let mtu: number | null = null;
    if (Platform.OS === 'android') mtu = await m.requestMTU(id, 185).catch(() => null);
    const info = await m.retrieveServices(id);
    const target = pickWriteTarget(info.characteristics as never);
    if (!target) {
      await m.disconnect(id).catch(() => undefined);
      throw new Error('That device does not take print data over Bluetooth Low Energy. Choose the printer itself, or a printer that supports BLE.');
    }
    let chunk = chunkSize(mtu);
    if (Platform.OS === 'ios') {
      const max = await (target.withResponse ? m.getMaximumWriteValueLengthForWithResponse(id) : m.getMaximumWriteValueLengthForWithoutResponse(id)).catch(() => 20);
      chunk = Math.max(20, Math.min(180, max));
    }
    return { target, chunk };
  },

  async write(id, c: Connected, bytes) {
    const m = await ready();
    const { service, characteristic, withResponse } = c.target;
    await sendInChunks(
      bytes,
      c.chunk,
      (piece) => (withResponse ? m.write(id, service, characteristic, piece, piece.length) : m.writeWithoutResponse(id, service, characteristic, piece, piece.length, 0)),
      withResponse ? 0 : 15,
    );
  },

  async disconnect(id) {
    await native()?.disconnect(id).catch(() => undefined);
  },
};
