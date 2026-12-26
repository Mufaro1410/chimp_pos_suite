import { WebSecretStore, type SecretStore } from '@chimppos/core';

/** True when running inside the Tauri desktop shell (false in a normal browser). */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * The web app: this UI built for the browser (web/) and served by the ChimpPOS server itself, so the
 * server is always the page's own address and the refresh token stays in an HttpOnly cookie.
 */
export function isWebApp(): boolean {
  return !isTauri() && import.meta.env.VITE_TARGET === 'web' && typeof window !== 'undefined';
}

/**
 * Inside Tauri, requests go through the native HTTP plugin: it is not subject to CORS or mixed-content
 * rules, so a plain-http server on the local network works. In a browser the ordinary fetch is used.
 */
export function platformFetch(): typeof fetch {
  if (!isTauri()) return (...args) => fetch(...args);
  let impl: Promise<typeof fetch> | null = null;
  return async (input, init) => {
    impl ??= import('@tauri-apps/plugin-http').then((m) => m.fetch as typeof fetch);
    return (await impl)(input, init);
  };
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Keeps secrets in the OS keychain via the Rust commands. If the keychain is unavailable (for example a
 * Linux desktop without a Secret Service) it falls back to browser storage and says so on the console,
 * rather than refusing to work.
 */
export class TauriSecretStore implements SecretStore {
  private warned = false;
  constructor(
    private readonly invoke: Invoke,
    private readonly fallback: SecretStore,
  ) {}

  private warn(e: unknown) {
    if (this.warned) return;
    this.warned = true;
    console.warn('OS keychain unavailable, using browser storage instead:', e);
  }

  async get(key: string): Promise<string | null> {
    try {
      const v = (await this.invoke('secret_get', { key })) as string | null;
      if (v !== null && v !== undefined) return v;
      return await this.fallback.get(key); // a value saved while the keychain was unavailable
    } catch (e) {
      this.warn(e);
      return this.fallback.get(key);
    }
  }

  async set(key: string, value: string): Promise<void> {
    try {
      await this.invoke('secret_set', { key, value });
      await this.fallback.delete(key); // never leave a copy behind in browser storage
    } catch (e) {
      this.warn(e);
      await this.fallback.set(key, value);
    }
  }

  async delete(key: string): Promise<void> {
    await this.fallback.delete(key);
    try {
      await this.invoke('secret_delete', { key });
    } catch (e) {
      this.warn(e);
    }
  }
}

export function platformSecretStore(): SecretStore {
  const web = new WebSecretStore(localStorage);
  if (!isTauri()) return web;
  const invoke: Invoke = async (cmd, args) => {
    const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
    return tauriInvoke(cmd, args);
  };
  return new TauriSecretStore(invoke, web);
}

/** A key–value store with the shape the offline engine uses. */
export interface LocalStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  /** where the data is kept, for Settings → Working offline */
  describe(): Promise<string>;
}

/** Browser storage (the web harness and the fallback). */
export function browserStore(storage: Storage): LocalStore {
  return {
    get: async (k) => {
      try {
        return storage.getItem(k);
      } catch {
        return null;
      }
    },
    set: async (k, v) => storage.setItem(k, v),
    describe: async () => 'this app’s browser storage',
  };
}

/**
 * The desktop app's SQLite file (Rust side: src-tauri/src/store.rs), through kv_get / kv_set.
 * What older versions kept in browser storage is moved over the first time it is read, then
 * removed there, so nothing is lost on the update and nothing is kept twice. If the file cannot be
 * used (it failed to open), browser storage carries on as before and the console says why.
 */
export class TauriSqliteStore implements LocalStore {
  private broken: string | null = null;
  constructor(
    private readonly invoke: Invoke,
    private readonly fallback: Storage,
  ) {}

  private fail(e: unknown) {
    if (this.broken === null) console.warn('Local database unavailable, using browser storage instead:', e);
    this.broken = String(e instanceof Error ? e.message : e);
  }

  async get(key: string): Promise<string | null> {
    if (this.broken === null) {
      try {
        const v = (await this.invoke('kv_get', { key })) as string | null;
        if (v !== null && v !== undefined) return v;
        const old = this.fallback.getItem(key);
        if (old === null) return null;
        // moved from browser storage (an earlier version): keep it in the file from now on
        await this.invoke('kv_set', { key, value: old });
        this.fallback.removeItem(key);
        return old;
      } catch (e) {
        this.fail(e);
      }
    }
    return this.fallback.getItem(key);
  }

  async set(key: string, value: string): Promise<void> {
    if (this.broken === null) {
      try {
        await this.invoke('kv_set', { key, value });
        this.fallback.removeItem(key);
        return;
      } catch (e) {
        this.fail(e);
      }
    }
    this.fallback.setItem(key, value);
  }

  async describe(): Promise<string> {
    if (this.broken !== null) return `this app’s browser storage (the local database could not be used: ${this.broken})`;
    try {
      return (await this.invoke('kv_location', {})) as string;
    } catch (e) {
      this.fail(e);
      return 'this app’s browser storage';
    }
  }
}

/** Where the offline copy and outbox live: the SQLite file in the desktop app, browser storage elsewhere. */
export function platformLocalStore(): LocalStore {
  if (!isTauri()) return browserStore(localStorage);
  const invoke: Invoke = async (cmd, args) => {
    const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
    return tauriInvoke(cmd, args);
  };
  return new TauriSqliteStore(invoke, localStorage);
}
