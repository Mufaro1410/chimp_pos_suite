import type { FiscalDayReport, FiscalDocument } from '@chimppos/core';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { printDoc, type PrinterSettings } from '../lib/printer';
import { creditNote, saleReceipt, zReport, type Block, type Doc, type ReceiptShop, type SaleReceiptInput } from '../lib/receipt-doc';

export type { ReceiptShop };

export async function qrDataUrl(link: string): Promise<string> {
  return QRCode.toDataURL(link, { margin: 1, width: 180, errorCorrectionLevel: 'M' });
}

export function useQr(link: string | null | undefined) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (link) void qrDataUrl(link).then((s) => live && setSrc(s));
    return () => { live = false; };
  }, [link]);
  return src;
}

const qrOf = (doc: Doc) => doc.blocks.find((b): b is Extract<Block, { t: 'qr' }> => b.t === 'qr') ?? null;

function BlockView({ b, qrSrc }: { b: Block; qrSrc: string | null }) {
  switch (b.t) {
    case 'rule':
      return <hr />;
    case 'text':
      return <div className={[b.align === 'center' ? 'c' : '', b.big ? 'big' : '', b.bold ? 'b' : ''].join(' ').trim() || undefined} data-testid={b.testId}>{b.text}</div>;
    case 'pair':
      return <div className={b.big ? 'ln big' : 'ln'}><span>{b.left}</span><span>{b.right}</span></div>;
    case 'banner':
      return <div className="c sim-banner">{b.lines.map((l, i) => <div key={i} className={i === 0 ? 'big' : undefined}>{l}</div>)}</div>;
    case 'qr':
      return qrSrc ? <div className="c"><img src={qrSrc} alt={b.alt} width={150} height={150} /></div> : null;
  }
}

/** A receipt, credit note or report, as it prints (HTML version). */
export function ReceiptView({ doc, qrSrc }: { doc: Doc; qrSrc?: string | null }) {
  const own = useQr(qrSrc === undefined ? qrOf(doc)?.data : null);
  const qr = qrSrc ?? own;
  return (
    <div className="receipt" data-testid={doc.testId}>
      {doc.blocks.map((b, i) => <BlockView key={i} b={b} qrSrc={qr} />)}
    </div>
  );
}

export function Receipt(props: SaleReceiptInput & { qrSrc?: string | null }) {
  return <ReceiptView doc={saleReceipt(props)} qrSrc={props.qrSrc} />;
}

export function CreditNoteReceipt({ doc, shop }: { doc: FiscalDocument; shop: ReceiptShop }) {
  return <ReceiptView doc={creditNote(doc, shop)} />;
}

export function ZReportView({ r }: { r: FiscalDayReport }) {
  return <ReceiptView doc={zReport(r)} />;
}

/** Print dialog with only this document on the page. */
async function printHtml(doc: Doc) {
  const q = qrOf(doc);
  const qr = q ? await qrDataUrl(q.data).catch(() => null) : null;
  let host = document.getElementById('print-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'print-root';
    document.body.appendChild(host);
  }
  // A fresh container per print job, so overlapping prints never share a React root.
  for (const old of Array.from(host.children)) (old as HTMLElement).style.display = 'none';
  const box = document.createElement('div');
  host.appendChild(box);
  const root = createRoot(box);
  flushSync(() => root.render(<ReceiptView doc={doc} qrSrc={qr} />));
  document.body.classList.add('printing');
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    if (box.parentNode === host && host.lastElementChild === box) document.body.classList.remove('printing');
    root.unmount();
    box.remove();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
  // Some webviews do not fire afterprint: clean up anyway.
  setTimeout(done, 1500);
}

/** Prints a document on the receipt printer (or through the print dialog). Rejects if the printer fails. */
export function printDocument(doc: Doc, opts: { drawer?: boolean } = {}, settings?: PrinterSettings) {
  return printDoc(doc, () => printHtml(doc), opts, settings);
}

export function printReceipt(props: SaleReceiptInput, opts: { drawer?: boolean } = {}) {
  return printDocument(saleReceipt(props), opts);
}

export function printCreditNote(doc: FiscalDocument, shop: ReceiptShop) {
  return printDocument(creditNote(doc, shop));
}

export function printZReport(r: FiscalDayReport) {
  return printDocument(zReport(r));
}
