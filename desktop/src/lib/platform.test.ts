import { MemorySecretStore } from '@chimppos/core';
import { describe, expect, it } from 'vitest';
import { TauriSecretStore, TauriSqliteStore, isTauri, platformFetch } from './platform';

const key = 'refresh_token:abc';

describe('TauriSecretStore', () => {
  it('stores secrets in the keychain and keeps no copy in browser storage', async () => {
    const keychain = new Map<string, string>();
    const web = new MemorySecretStore();
    await web.set(key, 'stale-copy'); // e.g. left over from before
    const invoke = async (cmd: string, a?: Record<string, unknown>) => {
      if (cmd === 'secret_set') return void keychain.set(a!.key as string, a!.value as string);
      if (cmd === 'secret_get') return keychain.get(a!.key as string) ?? null;
      if (cmd === 'secret_delete') return void keychain.delete(a!.key as string);
    };
    const store = new TauriSecretStore(invoke, web);
    await store.set(key, 'token-1');
    expect(keychain.get(key)).toBe('token-1');
    expect(await web.get(key)).toBeNull();
    expect(await store.get(key)).toBe('token-1');
    await store.delete(key);
    expect(await store.get(key)).toBeNull();
    expect(keychain.size).toBe(0);
  });

  it('falls back to browser storage when the keychain is unavailable (and still works)', async () => {
    const web = new MemorySecretStore();
    const broken = async () => { throw new Error('no secret service'); };
    const store = new TauriSecretStore(broken, web);
    await store.set(key, 'token-2');
    expect(await web.get(key)).toBe('token-2');
    expect(await store.get(key)).toBe('token-2');
    await store.delete(key);
    expect(await store.get(key)).toBeNull();
  });
});

describe('platform detection', () => {
  it('is not Tauri in a plain browser, and uses the ordinary fetch', () => {
    expect(isTauri()).toBe(false);
    expect(typeof platformFetch()).toBe('function');
  });
});

describe('TauriSqliteStore', () => {
  function fakeStorage() {
    const m = new Map<string, string>();
    return {
      m,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    } as unknown as Storage & { m: Map<string, string> };
  }
  function fakeDb() {
    const db = new Map<string, string>();
    const invoke = async (cmd: string, a?: Record<string, unknown>) => {
      if (cmd === 'kv_get') return db.get(a!.key as string) ?? null;
      if (cmd === 'kv_set') return void db.set(a!.key as string, a!.value as string);
      if (cmd === 'kv_location') return 'C:\\Users\\shop\\AppData\\Roaming\\com.chimppos.desktop\\chimppos.db';
      throw new Error(`unexpected ${cmd}`);
    };
    return { db, invoke };
  }

  it('keeps data in the database file and none in browser storage', async () => {
    const web = fakeStorage();
    const { db, invoke } = fakeDb();
    const store = new TauriSqliteStore(invoke, web);
    await store.set('chimppos.offline.c1.outbox', '[1]');
    expect(db.get('chimppos.offline.c1.outbox')).toBe('[1]');
    expect(web.m.size).toBe(0);
    expect(await store.get('chimppos.offline.c1.outbox')).toBe('[1]');
    expect(await store.get('chimppos.offline.c1.meta')).toBeNull();
    expect(await store.describe()).toMatch(/chimppos\.db$/);
  });

  it('moves what an earlier version kept in browser storage, once, without losing unsent sales', async () => {
    const web = fakeStorage();
    web.setItem('chimppos.offline.c1.outbox', '[{"local_number":"7KP-0003"}]');
    const { db, invoke } = fakeDb();
    const store = new TauriSqliteStore(invoke, web);
    expect(await store.get('chimppos.offline.c1.outbox')).toBe('[{"local_number":"7KP-0003"}]');
    expect(db.get('chimppos.offline.c1.outbox')).toBe('[{"local_number":"7KP-0003"}]');
    expect(web.getItem('chimppos.offline.c1.outbox')).toBeNull();
    // the file wins from then on
    await store.set('chimppos.offline.c1.outbox', '[]');
    expect(await store.get('chimppos.offline.c1.outbox')).toBe('[]');
  });

  it('carries on in browser storage when the database cannot be used, and says so', async () => {
    const web = fakeStorage();
    const broken = async () => { throw new Error('could not open chimppos.db: disk full'); };
    const store = new TauriSqliteStore(broken, web);
    await store.set('k', 'v');
    expect(await store.get('k')).toBe('v');
    expect(web.getItem('k')).toBe('v');
    expect(await store.describe()).toMatch(/browser storage \(the local database could not be used: could not open chimppos\.db: disk full\)/);
  });
});
