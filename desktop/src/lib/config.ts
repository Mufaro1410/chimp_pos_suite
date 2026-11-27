/** Where this device connects. Stored locally; the company id is not secret (the password is). */
export interface AppConfig {
  baseUrl: string;
  companyId: string;
  deviceLabel: string;
}

const KEY = 'chimppos.config.v1';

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

export function defaultDeviceLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  return `${os} desktop`;
}

export { normalizeBaseUrl, UUID_RE } from '@chimppos/core';
