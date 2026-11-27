import { useQuery } from '@tanstack/react-query';
import { formatMoney } from '@chimppos/core';
import { useApi, useAuth } from './session';

/** Name, currency and locale of the shop. Comes with the signed-in user, so it works for every role. */
export function useShopBasics() {
  const { user } = useAuth();
  return user?.company ?? null;
}

/** The full shop record (settings.view only). */
export function useShop() {
  const api = useApi();
  return useQuery({ queryKey: ['shop'], queryFn: () => api.shop.get(), staleTime: 5 * 60_000 });
}

export function useMoney() {
  const shop = useShopBasics();
  const currency = shop?.default_currency ?? 'USD';
  const locale = shop?.locale?.replace('_', '-');
  return (v: string | number | null | undefined) => formatMoney(v, currency, locale);
}

export function useUnits() {
  const api = useApi();
  return useQuery({ queryKey: ['units'], queryFn: () => api.units.list(), staleTime: 60 * 60_000 });
}
export function useCategories() {
  const api = useApi();
  return useQuery({ queryKey: ['categories'], queryFn: () => api.categories.list() });
}
export function useLocations() {
  const api = useApi();
  return useQuery({ queryKey: ['locations'], queryFn: () => api.locations.list() });
}

export { formatDateTime as fmtDateTime } from '@chimppos/core';

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}
