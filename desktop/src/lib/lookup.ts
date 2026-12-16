import type { Api, Customer, Supplier } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useApi } from './session';

/** The API has no "get customer by id": walk the list (cached by React Query where used through hooks). Pages of 99:
 * the page helper asks for one extra row and the list allows at most 100. */
export async function findCustomer(api: Api, id: number): Promise<Customer | null> {
  for (let page = 0; page < 50; page++) {
    const p = await api.customers.page({ page, pageSize: 99 });
    const hit = p.items.find((c) => c.id === id);
    if (hit) return hit;
    if (!p.hasMore) return null;
  }
  return null;
}

export async function findSupplier(api: Api, id: number): Promise<Supplier | null> {
  for (let page = 0; page < 50; page++) {
    const p = await api.suppliers.page({ page, pageSize: 99 });
    const hit = p.items.find((c) => c.id === id);
    if (hit) return hit;
    if (!p.hasMore) return null;
  }
  return null;
}

export function useCustomer(id: number | null | undefined) {
  const api = useApi();
  return useQuery({ queryKey: ['customer', id], enabled: !!id, queryFn: () => findCustomer(api, id!), staleTime: 60_000 });
}

/** Names of the shop's users by id (for "served by" / "created by"). Empty for roles without users.view. */
export function useUserNames(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['user-names'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const map: Record<string, string> = {};
      for (let page = 0; page < 20; page++) {
        const p = await api.users.page({ page, pageSize: 100 });
        for (const u of p.items) map[u.id] = u.name;
        if (!p.hasMore) break;
      }
      return map;
    },
  });
}
