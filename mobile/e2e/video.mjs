// Fake camera footage for the end-to-end tests: Chromium plays a .y4m file as the webcam
// (--use-file-for-fake-video-capture), so the app's real camera scanner reads a real barcode.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const W = 640;
const H = 480;
const WHITE = 235;
const BLACK = 16;

function y4m(path, draw) {
  const y = Buffer.alloc(W * H, WHITE);
  draw((x0, y0, w, h) => {
    for (let yy = Math.max(0, y0); yy < Math.min(H, y0 + h); yy++) y.fill(BLACK, yy * W + Math.max(0, x0), yy * W + Math.min(W, x0 + w));
  });
  const chroma = Buffer.alloc((W / 2) * (H / 2) * 2, 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, chroma]);
  // a few identical frames; Chromium loops the file
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), frame, frame, frame, frame, frame]));
}

/** The 13th digit of an EAN-13. */
export function eanCheck(twelve) {
  const sum = [...twelve].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function eanModules(code) {
  const d = [...code].map(Number);
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (PARITY[d[0]][i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return bits + '101';
}

/** A camera view of an EAN-13 barcode. */
export function eanVideo(path, code) {
  const bits = eanModules(code);
  const m = 4;
  const x0 = Math.floor((W - bits.length * m) / 2);
  y4m(path, (rect) => {
    [...bits].forEach((b, i) => { if (b === '1') rect(x0 + i * m, 120, m, 240); });
  });
}

/** A camera view of a QR code holding `text`. */
export function qrVideo(path, text) {
  const require = createRequire(import.meta.url);
  const QRCode = require('qrcode');
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const m = Math.floor(400 / (n + 8));
  const x0 = Math.floor((W - n * m) / 2);
  const y0 = Math.floor((H - n * m) / 2);
  y4m(path, (rect) => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.modules.get(x, y)) rect(x0 + x * m, y0 + y * m, m, m);
  });
}
