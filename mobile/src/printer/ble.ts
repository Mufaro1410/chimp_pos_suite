/**
 * Pure helpers for Bluetooth (BLE) receipt printers: which characteristic takes the print data,
 * how to split the bytes, and which nearby devices look like printers.
 *
 * Cheap 58 mm and 80 mm thermal printers (Xprinter, Goojprt, MTP-II, PT-210, RPP02, Rongta, …)
 * expose a "serial port" over BLE: a characteristic that accepts raw ESC/POS bytes.
 */

export interface BleCharacteristic {
  service: string;
  characteristic: string;
  properties: { Write?: string; WriteWithoutResponse?: string } & Record<string, string | undefined>;
}

export interface WriteTarget {
  service: string;
  characteristic: string;
  /** the printer confirms each piece (slower, but nothing is lost) */
  withResponse: boolean;
}

/** "18f0" and "000018F0-0000-1000-8000-00805F9B34FB" are the same UUID. */
export function shortUuid(uuid: string): string {
  const u = uuid.toLowerCase();
  const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/.exec(u);
  return m ? m[1]! : u;
}

/** Service / characteristic pairs used by common printer modules, best first. */
export const KNOWN_PRINTER_CHARACTERISTICS: [service: string, characteristic: string][] = [
  ['18f0', '2af1'], // most Chinese thermal printers
  ['e7810a71-73ae-499d-8c15-faa9aef0c3f2', 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'],
  ['49535343-fe7d-4ae5-8fa9-9fafd205e455', '49535343-8841-43f4-a8d4-ecbe34729bb3'], // ISSC / Microchip
  ['ff00', 'ff02'],
  ['ffe0', 'ffe1'], // HM-10 style modules
  ['fff0', 'fff2'],
];

const writable = (c: BleCharacteristic) => !!(c.properties?.Write || c.properties?.WriteWithoutResponse);

/** Services every BLE device has, never the print data. */
const GENERIC_SERVICES = new Set(['1800', '1801', '180a', '180f']);

/** The characteristic to send print data to, or null when the device has none. */
export function pickWriteTarget(characteristics: BleCharacteristic[] | undefined): WriteTarget | null {
  const all = (characteristics ?? []).filter(writable);
  const target = (c: BleCharacteristic): WriteTarget => ({
    service: c.service,
    characteristic: c.characteristic,
    // without response is much faster, and every printer module that offers it handles it
    withResponse: !c.properties.WriteWithoutResponse,
  });
  for (const [svc, chr] of KNOWN_PRINTER_CHARACTERISTICS) {
    const c = all.find((x) => shortUuid(x.service) === svc && shortUuid(x.characteristic) === chr);
    if (c) return target(c);
  }
  const other = all.find((x) => !GENERIC_SERVICES.has(shortUuid(x.service)));
  return other ? target(other) : null;
}

/** Splits print data into pieces that fit one Bluetooth packet. */
export function chunks(bytes: Uint8Array, size: number): number[][] {
  const n = Math.max(1, Math.floor(size));
  const out: number[][] = [];
  for (let i = 0; i < bytes.length; i += n) out.push(Array.from(bytes.subarray(i, i + n)));
  return out;
}

/**
 * Bytes per write. The default BLE packet carries 20 bytes; after asking for a larger MTU, Android
 * gets MTU − 3. Printers often lose data with very large writes, so it stays at 180 or less.
 */
export function chunkSize(mtu: number | null | undefined): number {
  if (!mtu || mtu <= 23) return 20;
  return Math.min(180, mtu - 3);
}

/** Sends the pieces one after another, pausing between them so the printer's buffer keeps up. */
export async function sendInChunks(
  bytes: Uint8Array,
  size: number,
  write: (piece: number[]) => Promise<void>,
  pauseMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
) {
  for (const piece of chunks(bytes, size)) {
    await write(piece);
    if (pauseMs > 0) await sleep(pauseMs);
  }
}

const PRINTER_NAME = /print|pos|^mtp|^mpt|^pt-?\d|^rpp|^xp-|^gp-|goojprt|rongta|zjiang|^p58|^p80|^bt-?\d|thermal|receipt|^inner/i;

export function looksLikePrinter(name: string | undefined | null): boolean {
  return !!name && PRINTER_NAME.test(name.trim());
}

export interface Found {
  id: string;
  name: string;
  rssi: number;
}

/** Nearby devices for the list: named ones only, printers first, then by signal. */
export function sortFound(found: Found[]): Found[] {
  const byId = new Map<string, Found>();
  for (const f of found) if (f.name) byId.set(f.id, f);
  return [...byId.values()].sort((a, b) => Number(looksLikePrinter(b.name)) - Number(looksLikePrinter(a.name)) || b.rssi - a.rssi);
}
