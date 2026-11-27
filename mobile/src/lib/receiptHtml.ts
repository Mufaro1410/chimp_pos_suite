/**
 * The receipt (described once in @chimppos/core) as HTML, for the phone's print dialog and for
 * sharing as a PDF. The QR code is drawn as SVG so it needs no network or image file.
 */
import QRCode from 'qrcode';
import type { ReceiptBlock, ReceiptDoc } from '@chimppos/core';

/** The QR code's dark modules as one SVG path, plus its size in modules. */
export function qrPath(data: string): { size: number; path: string } {
  const qr = QRCode.create(data, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  let path = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (qr.modules.get(x, y)) path += `M${x} ${y}h1v1h-1z`;
    }
  }
  return { size: n, path };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function block(b: ReceiptBlock): string {
  switch (b.t) {
    case 'text':
      return `<div class="${[b.align === 'center' ? 'c' : '', b.bold ? 'b' : '', b.big ? 'big' : ''].join(' ')}">${esc(b.text)}</div>`;
    case 'pair':
      return `<div class="pair ${b.bold ? 'b' : ''} ${b.big ? 'big' : ''}"><span>${esc(b.left)}</span><span>${esc(b.right)}</span></div>`;
    case 'rule':
      return '<hr/>';
    case 'banner':
      return `<div class="banner">${b.lines.map((l, i) => `<div class="${i === 0 ? 'big' : ''}">${esc(l)}</div>`).join('')}</div>`;
    case 'qr': {
      const { size, path } = qrPath(b.data);
      return `<div class="c"><svg role="img" aria-label="${esc(b.alt)}" viewBox="-2 -2 ${size + 4} ${size + 4}" width="150" height="150" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${size + 4}" height="${size + 4}" fill="#fff"/><path d="${path}" fill="#000"/></svg></div>`;
    }
  }
}

export function receiptHtml(doc: ReceiptDoc, title: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/><title>${esc(title)}</title><style>
body{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;color:#000;margin:0;padding:12px;}
.r{max-width:300px;margin:0 auto}.c{text-align:center}.b{font-weight:700}.big{font-size:15px;font-weight:700}
.pair{display:flex;justify-content:space-between;gap:8px}.pair span:last-child{text-align:right;white-space:nowrap}
hr{border:0;border-top:1px dashed #000;margin:6px 0}.banner{border:2px solid #000;padding:4px;margin:6px 0;text-align:center}
@page{margin:8mm}</style></head><body><div class="r" data-testid="${doc.testId}">${doc.blocks.map(block).join('\n')}</div></body></html>`;
}
