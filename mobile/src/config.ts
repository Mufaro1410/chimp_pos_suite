import { Platform } from 'react-native';
import { settings } from './platform';

/** Where this phone connects, and which till it is. Stored on the phone; holds no secret. */
export interface AppConfig {
  baseUrl: string;
  companyId: string;
  deviceLabel: string;
  /** the cash register this phone takes cash on (its location is where stock is sold from) */
  registerId: number | null;
  /** stock location when no register is chosen */
  locationId: number | null;
}

const KEY = 'chimppos.mobile.config.v1';

export async function loadConfig(): Promise<AppConfig | null> {
  try {
    const raw = await settings.get(KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Partial<AppConfig>;
    if (typeof c.baseUrl !== 'string' || typeof c.companyId !== 'string') return null;
    return {
      baseUrl: c.baseUrl,
      companyId: c.companyId,
      deviceLabel: c.deviceLabel || defaultDeviceLabel(),
      registerId: typeof c.registerId === 'number' ? c.registerId : null,
      locationId: typeof c.locationId === 'number' ? c.locationId : null,
    };
  } catch {
    return null;
  }
}

export const saveConfig = (c: AppConfig) => settings.set(KEY, JSON.stringify(c));
export const clearConfig = () => settings.remove(KEY);

export function defaultDeviceLabel(): string {
  return Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android phone' : 'Phone (web)';
}
