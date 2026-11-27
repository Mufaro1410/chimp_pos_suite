import { createClient, createSetupClient, MemorySecretStore, uuid, type ChimpClient } from '../src';

export const BASE = process.env.CHIMP_API ?? 'http://127.0.0.1:3000';
export const PASSWORD = 'CorrectHorseBattery!42';

export async function backendUp(): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/health`);
    return r.ok;
  } catch {
    return false;
  }
}

export interface Shop {
  companyId: string;
  username: string;
  password: string;
}

/** Registers a throw-away company (each test file gets its own, so tests never collide). */
export async function newShop(label = 'Core Test'): Promise<Shop> {
  const suffix = uuid().slice(0, 8);
  const setup = createSetupClient(BASE);
  const res = await setup.api.registerShop({
    companyName: `${label} ${suffix}`,
    currency: 'USD',
    ownerName: 'Test Owner',
    username: 'owner',
    email: `owner-${suffix}@example.com`,
    password: PASSWORD,
  });
  return { companyId: res.company_id, username: 'owner', password: PASSWORD };
}

export function clientFor(shop: Shop, store = new MemorySecretStore(), extra: Partial<Parameters<typeof createClient>[0]> = {}): ChimpClient & { store: MemorySecretStore } {
  const c = createClient({ baseUrl: BASE, companyId: shop.companyId, store, autoRefresh: false, deviceLabel: 'vitest', ...extra });
  return { ...c, store };
}

export async function signedIn(shop: Shop) {
  const c = clientFor(shop);
  await c.auth.login(shop.username, shop.password);
  return c;
}
