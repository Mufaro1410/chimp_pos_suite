import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportGrid, readRows, templateGrid } from './productImport';
import { parseCsv, readXlsx, toCsv, writeXlsx } from './sheet';

const fixture = (name: string) => new Uint8Array(readFileSync(join(process.cwd(), 'src/lib/fixtures', name)));

describe('CSV', () => {
  it('reads quotes, commas, CRLF, a BOM and semicolons', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
    expect(parseCsv('Product;Price\nBread;1,20\n')).toEqual([['Product', 'Price'], ['Bread', '1,20']]);
    expect(parseCsv('a,b\n"line\nbreak",2')).toEqual([['a', 'b'], ['line\nbreak', '2']]);
  });
  it('writes what it reads', () => {
    const g = [['Product', 'Price'], ['Sugar, white', '2.50'], ['He said "hi"', '']];
    expect(parseCsv(toCsv(g))).toEqual([['Product', 'Price'], ['Sugar, white', '2.50'], ['He said "hi"', '']]);
  });
});

describe('Excel', () => {
  it('round-trips its own files, keeping long barcodes and leading zeros as text', () => {
    const g = [['Product', 'Barcode', 'Price'], ['Bread & butter <large>', '0060012345678901', '1.20'], ['', 'x', '']];
    expect(readXlsx(writeXlsx(g))).toEqual([['Product', 'Barcode', 'Price'], ['Bread & butter <large>', '0060012345678901', '1.20'], ['', 'x']]);
  });

  it('reads a workbook written by openpyxl: first sheet, numbers as typed, gaps kept for line numbers', () => {
    const g = readXlsx(fixture('openpyxl.xlsx'));
    expect(g[0]?.[0]).toBe('Item name');
    expect(g[1]?.slice(0, 11)).toEqual(['Cement 50kg', '', 'CEM-50', '6001234567890', 'Building', 'bags?', '12.5', '9.8', 'A', '20', '100']);
    expect(g[3]?.[7]).toBe('0.3'); // 0.1 + 0.2 stored as 0.30000000000000004
    expect(g[5]?.[0]).toBe('Binding wire');
  });

  it('reads a workbook written by LibreOffice (shared strings)', () => {
    const g = readXlsx(fixture('libreoffice.xlsx'));
    expect(g).toEqual([['Product', 'Barcode', 'Price'], ['Sugar, white 2kg', '0600123', '1234.5'], ['Salt', '', '0.8']]);
  });

  it('refuses a file that is not a spreadsheet', () => {
    expect(() => readXlsx(new TextEncoder().encode('hello'))).toThrow(/not an Excel/);
  });
});

describe('import layout', () => {
  it('understands other headings and keeps file line numbers', () => {
    const r = readRows(readXlsx(fixture('openpyxl.xlsx')));
    expect(r.ignored).toEqual(['Supplier']);
    expect(r.rows.map((x) => x.line)).toEqual([2, 4, 6]);
    expect(r.rows[0]).toEqual({ line: 2, product: 'Cement 50kg', sku: 'CEM-50', barcode: '6001234567890', category: 'Building', unit: 'bags?', price: '12.5', cost: '9.8', vat: 'A', reorder_level: '20', opening_stock: '100' });
    expect(r.rows[2]).toEqual({ line: 6, product: 'Binding wire', unit: 'kg', price: '3.2', opening_stock: '25.5' });
  });

  it('the template reads back as three rows; the export reads back without stock', () => {
    expect(readRows(readXlsx(writeXlsx(templateGrid()))).rows).toHaveLength(3);
    const ex = exportGrid([{ product: 'Bread', variant: '', sku: 'BR', barcode: '600', category: 'Bakery', unit: 'each', price: '1.20', cost: '0.8', vat: 'A', reorder_level: '', on_hand: '14' }]);
    const back = readRows(ex);
    expect(back.hadOnHand).toBe(true);
    expect(back.rows[0]).toEqual({ line: 2, product: 'Bread', sku: 'BR', barcode: '600', category: 'Bakery', unit: 'each', price: '1.20', cost: '0.8', vat: 'A' });
  });

  it('asks for headings when there are none', () => {
    expect(() => readRows([['Bread', '1.20']])).toThrow(/column headings/);
    expect(() => readRows([['Product', 'Price']])).toThrow(/no products/);
    expect(() => readRows([])).toThrow(/empty/);
  });
});
