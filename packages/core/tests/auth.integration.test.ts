import { beforeAll, describe, expect, it } from 'vitest';
import { ApiError, MemorySecretStore, NetworkError, P, createClient } from '../src';
import { BASE, PASSWORD, backendUp, clientFor, newShop, signedIn, type Shop } from './helpers';

let up = false;
let shop: Shop;

beforeAll(async () => {
  up = await backendUp();
  if (up) shop = await newShop('Auth');
});

describe.skipIf(false)('session management against the real backend', () => {
  it('backend is reachable (start it first: see docs/DEPLOYMENT.md)', () => {
    expect(up).toBe(true);
  });

  it('logs in and exposes the user, roles and permissions', async () => {
    const c = clientFor(shop);
    expect(c.auth.getState().status).toBe('initializing');
    await c.auth.login(shop.username, shop.password);
    const s = c.auth.getState();
    expect(s.status).toBe('signed_in');
    expect(s.user?.roles).toContain('owner');
    expect(c.auth.can(P.salesCheckout)).toBe(true);
    expect(c.auth.can('nonexistent.permission')).toBe(false);
    expect(await c.store.get(`refresh_token:${shop.companyId}`)).toHaveLength(64);
  });

  it('rejects a wrong password with a typed error and stays signed out', async () => {
    const c = clientFor(shop);
    const err = await c.auth.login(shop.username, 'wrong-password-123').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(c.auth.getState().status).not.toBe('signed_in');
  });

  it('resumes a session from the stored refresh token and rotates it', async () => {
    const first = await signedIn(shop);
    const tokenBefore = await first.store.get(`refresh_token:${shop.companyId}`);

    // "Restart the app": a brand new client sharing only the persisted store.
    const second = clientFor(shop, first.store);
    await second.auth.restore();
    expect(second.auth.getState().status).toBe('signed_in');
    expect((await second.api.shop.get()).id).toBe(shop.companyId);
    const tokenAfter = await first.store.get(`refresh_token:${shop.companyId}`);
    expect(tokenAfter).not.toBe(tokenBefore); // rotated and persisted
  });

  it('restore() with nothing stored is simply signed out', async () => {
    const c = clientFor(shop);
    await c.auth.restore();
    expect(c.auth.getState()).toMatchObject({ status: 'signed_out', offline: false });
  });

  it('transparently refreshes an expired access token and retries the request', async () => {
    const c = await signedIn(shop);
    const before = await c.store.get(`refresh_token:${shop.companyId}`);
    c.auth.__expireAccessToken();
    const company = await c.api.shop.get(); // 401 -> refresh -> retry
    expect(company.id).toBe(shop.companyId);
    expect(await c.store.get(`refresh_token:${shop.companyId}`)).not.toBe(before);
  });

  it('shares ONE refresh between concurrent 401s', async () => {
    let refreshCalls = 0;
    const counting: typeof fetch = async (input, init) => {
      if (String(input).includes('/auth/refresh')) refreshCalls++;
      return fetch(input, init);
    };
    const c = clientFor(shop, new MemorySecretStore(), { fetchImpl: counting });
    await c.auth.login(shop.username, shop.password);
    c.auth.__expireAccessToken();
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => c.api.shop.get()));
    expect(results).toHaveLength(5);
    expect(refreshCalls).toBe(1);
  });

  it('signs out when the refresh token is no longer valid', async () => {
    const c = await signedIn(shop);
    await c.store.set(`refresh_token:${shop.companyId}`, 'f'.repeat(64)); // tampered / revoked
    c.auth.__expireAccessToken();
    await expect(c.api.shop.get()).rejects.toMatchObject({ status: 401 });
    expect(c.auth.getState().status).toBe('signed_out');
    expect(await c.store.get(`refresh_token:${shop.companyId}`)).toBeNull();
  });

  it('keeps the stored session when the server is unreachable at startup', async () => {
    const live = await signedIn(shop);
    const dead = createClient({ baseUrl: 'http://127.0.0.1:1', companyId: shop.companyId, store: live.store, timeoutMs: 1500, autoRefresh: false });
    await dead.auth.restore();
    expect(dead.auth.getState()).toMatchObject({ status: 'signed_out', offline: true });
    expect(await live.store.get(`refresh_token:${shop.companyId}`)).not.toBeNull(); // not wiped
    await expect(dead.api.shop.get()).rejects.toBeInstanceOf(NetworkError);
  });

  it('logout ends the server session and clears local state', async () => {
    const c = await signedIn(shop);
    const token = (await c.store.get(`refresh_token:${shop.companyId}`))!;
    await c.auth.logout();
    expect(c.auth.getState().status).toBe('signed_out');
    expect(await c.store.get(`refresh_token:${shop.companyId}`)).toBeNull();
    const probe = await fetch(`${BASE}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: token }),
    });
    expect(probe.status).toBe(401);
  });

  it('logout works even if the server is unreachable', async () => {
    const live = await signedIn(shop);
    const dead = createClient({ baseUrl: 'http://127.0.0.1:1', companyId: shop.companyId, store: live.store, timeoutMs: 1000, autoRefresh: false });
    await dead.auth.logout();
    expect(await live.store.get(`refresh_token:${shop.companyId}`)).toBeNull();
  });

  it('logoutAll kills the other device immediately', async () => {
    const a = await signedIn(shop);
    const b = await signedIn(shop);
    await a.auth.logoutAll();
    await expect(b.api.shop.get()).rejects.toMatchObject({ status: 401 });
    expect(b.auth.getState().status).toBe('signed_out');
  });

  it('change password: new password works, old does not, other devices are signed out', async () => {
    const own = await newShop('Pw'); // own company so the shared owner password is untouched
    const a = await signedIn(own);
    const other = await signedIn(own);
    const NEW = 'Another-Strong-Passphrase-77';
    await expect(a.auth.changePassword('wrong-current-pw-123', NEW)).rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD' });
    await expect(a.auth.changePassword(PASSWORD, 'short')).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    await a.auth.changePassword(PASSWORD, NEW);
    expect(a.auth.getState().status).toBe('signed_in');
    await a.api.shop.get(); // fresh tokens work
    await expect(other.api.shop.get()).rejects.toMatchObject({ status: 401 });
    await expect(clientFor(own).auth.login('owner', PASSWORD)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await clientFor(own).auth.login('owner', NEW);
  });

  it('forced password change after an administrator reset', async () => {
    const own = await newShop('Forced');
    const owner = await signedIn(own);
    const roles = await owner.http.get<{ id: string; role_key: string }[]>('/roles');
    const cashierRole = roles.find((r) => r.role_key === 'cashier')!;
    await owner.http.post('/users', { name: 'Cathy', username: 'cathy', initial_password: PASSWORD, role_ids: [cashierRole.id] });
    const users = await owner.api.users.page({ pageSize: 50 });
    const cathy = users.items.find((u) => u.username === 'cathy')!;
    await owner.http.post(`/users/${cathy.id}/reset-password`, { new_password: 'Temporary-Password-2026' });

    const c = clientFor(own);
    await c.auth.login('cathy', 'Temporary-Password-2026');
    expect(c.auth.getState().mustChangePassword).toBe(true);
    const blocked = await c.api.products.page({}).catch((e) => e);
    expect(blocked).toMatchObject({ status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    await c.auth.changePassword('Temporary-Password-2026', 'My-Own-Passphrase-2026');
    expect(c.auth.getState().mustChangePassword).toBe(false);
    await expect(c.api.products.page({})).resolves.toBeTruthy();
    // a cashier cannot see management permissions
    expect(c.auth.can(P.usersManage)).toBe(false);
    expect(c.auth.can(P.productsView)).toBe(true);
  });

  it('notifies subscribers when the auth state changes', async () => {
    const c = clientFor(shop);
    let notifications = 0;
    c.auth.subscribe(() => notifications++);
    await c.auth.login(shop.username, shop.password);
    expect(notifications).toBeGreaterThan(0);
  });
});
