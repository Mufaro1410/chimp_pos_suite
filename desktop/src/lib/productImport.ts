/** The product import layout: column headings, reading a sheet into rows, and the template/export sheets. */
import type { ProductExportRow, ProductImportRow } from '@chimppos/core';
import type { Grid } from './sheet';

type Field = Exclude<keyof ProductImportRow, 'line'>;

export const COLUMNS: { field: Field; heading: string; width: number; example: [string, string, string] }[] = [
  { field: 'product', heading: 'Product', width: 28, example: ['Cement 50kg', 'Golf shirt', 'Golf shirt'] },
  { field: 'variant', heading: 'Variant', width: 14, example: ['', 'Navy M', 'Navy L'] },
  { field: 'sku', heading: 'SKU', width: 14, example: ['CEM-50', 'GS-NAVY-M', 'GS-NAVY-L'] },
  { field: 'barcode', heading: 'Barcode', width: 16, example: ['6001234567890', '', ''] },
  { field: 'category', heading: 'Category', width: 16, example: ['Building', 'Shirts', 'Shirts'] },
  { field: 'unit', heading: 'Unit', width: 8, example: ['each', 'each', 'each'] },
  { field: 'price', heading: 'Price', width: 10, example: ['12.50', '15.00', '15.00'] },
  { field: 'cost', heading: 'Cost', width: 10, example: ['9.80', '8.00', '8.00'] },
  { field: 'vat', heading: 'VAT', width: 6, example: ['A', 'A', 'A'] },
  { field: 'reorder_level', heading: 'Reorder level', width: 13, example: ['20', '5', '5'] },
  { field: 'opening_stock', heading: 'Opening stock', width: 14, example: ['100', '12', '6'] },
];

/** Other headings people use for the same thing (compared without case, spaces or punctuation). */
const ALIASES: Record<string, Field> = {
  product: 'product', productname: 'product', name: 'product', item: 'product', itemname: 'product',
  variant: 'variant', variantname: 'variant', size: 'variant', option: 'variant',
  sku: 'sku', code: 'sku', itemcode: 'sku', productcode: 'sku', stockcode: 'sku',
  barcode: 'barcode', ean: 'barcode', upc: 'barcode', gtin: 'barcode',
  category: 'category', group: 'category', department: 'category',
  unit: 'unit', uom: 'unit', unitofmeasure: 'unit',
  price: 'price', sellingprice: 'price', saleprice: 'price', retailprice: 'price', sellprice: 'price',
  cost: 'cost', costprice: 'cost', unitcost: 'cost', buyingprice: 'cost', purchaseprice: 'cost',
  vat: 'vat', tax: 'vat', taxcode: 'vat', vatcode: 'vat', taxrate: 'vat',
  reorderlevel: 'reorder_level', reorder: 'reorder_level', reorderpoint: 'reorder_level', minstock: 'reorder_level', minimum: 'reorder_level',
  openingstock: 'opening_stock', stock: 'opening_stock', qty: 'opening_stock', quantity: 'opening_stock', openingqty: 'opening_stock', onhand: 'opening_stock',
};
const norm = (h: string) => h.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z]/g, '');

export interface ReadResult {
  rows: ProductImportRow[];
  /** Headings that were not understood and so ignored. */
  ignored: string[];
  /** The export's "On hand" column is read but never imported as stock. */
  hadOnHand: boolean;
}

/** The first non-empty row is the heading row; each later non-empty row becomes an import row. */
export function readRows(grid: Grid): ReadResult {
  const headAt = grid.findIndex((r) => r.some((c) => c.trim() !== ''));
  if (headAt < 0) throw new Error('The file is empty.');
  const heads = grid[headAt] ?? [];
  const map: (Field | null)[] = [];
  const ignored: string[] = [];
  const used = new Set<Field>();
  let hadOnHand = false;
  heads.forEach((h, i) => {
    const n = norm(h);
    if (n === 'onhand') { hadOnHand = true; map[i] = null; return; } // the export's stock figure: information only
    const f = ALIASES[n];
    if (f && !used.has(f)) { map[i] = f; used.add(f); } else { map[i] = null; if (h.trim()) ignored.push(h.trim()); }
  });
  if (!used.has('product') && !used.has('sku') && !used.has('barcode')) {
    throw new Error('The first row must hold the column headings (Product, Variant, SKU, Barcode, Category, Unit, Price, Cost, VAT, Reorder level, Opening stock). Download the template to see the layout.');
  }
  const rows: ProductImportRow[] = [];
  for (let r = headAt + 1; r < grid.length; r++) {
    const cells = grid[r] ?? [];
    if (!cells.some((c) => (c ?? '').trim() !== '')) continue;
    const row: ProductImportRow = { line: r + 1 };
    map.forEach((f, i) => {
      const v = (cells[i] ?? '').trim();
      if (f && v) row[f] = v;
    });
    rows.push(row);
  }
  if (!rows.length) throw new Error('The file has headings but no products under them.');
  return { rows, ignored, hadOnHand };
}

export function templateGrid(): Grid {
  return [COLUMNS.map((c) => c.heading), ...([0, 1, 2] as const).map((i) => COLUMNS.map((c) => c.example[i]))];
}

/** The export: the import layout with "On hand" (all branches) in place of opening stock. */
export function exportGrid(items: ProductExportRow[]): Grid {
  const cols = COLUMNS.filter((c) => c.field !== 'opening_stock');
  return [
    [...cols.map((c) => c.heading), 'On hand'],
    ...items.map((it) => [...cols.map((c) => String((it as Record<string, unknown>)[c.field] ?? '')), it.on_hand ?? '']),
  ];
}

export const exportWidths = () => [...COLUMNS.filter((c) => c.field !== 'opening_stock').map((c) => c.width), 10];
