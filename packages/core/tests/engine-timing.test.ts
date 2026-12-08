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
    expect(Object.keys(pullMany.mock.calls[0]![0]).sort()).toEqual(['locations', 'products', 'registers', 'stock', 'variants']);
    expect(pullMany.mock.calls[0]![1]).toEqual({ taxRates: true });
    expect(pullMany.mock.calls[1]![0]).toEqual({ products: 'p1' });
    expect(pullMany.mock.calls[1]![1]).toEqual({ taxRates: false });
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
