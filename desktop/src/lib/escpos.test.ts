import type { FiscalDocument, Sale } from '@chimppos/core';
import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { ascii, columns, encode, pairLines, wrap } from './escpos';
import { saleReceipt } from './receipt-doc';
import { fixtures } from './escpos.fixtures';

/** Reads ESC/POS back like a printer: text lines (with the size they print at), raster images, drawer, cut. */
function decode(bytes: Uint8Array) {
  const lines: { text: string; big: boolean; bold: boolean; align: number }[] = [];
  const images: { w: number; h: number; data: Uint8Array }[] = [];
  let drawer: number | null = null;
  let cut = false;
  let inited = false;
  let big = false, bold = false, align = 0, cur = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]!;
    if (b === 0x1b) {
      const c = bytes[i + 1];
      if (c === 0x40) { inited = true; i += 2; continue; }
      if (c === 0x61) { align = bytes[i + 2]!; i += 3; continue; }
      if (c === 0x45) { bold = bytes[i + 2] === 1; i += 3; continue; }
      if (c === 0x70) { drawer = bytes[i + 2] === 1 ? 5 : 2; i += 5; continue; }
      if (c === 0x64) { i += 3; continue; }
      throw new Error(`unknown ESC ${c} at ${i}`);
    }
    if (b === 0x1d) {
      const c = bytes[i + 1];
      if (c === 0x21) { big = bytes[i + 2] === 0x11; i += 3; continue; }
      if (c === 0x56) { cut = true; i += 4; continue; }
      if (c === 0x76) {
        const xb = bytes[i + 4]! + (bytes[i + 5]! << 8);
        const h = bytes[i + 6]! + (bytes[i + 7]! << 8);
        images.push({ w: xb * 8, h, data: bytes.slice(i + 8, i + 8 + xb * h) });
        i += 8 + xb * h;
        continue;
      }
      throw new Error(`unknown GS ${c} at ${i}`);
    }
    if (b === 0x0a) { lines.push({ text: cur, big, bold, align }); cur = ''; i++; continue; }
    if (b < 0x20 || b > 0x7e) throw new Error(`non-printable byte ${b} at ${i}`);
    cur += String.fromCharCode(b);
    i++;
  }
  return { inited, lines, images, drawer, cut };
}

const { sale, fiscal, shop } = fixtures;

describe('text helpers', () => {
  it('turns typographic and accented characters into plain ASCII', () => {
    expect(ascii('2 × ZWG 120.38 · café – “ok” ’s …')).toBe('2 x ZWG 120.38 - cafe - "ok" \'s ...');
    expect(ascii('日本')).toBe('??');
  });
  it('wraps words, splitting a word longer than a line', () => {
    expect(wrap('one two three', 7)).toEqual(['one two', 'three']);
    expect(wrap('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
  });
  it('lays a pair out on one line, or the amount on its own line when they do not fit', () => {
    expect(pairLines('TOTAL', '$9.00', 16)).toEqual(['TOTAL      $9.00']);
    expect(pairLines('Mobile money (tendered $100.00)', '$99.99', 20)).toEqual(['Mobile money', '(tendered $100.00)', '              $99.99']);
  });
});

describe.each([58, 80] as const)('a fiscal ZiG receipt on %imm paper', (width) => {
  const doc = saleReceipt({ sale, shop, fiscal, cashier: 'Chipo Ndlovu' });
  const out = decode(encode(doc, { width, drawer: 2 }));
  const cols = columns(width);

  it('initialises, opens the drawer first, then cuts at the end', () => {
    expect(out.inited).toBe(true);
    expect(out.drawer).toBe(2);
    expect(out.cut).toBe(true);
  });
  it('fits every line on the paper (large text at half the width)', () => {
    for (const l of out.lines) expect(l.text.length, l.text).toBeLessThanOrEqual(l.big ? cols / 2 : cols);
  });
  it('keeps the verification code and the title on one line each', () => {
    expect(out.lines.some((l) => l.text.trim() === 'A1B2-C3D4-E5F6-A7B8')).toBe(true);
    expect(out.lines.some((l) => l.text.trim() === 'FISCAL TAX INVOICE (SIMULATED)')).toBe(true);
    expect(out.lines.some((l) => l.text.trim() === '*** SIMULATION ***')).toBe(true);
  });
  it('prints the simulation warning, the totals, the VAT and the verification code', () => {
    // large text wraps at half the width, so compare with line breaks ignored
    const all = out.lines.map((l) => l.text.trim()).join(' ').replace(/\s+/g, ' ');
    expect(all).toContain('NOT A FISCAL TAX INVOICE');
    expect(all).toContain('FISCAL TAX INVOICE (SIMULATED)');
    expect(all).toContain('1 USD = 26.75 ZWG');
    expect(all).toContain('TOTAL ZWG 361.14');
    expect(all).toContain('Change ZWG 38.86');
    expect(all).toContain('A1B2-C3D4-E5F6-A7B8');
    expect(all).toContain('2 x ZWG 120.38');
  });
  it('prints the QR code as an image that matches the link', () => {
    expect(out.images).toHaveLength(1);
    const img = out.images[0]!;
    expect(img.w).toBeLessThanOrEqual(width === 80 ? 576 : 384);
    const qr = QRCode.create(fiscal.qr_link, { errorCorrectionLevel: 'M' });
    const n = qr.modules.size;
    const scale = img.h / (n + 4);
    expect(Number.isInteger(scale)).toBe(true);
    const px = (x: number, y: number) => ((img.data[y * (img.w / 8) + (x >> 3)]! >> (7 - (x & 7))) & 1) === 1;
    for (let my = 0; my < n; my++) for (let mx = 0; mx < n; mx++) {
      expect(px((mx + 2) * scale + 1, (my + 2) * scale + 1)).toBe(qr.modules.get(my, mx) === 1);
    }
  });
});

describe('drawer only', () => {
  it('opens the drawer on pin 5 without printing or cutting', () => {
    const out = decode(encode(null, { width: 80, drawer: 5, cut: false }));
    expect(out.drawer).toBe(5);
    expect(out.cut).toBe(false);
    expect(out.lines).toHaveLength(0);
  });
});
