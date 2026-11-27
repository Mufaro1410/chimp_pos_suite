import { beforeAll, describe, expect, it } from 'vitest';
import { P, type ChimpClient } from '../src';
import { backendUp, newShop, signedIn } from './helpers';

let c: ChimpClient;
beforeAll(async () => {
  if (await backendUp()) c = await signedIn(await newShop('Perm'));
});

describe('permission constants', () => {
  it('every key in P exists on the server (a typo would silently hide UI)', async () => {
    const server = new Set((await c.api.permissions.list()).map((p) => p.permission_key));
    const missing = Object.entries(P).filter(([, key]) => !server.has(key));
    expect(missing).toEqual([]);
  });

  it('the owner holds every key the UI relies on', () => {
    const missing = Object.values(P).filter((k) => !c.auth.can(k));
    expect(missing).toEqual([]);
  });
});
