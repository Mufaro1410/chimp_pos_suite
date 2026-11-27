import { describe, expect, it } from 'vitest';
import { ApiError, HttpClient, NetworkError, buildQuery } from '../src';

describe('http client (no server needed)', () => {
  it('builds queries, skipping empty values', () => {
    expect(buildQuery({ a: 1, b: '', c: undefined, d: null, e: 'x y' })).toBe('?a=1&e=x+y');
    expect(buildQuery({})).toBe('');
  });

  it('maps the API error shape', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { code: 'INSUFFICIENT_STOCK', message: 'no' } }), {
        status: 409,
        headers: { 'x-request-id': 'req-1' },
      })) as typeof fetch;
    const http = new HttpClient({ baseUrl: 'http://x', fetchImpl });
    await expect(http.get('/a')).rejects.toMatchObject({ status: 409, code: 'INSUFFICIENT_STOCK', requestId: 'req-1' });
  });

  it('maps non-JSON failures to a generic code', async () => {
    const fetchImpl = (async () => new Response('Bad Gateway', { status: 502 })) as typeof fetch;
    const http = new HttpClient({ baseUrl: 'http://x', fetchImpl });
    const err = (await http.get('/a').catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('HTTP_502');
  });

  it('treats 204 as no content', async () => {
    const http = new HttpClient({ baseUrl: 'http://x', fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch });
    await expect(http.delete('/a')).resolves.toBeUndefined();
  });

  it('reports an unreachable server as NetworkError', async () => {
    const http = new HttpClient({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 2000 });
    await expect(http.get('/a')).rejects.toBeInstanceOf(NetworkError);
  });

  it('times out slow servers', async () => {
    const fetchImpl = ((_: unknown, init?: RequestInit) =>
      new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
    const http = new HttpClient({ baseUrl: 'http://x', fetchImpl, timeoutMs: 50 });
    const err = (await http.get('/a').catch((e) => e)) as NetworkError;
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.message).toMatch(/did not respond/);
  });

  it('does not retry login-style calls (auth:false) on 401', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code: 'INVALID_CREDENTIALS', message: 'x' } }), { status: 401 });
    }) as typeof fetch;
    let refreshes = 0;
    const http = new HttpClient({ baseUrl: 'http://x', fetchImpl, onUnauthorized: async () => (refreshes++, true) });
    await expect(http.post('/auth/login', {}, { auth: false })).rejects.toMatchObject({ status: 401 });
    expect(calls).toBe(1);
    expect(refreshes).toBe(0);
  });
});
