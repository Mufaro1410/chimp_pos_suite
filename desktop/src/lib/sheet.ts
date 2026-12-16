/**
 * Reading and writing simple spreadsheets for the product import: CSV and Excel (.xlsx).
 * Only what a product list needs: the first sheet, text and numbers. Every cell is written as
 * text so Excel keeps barcodes and SKUs as typed (a long barcode in a CSV becomes 6.00123E+12).
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { isTauri } from './platform';

export type Grid = string[][];

/* ----------------------------------------------------------------------- CSV */

/** Parses CSV (comma or semicolon, quoted fields, CRLF). Drops empty lines. */
export function parseCsv(text: string): Grid {
  const t = text.replace(/^﻿/, '');
  const firstLine = t.slice(0, t.indexOf('\n') === -1 ? t.length : t.indexOf('\n'));
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: Grid = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export function toCsv(rows: Grid): string {
  const q = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return '﻿' + rows.map((r) => r.map((c) => q(c ?? '')).join(',')).join('\r\n') + '\r\n';
}

/* ---------------------------------------------------------------------- XLSX */

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function xml(bytes: Uint8Array | undefined): Document | null {
  if (!bytes) return null;
  return new DOMParser().parseFromString(strFromU8(bytes), 'application/xml');
}
function byTag(el: Document | Element, tag: string): Element[] {
  return Array.from(el.getElementsByTagNameNS(NS_MAIN, tag));
}
function textOf(el: Element): string {
  // rich text: <si><r><t>a</t></r><r><t>b</t></r></si>; phonetic runs (<rPh>) are not part of the value
  return byTag(el, 't').filter((t) => (t.parentElement?.localName ?? '') !== 'rPh').map((t) => t.textContent ?? '').join('');
}
/** "BC12" → column index 54 (0-based). */
function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}
/** Numbers as Excel stores them (0.30000000000000004) shown as people typed them. */
function numberText(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return BigInt(Math.round(n)).toString();
  return String(Number(n.toPrecision(15)));
}

/** The first sheet of an .xlsx file as rows of text. */
export function readXlsx(data: ArrayBuffer | Uint8Array): Grid {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data instanceof Uint8Array ? data : new Uint8Array(data));
  } catch {
    throw new Error('This is not an Excel (.xlsx) file. Save it as .xlsx or .csv and try again.');
  }
  const book = xml(files['xl/workbook.xml']);
  if (!book) throw new Error('This is not an Excel (.xlsx) file. Save it as .xlsx or .csv and try again.');
  // the first sheet in the workbook's order, through its relationship
  let path = 'xl/worksheets/sheet1.xml';
  const first = byTag(book, 'sheet')[0];
  const rid = first?.getAttributeNS(NS_REL, 'id') ?? first?.getAttribute('r:id');
  const rels = xml(files['xl/_rels/workbook.xml.rels']);
  if (rid && rels) {
    const rel = Array.from(rels.getElementsByTagName('Relationship')).find((r) => r.getAttribute('Id') === rid);
    const target = rel?.getAttribute('Target');
    if (target) path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
  }
  const sheet = xml(files[path]);
  if (!sheet) throw new Error('The spreadsheet has no sheets.');
  const shared = byTag(xml(files['xl/sharedStrings.xml']) ?? sheet, 'si').map(textOf);
  const rows: Grid = [];
  for (const r of byTag(sheet, 'row')) {
    const out: string[] = [];
    let next = 0;
    for (const c of byTag(r, 'c')) {
      const ref = c.getAttribute('r');
      const i = ref ? colIndex(ref) : next;
      next = i + 1;
      const type = c.getAttribute('t');
      const v = byTag(c, 'v')[0]?.textContent ?? '';
      let value: string;
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(c);
      else if (type === 'str' || type === 'e') value = v;
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else value = v === '' ? '' : numberText(v);
      while (out.length < i) out.push('');
      out[i] = value;
    }
    const at = Number(r.getAttribute('r'));
    // keep blank rows out but line numbers right: pad the gap
    if (at && at - 1 > rows.length) while (rows.length < at - 1) rows.push([]);
    rows.push(out);
  }
  return rows;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // characters XML cannot hold
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** An .xlsx with one sheet; the first row is bold and frozen; every cell is text. */
export function writeXlsx(rows: Grid, opts: { sheet?: string; widths?: number[] } = {}): Uint8Array {
  const sheetName = esc((opts.sheet ?? 'Sheet1').slice(0, 31));
  const cols = opts.widths?.length
    ? `<cols>${opts.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const body = rows
    .map((r, ri) => `<row r="${ri + 1}">${r
      .map((v, ci) => (v === '' || v == null ? '' : `<c r="${colName(ci)}${ri + 1}" t="inlineStr" s="${ri === 0 ? 1 : 2}"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`))
      .join('')}</row>`)
    .join('');
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    // style 1: bold header; style 2: text format (@) so Excel keeps typed barcodes as text
    'xl/styles.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${NS_MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`),
    'xl/worksheets/sheet1.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${body}</sheetData></worksheet>`),
  };
  return zipSync(files, { level: 6 });
}

/** Reads a chosen file: .xlsx, or CSV/TXT. Old .xls files are refused with a way forward. */
export async function readSheetFile(file: File): Promise<Grid> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.xls')) throw new Error('Old Excel files (.xls) cannot be read. In Excel choose File → Save As → Excel Workbook (.xlsx), then import that.');
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) return readXlsx(await file.arrayBuffer());
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0x50 && buf[1] === 0x4b) return readXlsx(buf); // a zip: an .xlsx with another name
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder('windows-1252').decode(buf); // CSV saved by older Excel
  }
  return parseCsv(text);
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Saves a file the app made. In a browser: an ordinary download. In the desktop app (whose webview ignores
 * download links): written to the Downloads folder by the Rust side, which then shows it in the file manager.
 * Resolves to where it went in the desktop app, or null in a browser.
 */
export async function downloadFile(data: Uint8Array | string, name: string, type: string): Promise<string | null> {
  if (isTauri()) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      return await invoke<string>('save_download', { name, data: Array.from(bytes) });
    } catch (e) {
      throw new Error(typeof e === 'string' ? e : e instanceof Error ? e.message : 'The file could not be saved.');
    }
  }
  const blob = new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return null;
}
