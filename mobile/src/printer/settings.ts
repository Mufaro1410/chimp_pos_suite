/** Which printer this phone prints receipts on. Kept on the phone (not per shop or user). */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

export interface PrinterConfig {
  /** a Bluetooth receipt printer, or null for the phone's own print service */
  bluetooth: { id: string; name: string } | null;
  width: 58 | 80;
  /** print each receipt as soon as the sale is done */
  autoPrint: boolean;
  /** pulse the cash drawer plugged into the printer on cash sales */
  drawer: boolean;
}

export const KEY = 'chimppos.mobile.printer.v1';
export const DEFAULT_PRINTER: PrinterConfig = { bluetooth: null, width: 58, autoPrint: false, drawer: false };

let current: PrinterConfig = DEFAULT_PRINTER;
let loaded = false;
const listeners = new Set<() => void>();

export function parsePrinter(raw: string | null): PrinterConfig {
  if (!raw) return DEFAULT_PRINTER;
  try {
    const v = JSON.parse(raw) as Partial<PrinterConfig>;
    const bt = v.bluetooth && typeof v.bluetooth.id === 'string' ? { id: v.bluetooth.id, name: String(v.bluetooth.name ?? '') } : null;
    return { bluetooth: bt, width: v.width === 80 ? 80 : 58, autoPrint: !!v.autoPrint && !!bt, drawer: !!v.drawer && !!bt };
  } catch {
    return DEFAULT_PRINTER;
  }
}

export async function loadPrinter(): Promise<PrinterConfig> {
  if (!loaded) {
    current = parsePrinter(await AsyncStorage.getItem(KEY).catch(() => null));
    loaded = true;
    listeners.forEach((l) => l());
  }
  return current;
}

export function printerConfig() {
  return current;
}

export async function savePrinter(next: PrinterConfig) {
  current = parsePrinter(JSON.stringify(next));
  loaded = true;
  listeners.forEach((l) => l());
  await AsyncStorage.setItem(KEY, JSON.stringify(current));
}

export function usePrinterConfig(): PrinterConfig {
  if (!loaded) void loadPrinter();
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => current,
  );
}
