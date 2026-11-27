/**
 * ESC/POS encoding for thermal receipt printers (Epson TM, Xprinter, Rongta, Bixolon, … in ESC/POS mode).
 *
 * Text is plain ASCII (other characters are transliterated) so it prints the same on every code
 * page. The QR code is sent as a raster image (GS v 0), which almost every ESC/POS printer
 * supports, unlike the native QR command.
 *
 * Shared by the desktop (USB, network and system printers) and the phone (Bluetooth printers).
 */
import QRCode from 'qrcode';
import type { ReceiptBlock as Block, ReceiptDoc as Doc } from './receipt';

export type PaperWidth = 58 | 80;

export interface EscPosOptions {
  width: PaperWidth;
  /** feed and cut the paper at the end (default true) */
  cut?: boolean;
  /** open the cash drawer first: connector pin 2 or 5 */
  drawer?: 2 | 5 | null;
}

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/** Characters per line in the normal font. */
export const columns = (w: PaperWidth) => (w === 80 ? 48 : 32);
/** Printable dots across the paper (203 dpi printers). */
const dots = (w: PaperWidth) => (w === 80 ? 576 : 384);

const SUBST: Record<string, string> = {
  '×': 'x', '·': '-', '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...',
  ' ': ' ', ' ': ' ', '€': 'EUR', '£': 'GBP', '•': '*',
};

/** Plain printable ASCII. */
export function ascii(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFKD')) {
    if (SUBST[ch] !== undefined) out += SUBST[ch];
    else if (/[̀-ͯ]/.test(ch)) continue; // accents left over from NFKD
    else if (ch >= ' ' && ch <= '~') out += ch;
    else out += '?';
  }
  return out;
}

/** Word-wraps to `width`, breaking words longer than a line. */
export function wrap(s: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(' ')) {
    let w = word;
    while (w.length > width) {
      if (line) { lines.push(line); line = ''; }
      lines.push(w.slice(0, width));
      w = w.slice(width);
    }
    if (!line) line = w;
    else if (line.length + 1 + w.length <= width) line += ` ${w}`;
    else { lines.push(line); line = w; }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

/** "left ........ right" on one line, or left wrapped with right on its own line when they do not fit. */
export function pairLines(left: string, right: string, width: number): string[] {
  if (left.length + 1 + right.length <= width) return [left + ' '.repeat(width - left.length - right.length) + right];
  const ls = wrap(left, width);
  const r = right.length > width ? wrap(right, width) : [right.padStart(width)];
  return [...ls, ...r];
}

class Bytes {
  parts: number[] = [];
  push(...b: number[]) { this.parts.push(...b); return this; }
  text(s: string) { for (const ch of s) this.parts.push(ch.charCodeAt(0) & 0x7f); return this; }
  line(s: string) { return this.text(s).push(LF); }
  align(a: 'left' | 'center' | 'right') { return this.push(ESC, 0x61, a === 'left' ? 0 : a === 'center' ? 1 : 2); }
  bold(on: boolean) { return this.push(ESC, 0x45, on ? 1 : 0); }
  /** double width and height */
  big(on: boolean) { return this.push(GS, 0x21, on ? 0x11 : 0x00); }
  bytes() { return Uint8Array.from(this.parts); }
}

/** QR code as a raster image (GS v 0), centred. */
function qrRaster(out: Bytes, data: string, width: PaperWidth) {
  const qr = QRCode.create(data, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const quiet = 2;
  const scale = Math.max(2, Math.min(8, Math.floor((dots(width) * 0.6) / (n + 2 * quiet))));
  const px = (n + 2 * quiet) * scale;
  const rowBytes = Math.ceil(px / 8);
  out.align('center').push(GS, 0x76, 0x30, 0, rowBytes & 0xff, rowBytes >> 8, px & 0xff, px >> 8);
  for (let y = 0; y < px; y++) {
    const my = Math.floor(y / scale) - quiet;
    for (let bx = 0; bx < rowBytes; bx++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = bx * 8 + bit;
        const mx = Math.floor(x / scale) - quiet;
        const dark = x < px && mx >= 0 && my >= 0 && mx < n && my < n && qr.modules.get(my, mx);
        if (dark) byte |= 0x80 >> bit;
      }
      out.push(byte);
    }
  }
  out.push(LF);
}

function block(out: Bytes, b: Block, width: PaperWidth) {
  const cols = columns(width);
  switch (b.t) {
    case 'rule':
      out.align('left').line('-'.repeat(cols));
      break;
    case 'text': {
      const t = ascii(b.text);
      // large text that would wrap at double width prints bold at normal size instead (a code or a
      // title stays on one line)
      const big = !!b.big && t.length <= Math.floor(cols / 2);
      const c = big ? Math.floor(cols / 2) : cols;
      out.align(b.align === 'center' ? 'center' : 'left').bold(!!b.bold || !!b.big).big(big);
      for (const l of wrap(t, c)) out.line(l);
      out.big(false).bold(false);
      break;
    }
    case 'pair': {
      const left = ascii(b.left), right = ascii(b.right);
      const big = !!b.big && left.length + 1 + right.length <= Math.floor(cols / 2);
      const c = big ? Math.floor(cols / 2) : cols;
      out.align('left').bold(!!b.bold || !!b.big).big(big);
      for (const l of pairLines(left, right, c)) out.line(l);
      out.big(false).bold(false);
      break;
    }
    case 'banner': {
      out.align('left').line('='.repeat(cols)).align('center');
      b.lines.forEach((l, i) => {
        const t = ascii(l);
        const big = i === 0 && t.length <= Math.floor(cols / 2);
        out.bold(i === 0).big(big);
        for (const w of wrap(t, big ? Math.floor(cols / 2) : cols)) out.line(w);
        out.big(false).bold(false);
      });
      out.align('left').line('='.repeat(cols));
      break;
    }
    case 'qr':
      qrRaster(out, b.data, width);
      break;
  }
}

/** Opens the cash drawer (pulse on pin 2 or 5). */
export function drawerPulse(pin: 2 | 5 = 2): number[] {
  return [ESC, 0x70, pin === 5 ? 1 : 0, 25, 250];
}

/** Encodes a document (or nothing, to only open the drawer). */
export function encode(doc: Doc | null, o: EscPosOptions): Uint8Array {
  const out = new Bytes().push(ESC, 0x40); // initialise
  if (o.drawer) out.push(...drawerPulse(o.drawer));
  if (doc) {
    for (const b of doc.blocks) block(out, b, o.width);
    if (o.cut !== false) out.push(ESC, 0x64, 4, GS, 0x56, 66, 0); // feed 4 lines, partial cut
  }
  return out.bytes();
}
