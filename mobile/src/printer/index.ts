/**
 * Printing a receipt: on the Bluetooth receipt printer chosen in Settings (as ESC/POS, the same bytes
 * the desktop sends), otherwise through the phone's print service.
 */
import { escpos, type ReceiptDoc } from '@chimppos/core';
import { printHtml } from '../lib/print';
import { receiptHtml } from '../lib/receiptHtml';
import { bluetooth } from './bluetooth';
import { loadPrinter, type PrinterConfig } from './settings';
import type { Connected } from './transport';

export { bluetooth } from './bluetooth';
export * from './settings';

let link: { id: string; c: Connected } | null = null;
/** one print job at a time, so two receipts never interleave */
let queue: Promise<unknown> = Promise.resolve();

async function connected(id: string): Promise<Connected> {
  if (link?.id === id) return link.c;
  if (link) await bluetooth.disconnect(link.id);
  link = null;
  const c = await bluetooth.connect(id);
  link = { id, c };
  return c;
}

/** Sends bytes to the Bluetooth printer, connecting (again) when needed. */
export function sendToPrinter(id: string, bytes: Uint8Array): Promise<void> {
  const job = queue.then(async () => {
    const why = await bluetooth.unavailable();
    if (why) throw new Error(why);
    try {
      await bluetooth.write(id, await connected(id), bytes);
    } catch {
      // the printer may have been switched off and on, or wandered out of reach: try once more
      link = null;
      await bluetooth.disconnect(id);
      try {
        await bluetooth.write(id, await connected(id), bytes);
      } catch (e) {
        link = null;
        throw new Error(`The printer did not answer. Check it is switched on, has paper and is near the phone. (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  });
  queue = job.catch(() => undefined);
  return job;
}

/** Forgets the connection (after choosing another printer). */
export async function dropConnection() {
  if (link) await bluetooth.disconnect(link.id);
  link = null;
}

export async function printReceipt(doc: ReceiptDoc, title: string, opts: { openDrawer?: boolean } = {}) {
  const cfg = await loadPrinter();
  if (!cfg.bluetooth) return printHtml(receiptHtml(doc, title));
  return sendToPrinter(cfg.bluetooth.id, escpos.encode(doc, { width: cfg.width, drawer: opts.openDrawer && cfg.drawer ? 2 : null }));
}

/**
 * What to do as soon as a sale is done: print the receipt (when set to print automatically) and open
 * the cash drawer on a cash sale (when one is plugged into the printer). Nothing for the phone's print
 * service, which always asks first.
 */
export function afterSale(cfg: PrinterConfig, doc: ReceiptDoc, cash: boolean): Promise<void> | null {
  if (!cfg.bluetooth) return null;
  const drawer = cfg.drawer && cash ? 2 : null;
  if (!cfg.autoPrint && !drawer) return null;
  return sendToPrinter(cfg.bluetooth.id, escpos.encode(cfg.autoPrint ? doc : null, { width: cfg.width, drawer }));
}

export function testPage(name: string, width: 58 | 80): ReceiptDoc {
  const cols = escpos.columns(width);
  return {
    testId: 'test-page',
    blocks: [
      { t: 'text', text: 'ChimpPOS', align: 'center', big: true },
      { t: 'text', text: 'Printer test', align: 'center' },
      { t: 'rule' },
      { t: 'pair', left: 'Printer', right: name || 'Bluetooth printer' },
      { t: 'pair', left: 'Paper', right: `${width} mm, ${cols} characters` },
      { t: 'text', text: '1234567890'.repeat(Math.ceil(cols / 10)).slice(0, cols) },
      { t: 'pair', left: 'Total', right: '$12.34', bold: true },
      { t: 'rule' },
      { t: 'qr', data: 'https://chimppos.example/test', alt: 'Test QR code' },
      { t: 'text', text: 'If the numbers above fill one line exactly, the paper width is right.', align: 'center' },
    ],
  };
}
