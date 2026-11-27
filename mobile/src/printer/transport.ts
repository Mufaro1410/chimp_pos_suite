/** What the printer code needs from Bluetooth; implemented natively (bluetooth.native.ts) and on the web. */
import type { Found, WriteTarget } from './ble';

export interface Connected {
  target: WriteTarget;
  /** bytes per write */
  chunk: number;
}

export interface BleTransport {
  /** null when Bluetooth printing can work here, else why not (in words for the shop) */
  unavailable(): Promise<string | null>;
  /** asks for the Bluetooth permissions; false when refused */
  permit(): Promise<boolean>;
  /** looks for nearby devices for `seconds`; calls onFound as they appear */
  scan(seconds: number, onFound: (f: Found) => void): Promise<void>;
  stopScan(): Promise<void>;
  connect(id: string): Promise<Connected>;
  write(id: string, c: Connected, bytes: Uint8Array): Promise<void>;
  disconnect(id: string): Promise<void>;
}
