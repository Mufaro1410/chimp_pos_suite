/**
 * Bluetooth printers in a browser: not available. The browser tests install a pretend printer
 * (window.__CHIMPPOS_FAKE_BLE__) to check the settings and printing screens; it records what was sent.
 */
import { pickWriteTarget, type BleCharacteristic, type Found } from './ble';
import type { BleTransport } from './transport';

interface FakeBle {
  devices: (Found & { characteristics: BleCharacteristic[] })[];
  printed: { id: string; bytes: number[] }[];
  /** the printer is switched off */
  off?: boolean;
}

const fake = (): FakeBle | undefined => (globalThis as { __CHIMPPOS_FAKE_BLE__?: FakeBle }).__CHIMPPOS_FAKE_BLE__;

export const bluetooth: BleTransport = {
  async unavailable() {
    return fake() ? null : 'Bluetooth printers work in the ChimpPOS phone app, not in a browser.';
  },
  async permit() {
    return true;
  },
  async scan(_seconds, onFound) {
    for (const d of fake()?.devices ?? []) onFound({ id: d.id, name: d.name, rssi: d.rssi });
  },
  async stopScan() {},
  async connect(id) {
    const d = fake()?.devices.find((x) => x.id === id);
    if (!d) throw new Error('The printer is not in reach. Check it is switched on and near the phone.');
    const target = pickWriteTarget(d.characteristics);
    if (!target) throw new Error('That device does not take print data over Bluetooth Low Energy. Choose the printer itself, or a printer that supports BLE.');
    return { target, chunk: 20 };
  },
  async write(id, _c, bytes) {
    if (fake()?.off) throw new Error('GATT error 133');
    fake()?.printed.push({ id, bytes: Array.from(bytes) });
  },
  async disconnect() {},
};
