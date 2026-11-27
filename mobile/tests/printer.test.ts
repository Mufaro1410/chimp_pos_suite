import { escpos } from '@chimppos/core';
import { describe, expect, it, vi } from 'vitest';
import { chunkSize, chunks, looksLikePrinter, pickWriteTarget, sendInChunks, shortUuid, sortFound, type BleCharacteristic } from '../src/printer/ble';

vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null, setItem: async () => undefined } }));
const { parsePrinter, DEFAULT_PRINTER } = await import('../src/printer/settings');

const W = { Write: 'Write' };
const WNR = { WriteWithoutResponse: 'WriteWithoutResponse' };
const ch = (service: string, characteristic: string, properties: BleCharacteristic['properties']): BleCharacteristic => ({ service, characteristic, properties });

describe('choosing where to send print data', () => {
  it('treats short and long forms of a standard UUID alike', () => {
    expect(shortUuid('000018F0-0000-1000-8000-00805F9B34FB')).toBe('18f0');
    expect(shortUuid('18F0')).toBe('18f0');
    expect(shortUuid('49535343-FE7D-4AE5-8FA9-9FAFD205E455')).toBe('49535343-fe7d-4ae5-8fa9-9fafd205e455');
  });

  it('prefers the usual printer characteristic over other writable ones', () => {
    const t = pickWriteTarget([
      ch('1800', '2a00', W), // device name: never
      ch('ffe0', 'ffe1', { ...W, ...WNR }),
      ch('000018f0-0000-1000-8000-00805f9b34fb', '00002af1-0000-1000-8000-00805f9b34fb', W),
    ]);
    expect(t).toEqual({ service: '000018f0-0000-1000-8000-00805f9b34fb', characteristic: '00002af1-0000-1000-8000-00805f9b34fb', withResponse: true });
  });

  it('writes without response when the printer allows it', () => {
    expect(pickWriteTarget([ch('18f0', '2af1', { ...W, ...WNR })])?.withResponse).toBe(false);
  });

  it('falls back to any writable characteristic outside the standard services', () => {
    expect(pickWriteTarget([ch('1801', '2a05', W), ch('abcd', 'abce', WNR)])).toEqual({ service: 'abcd', characteristic: 'abce', withResponse: false });
  });

  it('finds nothing on a device with no writable characteristic', () => {
    expect(pickWriteTarget([ch('180f', '2a19', { Read: 'Read', Notify: 'Notify' })])).toBeNull();
    expect(pickWriteTarget(undefined)).toBeNull();
  });
});

describe('sending', () => {
  it('splits bytes into pieces and keeps every byte in order', async () => {
    const bytes = Uint8Array.from({ length: 45 }, (_, i) => i);
    expect(chunks(bytes, 20).map((c) => c.length)).toEqual([20, 20, 5]);
    const got: number[] = [];
    const sleeps: number[] = [];
    await sendInChunks(bytes, 20, async (p) => { got.push(...p); }, 15, async (ms) => { sleeps.push(ms); });
    expect(got).toEqual(Array.from(bytes));
    expect(sleeps).toEqual([15, 15, 15]);
  });

  it('uses 20-byte pieces unless a bigger MTU was agreed, and never more than 180', () => {
    expect(chunkSize(null)).toBe(20);
    expect(chunkSize(23)).toBe(20);
    expect(chunkSize(185)).toBe(180);
    expect(chunkSize(100)).toBe(97);
    expect(chunkSize(512)).toBe(180);
  });

  it('a whole receipt with its QR code goes through intact', async () => {
    const doc = { testId: 'r', blocks: [{ t: 'text' as const, text: 'Phone Shop', align: 'center' as const }, { t: 'pair' as const, left: 'Bread', right: '$1.10' }, { t: 'qr' as const, data: 'https://example.com/v?x=1', alt: 'QR' }] };
    const bytes = escpos.encode(doc, { width: 58 });
    const got: number[] = [];
    await sendInChunks(bytes, chunkSize(185), async (p) => { got.push(...p); }, 0);
    expect(Uint8Array.from(got)).toEqual(bytes);
    expect(String.fromCharCode(...got.filter((b) => b >= 32 && b < 127))).toContain('Phone Shop');
  });
});

describe('the list of nearby devices', () => {
  it('recognises common receipt printer names', () => {
    for (const n of ['MTP-II', 'PT-210', 'RPP02N', 'XP-P323B', 'BlueTooth Printer', 'Goojprt PT-200', 'InnerPrinter', 'POS-5802']) expect(looksLikePrinter(n)).toBe(true);
    for (const n of ['Galaxy Buds', 'JBL Flip 5', 'Mi Band', '']) expect(looksLikePrinter(n)).toBe(false);
  });

  it('drops unnamed devices and repeats, and lists printers first', () => {
    const list = sortFound([
      { id: 'a', name: 'JBL Flip 5', rssi: -40 },
      { id: 'b', name: '', rssi: -30 },
      { id: 'c', name: 'MTP-II', rssi: -80 },
      { id: 'c', name: 'MTP-II', rssi: -70 },
      { id: 'd', name: 'PT-210', rssi: -60 },
    ]);
    expect(list.map((f) => f.id)).toEqual(['d', 'c', 'a']);
  });
});

describe('printer settings', () => {
  it('reads saved settings and ignores nonsense', () => {
    expect(parsePrinter(null)).toEqual(DEFAULT_PRINTER);
    expect(parsePrinter('not json')).toEqual(DEFAULT_PRINTER);
    expect(parsePrinter(JSON.stringify({ bluetooth: { id: 'X', name: 'MTP-II' }, width: 80, autoPrint: true, drawer: true })))
      .toEqual({ bluetooth: { id: 'X', name: 'MTP-II' }, width: 80, autoPrint: true, drawer: true });
    // automatic printing and the drawer need a Bluetooth printer
    expect(parsePrinter(JSON.stringify({ bluetooth: null, width: 33, autoPrint: true, drawer: true }))).toEqual(DEFAULT_PRINTER);
  });
});
