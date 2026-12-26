import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { KV_GET, KV_INSERT_IF_ABSENT, KV_SCHEMA, KV_SET, SqliteStore, type KvDb, type OldStore } from '../src/storage/sqliteStore';

// Node's own SQLite runs the same statements the phone runs through expo-sqlite.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

function file(path = ':memory:') {
  const db = new DatabaseSync(path);
  for (const sql of KV_SCHEMA) db.exec(sql);
  const kv: KvDb = {
    where: path,
    get: async (k) => (db.prepare(KV_GET).get(k) as { value: string } | undefined)?.value ?? null,
    set: async (k, v) => void db.prepare(KV_SET).run(k, v),
    insertIfAbsent: async (k, v) => void db.prepare(KV_INSERT_IF_ABSENT).run(k, v),
  };
  return { db, kv };
}

function asyncStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  const old: OldStore = {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
  return { m, old };
}

describe('the phone’s SQLite store', () => {
  it('keeps the data in the file, none in AsyncStorage, and overwrites in place', async () => {
    const { db, kv } = file();
    const { m, old } = asyncStorage();
    const store = new SqliteStore(async () => kv, old);
    await store.set('chimppos.offline.co.outbox', '[1]');
    await store.set('chimppos.offline.co.outbox', '[1,2]');
    expect(await store.get('chimppos.offline.co.outbox')).toBe('[1,2]');
    expect(await store.get('missing')).toBeNull();
    expect(m.size).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM kv').get() as { n: number }).n).toBe(1);
    expect(await store.describe()).toBe(':memory:');
  });

  it('takes a catalogue far bigger than Android’s AsyncStorage allows', async () => {
    const { kv } = file();
    const store = new SqliteStore(async () => kv, asyncStorage().old);
    const big = 'x'.repeat(20 * 1024 * 1024);
    await store.set('chimppos.offline.co.catalog', big);
    expect((await store.get('chimppos.offline.co.catalog'))?.length).toBe(big.length);
  });

  it('moves what an earlier version left in AsyncStorage, once, without overwriting newer data', async () => {
    const { kv } = file();
    const { m, old } = asyncStorage({ 'chimppos.offline.co.outbox': '["unsent sale"]', 'chimppos.offline.co.meta': '{"old":1}' });
    const store = new SqliteStore(async () => kv, old);
    expect(await store.get('chimppos.offline.co.outbox')).toBe('["unsent sale"]');
    expect(m.has('chimppos.offline.co.outbox')).toBe(false);
    expect(await kv.get('chimppos.offline.co.outbox')).toBe('["unsent sale"]');
    // a newer value written to the file wins over the old one still waiting in AsyncStorage
    await kv.set('chimppos.offline.co.meta', '{"new":1}');
    expect(await store.get('chimppos.offline.co.meta')).toBe('{"new":1}');
  });

  it('survives closing and reopening the file', async () => {
    const path = `/tmp/chimppos-phone-${process.pid}.db`;
    const a = file(path);
    await new SqliteStore(async () => a.kv, asyncStorage().old).set('k', 'kept');
    a.db.close();
    const b = file(path);
    expect(await new SqliteStore(async () => b.kv, asyncStorage().old).get('k')).toBe('kept');
    b.db.close();
  });

  it('carries on in AsyncStorage when the file cannot be opened, and says why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { m, old } = asyncStorage({ k: 'before' });
    const store = new SqliteStore(async () => {
      throw new Error('disk full');
    }, old);
    expect(await store.get('k')).toBe('before');
    await store.set('k', 'after');
    expect(m.get('k')).toBe('after');
    expect(await store.describe()).toContain('disk full');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
