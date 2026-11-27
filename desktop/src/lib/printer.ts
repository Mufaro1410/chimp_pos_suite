/**
 * The receipt printer of this computer.
 *
 * "dialog" prints through the operating system's print dialog (works everywhere, including in a browser).
 * The other modes send ESC/POS straight to a thermal printer, with no dialog, through the desktop shell:
 *  - network: a printer on the LAN (raw TCP, usually port 9100)
 *  - system:  a printer installed in Windows / CUPS, sent as a raw job
 *  - device:  a USB or serial device (e.g. /dev/usb/lp0, COM3)
 */
import { useCallback, useEffect, useState } from 'react';
import { encode, type PaperWidth } from './escpos';
import { isTauri } from './platform';
import type { Doc } from './receipt-doc';

export type PrinterMode = 'dialog' | 'network' | 'system' | 'device';

export interface PrinterSettings {
  mode: PrinterMode;
  host: string;
  port: string;
  printerName: string;
  devicePath: string;
  width: PaperWidth;
  /** print the receipt by itself when a sale completes */
  autoPrint: boolean;
  /** open the cash drawer when a sale takes cash */
  openDrawer: boolean;
  drawerPin: 2 | 5;
}

export const DEFAULT_PRINTER: PrinterSettings = {
  mode: 'dialog', host: '', port: '9100', printerName: '', devicePath: '', width: 80, autoPrint: false, openDrawer: false, drawerPin: 2,
};

// One printer per computer, whichever shop is signed in.
const KEY = 'chimppos.printer.v1';
const EVENT = 'chimppos-printer-changed';

export function loadPrinter(): PrinterSettings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULT_PRINTER, ...(JSON.parse(raw) as Partial<PrinterSettings>) } : DEFAULT_PRINTER;
  } catch {
    return DEFAULT_PRINTER;
  }
}

export function savePrinter(s: PrinterSettings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event(EVENT));
}

export function usePrinterSettings(): [PrinterSettings, (s: PrinterSettings) => void] {
  const [s, setS] = useState(loadPrinter);
  useEffect(() => {
    const on = () => setS(loadPrinter());
    window.addEventListener(EVENT, on);
    window.addEventListener('storage', on);
    return () => { window.removeEventListener(EVENT, on); window.removeEventListener('storage', on); };
  }, []);
  const save = useCallback((n: PrinterSettings) => { savePrinter(n); setS(n); }, []);
  return [s, save];
}

/** Direct printing needs the desktop app (a browser cannot reach printers). */
export const canPrintDirect = () => isTauri();

export type PrinterTarget =
  | { kind: 'network'; host: string; port: number }
  | { kind: 'system'; name: string }
  | { kind: 'device'; path: string };

/** Where to send ESC/POS, or null when the print dialog is used. */
export function targetOf(s: PrinterSettings): PrinterTarget | null {
  if (!canPrintDirect()) return null;
  if (s.mode === 'network' && s.host.trim()) return { kind: 'network', host: s.host.trim(), port: Number(s.port) || 9100 };
  if (s.mode === 'system' && s.printerName.trim()) return { kind: 'system', name: s.printerName.trim() };
  if (s.mode === 'device' && s.devicePath.trim()) return { kind: 'device', path: s.devicePath.trim() };
  return null;
}

async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
  return tauriInvoke<T>(cmd, args);
}

export async function sendRaw(target: PrinterTarget, bytes: Uint8Array): Promise<void> {
  try {
    await invoke('printer_send', { target, data: Array.from(bytes) });
  } catch (e) {
    throw new Error(`The receipt printer did not respond: ${typeof e === 'string' ? e : e instanceof Error ? e.message : String(e)}`);
  }
}

/** Printers installed on this computer (Windows / CUPS). */
export async function listSystemPrinters(): Promise<string[]> {
  if (!canPrintDirect()) return [];
  return invoke<string[]>('printer_list', {});
}

/**
 * Prints a document: straight to the thermal printer when one is set up, otherwise through the print
 * dialog (`dialog` renders the HTML version). `drawer` opens the cash drawer first (direct printers only).
 */
export async function printDoc(doc: Doc, dialog: () => Promise<void> | void, opts: { drawer?: boolean } = {}, s: PrinterSettings = loadPrinter()) {
  const target = targetOf(s);
  if (!target) return dialog();
  await sendRaw(target, encode(doc, { width: s.width, drawer: opts.drawer && s.openDrawer ? s.drawerPin : null }));
}

/** Opens the cash drawer through the receipt printer (does nothing without a direct printer). */
export async function openCashDrawer(s: PrinterSettings = loadPrinter()): Promise<boolean> {
  const target = targetOf(s);
  if (!target) return false;
  await sendRaw(target, encode(null, { width: s.width, drawer: s.drawerPin, cut: false }));
  return true;
}
