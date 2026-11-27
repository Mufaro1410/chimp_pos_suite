import { describe, expect, it } from 'vitest';
import { MemorySecretStore, createClient } from '../src';

const companyId = '0f8fad5b-d9cb-469f-a165-70867728950e';
const me = {
  user_id: 'u1', company_id: companyId, name: 'Chipo', username: 'chipo', email: null, must_change_password: false,
  permissions: ['sales.create'], roles: [], company: { id: companyId, name: 'Shop', default_currency: 'USD' },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A server that answers until `down` is set, then behaves like a dropped Wi-Fi. */
function server() {
  const state = { down: false };
  const fetchImpl = (async (url: string | URL | Request) => {
    if (state.down) throw new TypeError('Network request failed');
    const u = String(url);
    if (u.endsWith('/auth/login') || u.endsWith('/auth/refresh')) return json({ access_token: 'a', refresh_token: 'r', expires_in: 900, must_change_password: false });
    if (u.endsWith('/auth/me')) return json(me);
    return json({}, 404);
  }) as typeof fetch;
  return { state, fetchImpl };
}

describe('starting without a connection', () => {
  it('signs the last user back in, offline, when asked to', async () => {
    const store = new MemorySecretStore();
    const s = server();
    const first = createClient({ baseUrl: 'http://shop', companyId, store, fetchImpl: s.fetchImpl, resumeOffline: true, autoRefresh: false });
    await first.auth.login('chipo', 'x');
    s.state.down = true;
    const again = createClient({ baseUrl: 'http://shop', companyId, store, fetchImpl: s.fetchImpl, resumeOffline: true, autoRefresh: false });
    await again.auth.restore();
    expect(again.auth.getState()).toMatchObject({ status: 'signed_in', offline: true, user: { name: 'Chipo' } });
    // back online: restore gets a fresh token and clears the flag
    s.state.down = false;
    await again.auth.restore();
    expect(again.auth.getState()).toMatchObject({ status: 'signed_in', offline: false });
  });
  it('stays signed out without the option (the desktop) and after signing out', async () => {
    const store = new MemorySecretStore();
    const s = server();
    const a = createClient({ baseUrl: 'http://shop', companyId, store, fetchImpl: s.fetchImpl, autoRefresh: false });
    await a.auth.login('chipo', 'x');
    s.state.down = true;
    const b = createClient({ baseUrl: 'http://shop', companyId, store, fetchImpl: s.fetchImpl, autoRefresh: false });
    await b.auth.restore();
    expect(b.auth.getState()).toMatchObject({ status: 'signed_out', offline: true });

    const store2 = new MemorySecretStore();
    s.state.down = false;
    const c = createClient({ baseUrl: 'http://shop', companyId, store: store2, fetchImpl: s.fetchImpl, resumeOffline: true, autoRefresh: false });
    await c.auth.login('chipo', 'x');
    await c.auth.logout();
    s.state.down = true;
    const d = createClient({ baseUrl: 'http://shop', companyId, store: store2, fetchImpl: s.fetchImpl, resumeOffline: true, autoRefresh: false });
    await d.auth.restore();
    expect(d.auth.getState().status).toBe('signed_out');
  });
});
