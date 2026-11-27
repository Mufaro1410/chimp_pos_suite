import { beforeAll, describe, expect, it } from 'vitest';
import { d, type ChimpClient } from '../src';
import { backendUp, newShop, signedIn } from './helpers';

let c: ChimpClient;
let up = false;
let unitId = 0;
let locationId = 0;

beforeAll(async () => {
  up = await backendUp();
  if (!up) return;
  c = await signedIn(await newShop('Api'));
  unitId = (await c.api.units.list())[0]!.id;
  locationId = (await c.api.locations.list())[0]!.id;
});

describe('typed API against the real backend', () => {
  it('lookups exist for a brand new shop', async () => {
    expect(up).toBe(true);
    expect((await c.api.locations.list())[0]).toMatchObject({ is_default: true });
    expect((await c.api.shop.get()).default_currency).toBe('USD');
  });

  it('categories: create, rename, deactivate', async () => {
    const cat = await c.api.categories.create({ name: 'Drinks' });
    const upd = await c.api.categories.update(cat.id, { expected_version: cat.version, name: 'Beverages', description: null, parent_id: null, is_active: true });
    expect(upd.name).toBe('Beverages');
    await expect(
      c.api.categories.update(cat.id, { expected_version: cat.version, name: 'Stale', is_active: true }),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
  });

  it('products: create with default variant, paginate, search, update, add variant, archive', async () => {
    for (const n of ['Alpha', 'Bravo', 'Charlie']) {
      await c.api.products.create(
        { name: `${n} Cola`, track_inventory: true },
        { name: '500ml', sku: `SKU-${n}`, barcode: `BC${n}`, unit_id: unitId, selling_price: '1.50', cost_price: '1' },
      );
    }
    const p0 = await c.api.products.page({ pageSize: 2 });
    expect(p0.items).toHaveLength(2);
    expect(p0.hasMore).toBe(true);
    const p1 = await c.api.products.page({ page: 1, pageSize: 2 });
    expect(p1.items).toHaveLength(1);
    expect(p1.hasMore).toBe(false);

    const found = await c.api.products.page({ search: 'bravo' });
    expect(found.items.map((p) => p.name)).toEqual(['Bravo Cola']);

    const product = found.items[0]!;
    const variant = product.variants[0]!;
    const upd = await c.api.products.update(
      product.id,
      { name: 'Bravo Cola Zero', description: 'sugar free', track_inventory: true },
      { name: variant.name, sku: variant.sku, barcode: variant.barcode, unit_id: variant.unit_id, selling_price: '1.75', cost_price: variant.cost_price },
    );
    expect(upd.name).toBe('Bravo Cola Zero');
    expect(d(upd.variants[0]!.selling_price).toFixed()).toBe('1.75');

    const v2 = await c.api.products.variants.create(product.id, { name: '2L', sku: 'SKU-BRAVO-2L', unit_id: unitId, selling_price: '3', cost_price: '2' });
    expect((await c.api.products.get(product.id)).variants).toHaveLength(2);
    await c.api.products.variants.update(product.id, v2.id, { name: '2 litre', sku: 'SKU-BRAVO-2L', unit_id: unitId, selling_price: '3.25', cost_price: '2', expected_version: v2.version });
    await c.api.products.variants.deactivate(product.id, v2.id);
    await c.api.products.archive(product.id);
    // Archived products disappear: the detail endpoint 404s and lists no longer include them.
    await expect(c.api.products.get(product.id)).rejects.toMatchObject({ status: 404 });
    expect((await c.api.products.page({ search: 'bravo' })).items).toHaveLength(0);
  });

  it('duplicate SKU is a typed conflict', async () => {
    const err = await c.api.products
      .create({ name: 'Dup' }, { name: 'x', sku: 'SKU-Alpha', unit_id: unitId, selling_price: '1' })
      .catch((e) => e);
    expect(err.status).toBeGreaterThanOrEqual(400);
    expect(typeof err.code).toBe('string');
  });

  it('inventory: adjust in/out, stock levels, movements, idempotent retry', async () => {
    const product = (await c.api.products.page({ search: 'alpha' })).items[0]!;
    const variantId = product.variants[0]!.id;
    const key = crypto.randomUUID();
    await c.api.inventory.adjust({ location_id: locationId, variant_id: variantId, movement_type: 'adjustment_in', quantity_delta: '10', notes: 'opening', idempotency_key: key });
    await c.api.inventory.adjust({ location_id: locationId, variant_id: variantId, movement_type: 'adjustment_in', quantity_delta: '10', notes: 'opening', idempotency_key: key }); // retry
    await c.api.inventory.adjust({ location_id: locationId, variant_id: variantId, movement_type: 'adjustment_out', quantity_delta: '-3', notes: 'spoiled' });
    const stock = await c.api.inventory.stockPage({ locationId, variantId });
    expect(d(stock.items[0]!.quantity_on_hand).toFixed()).toBe('7');
    const moves = await c.api.inventory.movementsPage({ variantId });
    expect(moves.items.length).toBe(2);
    await expect(
      c.api.inventory.adjust({ location_id: locationId, variant_id: variantId, movement_type: 'adjustment_out', quantity_delta: '-99' }),
    ).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it('dashboard and report calls return the documented shapes', async () => {
    const dash = await c.api.reports.dashboard();
    expect(dash.total_products).toBeGreaterThanOrEqual(3);
    expect(Array.isArray(dash.recent_sales)).toBe(true);
    const today = new Date().toISOString().slice(0, 10);
    const sum = await c.api.reports.salesSummary({ from: today, to: today, interval: 'day' });
    expect(sum.currency_code).toBe('USD');
    expect(Array.isArray(sum.breakdown)).toBe(true);
  });

  it('users / roles / permissions / audit are readable by the owner', async () => {
    expect((await c.api.users.page({})).items.length).toBeGreaterThanOrEqual(1);
    expect((await c.api.roles.list()).some((r) => r.role_key === 'owner')).toBe(true);
    expect((await c.api.permissions.list()).length).toBeGreaterThan(20);
    expect(Array.isArray((await c.api.audit.page({})).items)).toBe(true);
  });
});
