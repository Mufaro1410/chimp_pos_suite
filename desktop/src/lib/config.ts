import { UUID_RE } from '@chimppos/core';
import { isWebApp } from './platform';
/** Where this device connects. Stored locally; the company id is not secret (the password is). */
export interface AppConfig {
  baseUrl: string;
  companyId: string;
  deviceLabel: string;
}

const KEY = 'chimppos.config.v1';

/**
 * The web app's link carries the shop: https://pos.example.com/?shop=<shop id>. Read it once, remember
 * it, and take it out of the address bar.
 */
export function takeShopFromLink(loc: Pick<Location, 'search' | 'origin'> = window.location, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): string | null {
  const id = new URLSearchParams(loc.search).get('shop')?.trim();
  if (!id || !UUID_RE.test(id)) return null;
  saveConfig({ baseUrl: loc.origin, companyId: id, deviceLabel: defaultDeviceLabel() }, storage);
  try {
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  } catch {
    /* not in a browser (tests) */
  }
  return id;
}

/** The web app always talks to the server it was loaded from, whatever was saved. */
export function loadWebConfig(): AppConfig | null {
  takeShopFromLink();
  const c = loadConfig();
  return c ? { ...c, baseUrl: window.location.origin } : null;
}

/** Where to open this shop in a browser (when the server serves the web app). */
export function browserLink(baseUrl: string, companyId: string) {
  return `${baseUrl.replace(/\/+$/, '')}/?shop=${companyId}`;
}

export function loadConfig(storage: Pick<Storage, 'getItem'> = localStorage): AppConfig | null {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Partial<AppConfig>;
    if (typeof c.baseUrl === 'string' && typeof c.companyId === 'string') {
      return { baseUrl: c.baseUrl, companyId: c.companyId, deviceLabel: c.deviceLabel ?? defaultDeviceLabel() };
    }
  } catch {
    /* corrupted: treat as not configured */
  }
  return null;
}

export function saveConfig(c: AppConfig, storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(KEY, JSON.stringify(c));
}

export function clearConfig(storage: Pick<Storage, 'removeItem'> = localStorage) {
  storage.removeItem(KEY);
}

export function defaultDeviceLabel(ua: string = typeof navigator !== 'undefined' ? navigator.userAgent : '', web = isWebApp()): string {
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  if (!web) return `${os} desktop`;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${browser} on ${os}`;
}

export { normalizeBaseUrl, UUID_RE } from '@chimppos/core';
