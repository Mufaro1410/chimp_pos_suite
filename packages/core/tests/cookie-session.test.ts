import { describe, expect, it } from 'vitest';
import { COOKIE_SESSION, MemorySecretStore, createClient } from '../src';

const companyId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const me = {
  user_id: 'u1', company_id: companyId, name: 'Olivia', username: 'owner', email: null, must_change_password: false,
  permissions: [], roles: [], company: { id: companyId, name: 'Shop', default_currency: 'USD' },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A server that keeps the refresh token in a cookie for web clients, as the real one does. */
function server() {
  const seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> | null }[] = [];
  let cookie: string | null = null;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    seen.push({ url: u, headers, body });
    const web = headers['x-chimppos-client'] === 'web';
    if (u.endsWith('/auth/login')) {
      cookie = web ? 'secret-1' : null;
      return json({ access_token: 'a1', refresh_token: web ? '' : 'secret-1', expires_in: 900, must_change_password: false });
    }
    if (u.endsWith('/auth/refresh')) {
      const token = body?.refresh_token || (web ? cookie : null);
      if (token !== 'secret-1') return json({ error: { code: 'INVALID_REFRESH_TOKEN', message: 'no' } }, 401);
      return json({ access_token: 'a2', refresh_token: web ? '' : 'secret-2', expires_in: 900, must_change_password: false });
    }
    if (u.endsWith('/auth/logout')) {
      cookie = null;
      return new Response(null, { status: 204 });
    }
    if (u.endsWith('/auth/me')) return json(me);
    return json({}, 404);
  }) as typeof fetch;
  return { seen, fetchImpl };
}

describe('the web app\'s cookie session', () => {
  it('never stores the refresh token in the page, and resumes through the cookie', async () => {
    const store = new MemorySecretStore();
    const s = server();
    const c = createClient({ baseUrl: 'https://shop', companyId, store, fetchImpl: s.fetchImpl, cookieSession: true, autoRefresh: false });
    await c.auth.login('owner', 'pw');
    expect(await store.get(`refresh_token:${companyId}`)).toBe(COOKIE_SESSION);
    expect(s.seen.every((r) => r.headers['x-chimppos-client'] === 'web')).toBe(true);

    // a reload: a new client resumes with the cookie, sending no token of its own
    const again = createClient({ baseUrl: 'https://shop', companyId, store, fetchImpl: s.fetchImpl, cookieSession: true, autoRefresh: false });
    await again.auth.restore();
    expect(again.auth.getState()).toMatchObject({ status: 'signed_in', user: { name: 'Olivia' } });
    const refresh = s.seen.find((r) => r.url.endsWith('/auth/refresh'))!;
    expect(refresh.body?.refresh_token).toBe('');

    await again.auth.logout();
    expect(s.seen.at(-1)!.body?.refresh_token).toBe('');
    expect(await store.get(`refresh_token:${companyId}`)).toBeNull();
  });

  it('desktop and phone clients keep the token as before, without the header', async () => {
    const store = new MemorySecretStore();
    const s = server();
    const c = createClient({ baseUrl: 'http://shop', companyId, store, fetchImpl: s.fetchImpl, autoRefresh: false });
    await c.auth.login('owner', 'pw');
    expect(await store.get(`refresh_token:${companyId}`)).toBe('secret-1');
    expect(s.seen.some((r) => 'x-chimppos-client' in r.headers)).toBe(false);
  });
});
