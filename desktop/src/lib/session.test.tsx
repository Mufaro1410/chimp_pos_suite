// Integration test (needs the backend): the data cache must not outlive the person who fetched it.
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createSetupClient, uuid, type ChimpClient } from '@chimppos/core';
import { render, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { ClientProvider, useClient } from './session';

const BASE = process.env.CHIMP_API ?? 'http://127.0.0.1:3000';
const PW = 'CorrectHorseBattery!42';
let companyId = '';
let up = false;

beforeAll(async () => {
  try {
    up = (await fetch(`${BASE}/health`)).ok;
  } catch {
    up = false;
  }
  if (!up) return;
  const sfx = uuid().slice(0, 8);
  const res = await createSetupClient(BASE).api.registerShop({ companyName: `Cache ${sfx}`, currency: 'USD', ownerName: 'Owner', username: 'owner', email: `o${sfx}@example.com`, password: PW });
  companyId = res.company_id;
});

function mount() {
  let qc!: QueryClient;
  let client!: ChimpClient;
  function Probe() {
    qc = useQueryClient();
    client = useClient();
    return null;
  }
  localStorage.clear();
  render(<ClientProvider config={{ baseUrl: BASE, companyId, deviceLabel: 'test' }}><Probe /></ClientProvider>);
  return { qc, client };
}

describe('query cache vs. signed-in user', () => {
  it('backend is reachable', () => expect(up).toBe(true));

  it('is emptied when the user signs out, so the next person never sees it', async () => {
    const { qc, client } = mount();
    await client.auth.login('owner', PW);
    qc.setQueryData(['dashboard'], { sales_total: '999.00' });
    expect(qc.getQueryData(['dashboard'])).toBeTruthy();
    await client.auth.logout();
    await waitFor(() => expect(qc.getQueryData(['dashboard'])).toBeUndefined());
  });

  it('is emptied when a different user signs in on the same device', async () => {
    const { qc, client } = mount();
    await client.auth.login('owner', PW);
    const roles = await client.http.get<{ id: string; role_key: string }[]>('/roles');
    await client.http.post('/users', { name: 'Cathy', username: 'cathy', initial_password: PW, role_ids: [roles.find((r) => r.role_key === 'cashier')!.id] });
    qc.setQueryData(['owner-only'], 'secret');
    await client.auth.logout();
    await client.auth.login('cathy', PW);
    expect(qc.getQueryData(['owner-only'])).toBeUndefined();
  });

  it('keeps the cache while the same user stays signed in (token refresh must not wipe it)', async () => {
    const { qc, client } = mount();
    await client.auth.login('owner', PW);
    qc.setQueryData(['keep'], 1);
    client.auth.__expireAccessToken();
    await client.api.shop.get(); // triggers a transparent refresh
    expect(qc.getQueryData(['keep'])).toBe(1);
  });
});
