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
