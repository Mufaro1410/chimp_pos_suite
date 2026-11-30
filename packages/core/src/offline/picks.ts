import type { Product, Variant } from '../types';

/** One sellable thing: a product and one of its variants. */
export interface Pick {
  p: Product;
  v: Variant;
}

/** Active products flattened to sellable variants. */
export function sellable(products: Product[]): Pick[] {
  return products.filter((p) => p.is_active).flatMap((p) => p.variants.filter((v) => v.is_active).map((v) => ({ p, v })));
}

/**
 * What a scanned or typed code adds: the one variant whose barcode or SKU matches exactly, or the only
 * result. Null when nothing (or more than one thing) matches, so the person chooses.
 */
export function matchCode(picks: Pick[], code: string): Pick | null {
  const term = code.trim();
  if (!term) return null;
  const exact = picks.filter(({ v }) => v.barcode === term || v.sku?.toLowerCase() === term.toLowerCase());
  if (exact.length === 1) return exact[0]!;
  if (exact.length === 0 && picks.length === 1) return picks[0]!;
  return null;
}
