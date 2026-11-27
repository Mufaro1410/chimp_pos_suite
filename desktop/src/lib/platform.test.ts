import { MemorySecretStore } from '@chimppos/core';
import { describe, expect, it } from 'vitest';
import { TauriSecretStore, isTauri, platformFetch } from './platform';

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
