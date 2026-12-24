import { TIMING, formatMoney, type AcceptedCurrency, type Numeric } from '@chimppos/core';

export { convertPrice, rateText } from '@chimppos/core';
import { useQuery } from '@tanstack/react-query';
import { useShopBasics } from './hooks';
import { useApi, useOffline } from './session';

/** Currencies the shop accepts, with their current rates (units per 1 unit of the shop's own currency). */
export function useCurrencies() {
  const api = useApi();
  const shop = useShopBasics();
  const q = useQuery({ queryKey: ['currencies'], queryFn: () => api.currencies.get(), staleTime: 60_000, refetchInterval: TIMING.currencies });
  // offline (the desktop app), the rates last seen online: a sale in ZiG uses them and the server
  // accepts it later at that rate
  const off = useOffline();
  const copy = off.capable && !off.online ? off.engine.getCatalog().currencies : null;
  const data = (off.capable && !off.online && copy ? { base_currency: copy.base, currencies: copy.items } : null) ?? q.data ?? (copy ? { base_currency: copy.base, currencies: copy.items } : undefined);
  const base = data?.base_currency ?? shop?.default_currency ?? 'USD';
  const others: AcceptedCurrency[] = (data?.currencies ?? []).filter((c) => !c.is_base && c.is_active);
  /** other currencies a sale can be made in right now (active, with a rate) */
  const sellable = others.filter((c) => c.rate !== null);
  return { ...q, base, others, sellable, rateOf: (code: string | null | undefined) => (!code || code === base ? '1' : sellable.find((c) => c.currency_code === code)?.rate ?? null) };
}

/** Formats money in a given currency (the shop's locale). */
export function useMoneyIn() {
  const shop = useShopBasics();
  const locale = shop?.locale?.replace('_', '-');
  return (v: Numeric, currency: string | null | undefined) => formatMoney(v, currency || shop?.default_currency || 'USD', locale);
}

