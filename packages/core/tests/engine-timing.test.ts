/**
 * The offline engine's traffic: one request for the whole catalogue refresh, no server check while
 * other requests keep reaching the server, and nothing at all while paused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OfflineEngine, TIMING, type KeyValueStore } from '../src';

function memoryStore(): KeyValueStore {
  const m = new Map<string, string>();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) };
}

const page = (items: unknown[], has_more = false, cursor = 'c1') => ({ entity: 'x', items, next_cursor: cursor, has_more, server_time: new Date().toISOString() });

function setup(vat = true) {
  const pullMany = vi.fn(async (feeds: Record<string, string | null>, opts: { taxRates?: boolean } = {}) => ({
    feeds: Object.fromEntries(Object.keys(feeds).map((f) => [f, page([], f === 'products' && !feeds[f], f === 'products' && !feeds[f] ? 'p1' : 'c1')])),
    tax_rates: opts.taxRates ? [] : undefined,
    server_time: new Date().toISOString(),
  }));
  const api = {
    sync: { pullMany, bootstrap: vi.fn(async () => ({ units: [{ id: 1 }], company: { default_currency: 'USD' } })), push: vi.fn() },
  };
  const auth = {
    getState: () => ({ status: 'signed_in', offline: false, user: { id: 'u1', company: { vat_registered: vat } } }),
    can: () => true,
    restore: vi.fn(),
  };
  const engine = new OfflineEngine(api as never, auth as never, 'http://server', 'co', 'test', memoryStore());
  return { engine, api, pullMany };
}

describe('offline engine traffic', () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ok', database: 'connected' }), { status: 200 }));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('uses the agreed defaults', () => {
    expect(TIMING.engineTick).toBe(60_000);
    expect(TIMING.catalogRefresh).toBe(300_000);
    expect(TIMING.serverCheckWhenIdle).toBe(120_000);
    expect(TIMING.pageDataFresh).toBe(45_000);
  });

  it('refreshes the whole catalogue (and VAT rates) in one request, asking again only for feeds with more', async () => {
    const { engine, pullMany } = setup();
    await engine.load();
    await engine.pull();
    expect(pullMany).toHaveBeenCalledTimes(2);
    expect(Object.keys(pullMany.mock.calls[0]![0]).sort()).toEqual(['customers', 'locations', 'products', 'registers', 'stock', 'variants']);
    expect(pullMany.mock.calls[0]![1]).toEqual({ taxRates: true });
    expect(pullMany.mock.calls[1]![0]).toEqual({ products: 'p1' });
    expect(pullMany.mock.calls[1]![1]).toEqual({ taxRates: false });
  });

  it('also keeps the currencies with their rates and today\'s sales, and parked carts and shift ids on the device', async () => {
    const store = memoryStore();
    const { api: base } = setup();
    const sale = { id: 9, sale_number: 41, status: 'completed', customer_id: 3, location_id: 1, currency_code: 'USD', total_amount: '12.00', completed_at: '2026-12-24T08:00:00Z', created_at: '2026-12-24T07:59:00Z', payments: [{ payment_method: 'cash' }, { payment_method: 'cash' }], items: [{}] };
    const api = {
      ...base,
      currencies: { get: vi.fn(async () => ({ base_currency: 'USD', currencies: [{ currency_code: 'ZWG', is_base: false, is_active: true, rate: '26.50', rate_effective_at: '2026-12-24T06:00:00Z' }] })) },
      sales: { page: vi.fn(async () => ({ items: [sale], hasMore: false })) },
    };
    const auth = { getState: () => ({ status: 'signed_in', offline: false, user: { id: 'u1', company: { vat_registered: false } } }), can: () => true, restore: vi.fn() };
    const engine = new OfflineEngine(api as never, auth as never, 'http://server', 'co', 'test', store);
    await engine.load();
    await engine.pull();
    expect(api.sales.page).toHaveBeenCalledWith(expect.objectContaining({ today: true, status: 'completed' }));
    const c = engine.getCatalog();
    expect(c.currencies?.items[0]?.rate).toBe('26.50');
    expect(c.todaySales?.items).toEqual([{ id: 9, sale_number: 41, status: 'completed', customer_id: 3, location_id: 1, currency_code: 'USD', total_amount: '12.00', completed_at: '2026-12-24T08:00:00Z', created_at: '2026-12-24T07:59:00Z', payment_methods: ['cash'] }]);
    engine.noteShift(5, true, 77);
    const p = await engine.park({ user_name: 'Chipo', label: '2 items', total: '4.00', currency: 'USD', cart: { lines: [1, 2] } });
    // a fresh start on the same device finds all of it
    const again = new OfflineEngine(api as never, auth as never, 'http://server', 'co', 'test', store);
    await again.load();
    expect(again.getCatalog().currencies?.base).toBe('USD');
    expect(again.getState().sessions).toEqual({ 5: 77 });
    expect(again.getState().parked.map((x) => x.id)).toEqual([p.id]);
    await again.unpark(p.id);
    expect(again.getState().parked).toEqual([]);
    again.noteShift(5, false);
    expect(again.getState().sessions).toEqual({});
  });

  it('checks the server only after two minutes without other contact, and stays quiet while paused', async () => {
    const { engine, pullMany } = setup(false);
    await engine.load();
    engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(pullMany).toHaveBeenCalledTimes(2); // first round: the catalogue
    fetchMock.mockClear();
    // the screens keep reaching the server: no checks needed
    for (let i = 0; i < 3; i++) {
      engine.markOnline();
      await vi.advanceTimersByTimeAsync(TIMING.engineTick);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    // silence for over two minutes: one light check
    await vi.advanceTimersByTimeAsync(TIMING.engineTick * 1.5);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // paused (phone in a pocket): nothing at all, however long
    engine.pause();
    fetchMock.mockClear();
    pullMany.mockClear();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pullMany).not.toHaveBeenCalled();
    // back in front: a round straight away, and the catalogue is due
    engine.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(pullMany).toHaveBeenCalled();
    engine.stop();
  });
});
