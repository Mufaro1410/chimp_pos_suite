/**
 * The till's local copy (phone and desktop) of what it needs to sell without a connection, kept up to date from the
 * server's change feeds (GET /sync/pull/{entity}). Plain data and functions: easy to store and test.
 */
import type { AcceptedCurrency, Customer, Product, SyncBootstrap, TaxRate, Variant } from '../types';
import { matchCode, sellable, type Pick } from './picks';

export interface FeedProduct { id: number; category_id: number | null; name: string; description: string | null; track_inventory: boolean; is_active: boolean; version: number }
export interface FeedVariant {
  id: number; product_id: number; name: string; sku: string | null; barcode: string | null; unit_id: number; selling_price: string;
  cost_price: string | null; reorder_level?: string | null; tax_rate_id: number | null; is_default: boolean; is_active: boolean; version: number;
}
export interface FeedLocation { id: number; name: string; code: string; is_default: boolean; is_active: boolean }
export interface FeedRegister { id: number; location_id: number; code: string; name: string; is_active: boolean }
export interface FeedStock { location_id: number; variant_id: number; quantity_on_hand: string; reserved_quantity: string }
export interface FeedCustomer {
  id: number; customer_number: number; name: string; email: string | null; phone: string | null; address: string | null; tax_number: string | null;
  credit_enabled: boolean; credit_limit: string; payment_terms_days: number; is_active: boolean; currency_code: string; version: number; updated_at?: string;
}
/** A sale from today's list on the server, kept light for looking up while offline. */
export interface TodaySale {
  id: number; sale_number: number; status: string; customer_id: number | null; location_id: number; currency_code: string;
  total_amount: string; completed_at: string | null; created_at: string; payment_methods: string[];
}

/** The feeds the till needs (customers: to sell to them, also on account, while offline). */
export const FEEDS = ['locations', 'products', 'variants', 'stock', 'registers', 'customers'] as const;
export type Feed = (typeof FEEDS)[number];

export interface Catalog {
  version: 1;
  units: SyncBootstrap['units'];
  currency: string;
  products: Record<string, FeedProduct>;
  variants: Record<string, FeedVariant>;
  locations: Record<string, FeedLocation>;
  registers: Record<string, FeedRegister>;
  /** key `${location_id}:${variant_id}` */
  stock: Record<string, FeedStock>;
  taxRates: TaxRate[];
  /** absent in copies made before customers were kept */
  customers?: Record<string, FeedCustomer>;
  /** accepted currencies and their rates when last seen online (selling in ZiG offline) */
  currencies?: { base: string; items: AcceptedCurrency[]; at: string } | null;
  /** today's sales on the server when last seen online (looking things up offline) */
  todaySales?: { day: string; at: string; items: TodaySale[] } | null;
  cursors: Partial<Record<Feed, string>>;
  /** when the last complete pull finished (ISO), null until the first one */
  syncedAt: string | null;
}

export const emptyCatalog = (): Catalog => ({
  version: 1, units: [], currency: 'USD', products: {}, variants: {}, locations: {}, registers: {}, stock: {}, taxRates: [], customers: {}, currencies: null, todaySales: null, cursors: {}, syncedAt: null,
});

/** Upserts one feed page (feeds re-send recent rows, so this must be idempotent). */
export function applyPage(c: Catalog, feed: Feed, items: Record<string, unknown>[]): Catalog {
  const next = { ...c, [feed]: { ...((c[feed] ?? {}) as Record<string, unknown>) } } as Catalog;
  const table = next[feed] as Record<string, unknown>;
  for (const it of items) {
    const key = feed === 'stock' ? `${it.location_id}:${it.variant_id}` : String(it.id);
    table[key] = it;
  }
  return next;
}

/** Products shaped like the API's, with their active variants, for the cart and search. */
export function toProducts(c: Catalog): Product[] {
  const units = new Map(c.units.map((u) => [u.id, u]));
  const byProduct = new Map<number, Variant[]>();
  for (const v of Object.values(c.variants)) {
    const u = units.get(v.unit_id);
    const variant: Variant = {
      id: v.id, name: v.name, sku: v.sku, barcode: v.barcode, unit_id: v.unit_id, unit_code: u?.code ?? '', unit_name: u?.name ?? '',
      unit_symbol: u?.symbol ?? '', selling_price: v.selling_price, cost_price: v.cost_price, reorder_level: v.reorder_level ?? null,
      tax_rate_id: v.tax_rate_id, is_default: v.is_default, is_active: v.is_active, version: v.version,
    };
    const list = byProduct.get(v.product_id) ?? [];
    list.push(variant);
    byProduct.set(v.product_id, list);
  }
  return Object.values(c.products)
    .map((p) => ({ ...p, variants: (byProduct.get(p.id) ?? []).sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.id - b.id) }))
    .filter((p) => p.variants.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Search like the server does: name, SKU or barcode contain the text (any case). */
export function search(products: Product[], text: string, limit = 30): Pick[] {
  const t = text.trim().toLowerCase();
  if (!t) return [];
  const hits = sellable(products).filter(({ p, v }) =>
    p.name.toLowerCase().includes(t) || v.name.toLowerCase().includes(t) || (v.sku ?? '').toLowerCase().includes(t) || (v.barcode ?? '').includes(t),
  );
  return hits.slice(0, limit);
}

/** What the till's product grid shows offline: everything (by name) until something is typed. */
export function browse(products: Product[], text: string, limit = 60): Pick[] {
  if (text.trim()) return search(products, text, limit);
  return sellable(products)
    .sort((a, b) => a.p.name.localeCompare(b.p.name) || a.v.name.localeCompare(b.v.name))
    .slice(0, limit);
}

/** The product a scanned or typed code names, from the local copy. */
export function findLocal(products: Product[], code: string): Pick | null {
  const term = code.trim();
  const exact = sellable(products).filter(({ v }) => v.barcode === term || v.sku?.toLowerCase() === term.toLowerCase());
  return exact.length === 1 ? exact[0]! : matchCode(search(products, term, 2), term);
}

export const allowsDecimal = (c: Catalog, unitId: number) => c.units.find((u) => u.id === unitId)?.allows_decimal ?? true;
export const counts = (c: Catalog) => ({ products: Object.keys(c.products).length, variants: Object.keys(c.variants).length });

/** Customers from the copy, shaped like the API's, active ones first by name. */
export function localCustomers(c: Catalog): Customer[] {
  return Object.values(c.customers ?? {})
    .map((x) => ({ ...x, notes: null, created_at: x.updated_at ?? '', updated_at: x.updated_at ?? '' }))
    .sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name));
}

/** Customer search like the server's: name, phone or email contain the text (any case). */
export function searchCustomers(c: Catalog, text: string, limit = 20): Customer[] {
  const t = text.trim().toLowerCase();
  const all = localCustomers(c).filter((x) => x.is_active);
  const hits = t ? all.filter((x) => x.name.toLowerCase().includes(t) || (x.phone ?? '').toLowerCase().includes(t) || (x.email ?? '').toLowerCase().includes(t)) : all;
  return hits.slice(0, limit);
}

/** The stock on hand in the copy for one variant at one branch (null when not tracked there). */
export const localStock = (c: Catalog, locationId: number, variantId: number) => c.stock[`${locationId}:${variantId}`]?.quantity_on_hand ?? null;
