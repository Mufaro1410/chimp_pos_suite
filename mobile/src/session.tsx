import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ApiError, createClient, formatMoney, type Api, type AuthState, type ChimpClient, type Numeric } from '@chimppos/core';
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { AppConfig } from './config';
import { secretStore } from './platform';

interface Ctx {
  client: ChimpClient;
  config: AppConfig;
  setConfig: (c: AppConfig) => void;
}
const ClientContext = createContext<Ctx | null>(null);

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      // The server is usually on the shop's Wi-Fi: always try, and show a real error instead of pausing.
      mutations: { networkMode: 'always' },
      queries: {
        networkMode: 'always',
        staleTime: 15_000,
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      },
    },
  });
}

export function ClientProvider({ config, setConfig, children }: { config: AppConfig; setConfig: (c: AppConfig) => void; children: ReactNode }) {
  const client = useMemo(
    () => createClient({ baseUrl: config.baseUrl, companyId: config.companyId, deviceLabel: config.deviceLabel, store: secretStore() }),
    [config.baseUrl, config.companyId, config.deviceLabel],
  );
  const queryClient = useMemo(makeQueryClient, [client]);

  // Cached data belongs to whoever fetched it: drop it when a different person signs in, or on sign-out.
  const lastUser = useRef<string | null>(null);
  useEffect(() => {
    const onChange = () => {
      const id = client.auth.getState().user?.user_id ?? null;
      if (id !== lastUser.current) {
        if (lastUser.current !== null || id === null) queryClient.clear();
        lastUser.current = id;
      }
    };
    onChange();
    const off = client.auth.subscribe(onChange);
    void client.auth.restore();
    return () => {
      off();
    };
  }, [client, queryClient]);

  const value = useMemo(() => ({ client, config, setConfig }), [client, config, setConfig]);
  return (
    <ClientContext.Provider value={value}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ClientContext.Provider>
  );
}

function useCtx(): Ctx {
  const c = useContext(ClientContext);
  if (!c) throw new Error('ClientProvider is missing');
  return c;
}

export const useClient = () => useCtx().client;
export const useApi = (): Api => useCtx().client.api;
export const useConfig = () => {
  const { config, setConfig } = useCtx();
  return [config, setConfig] as const;
};

export function useAuth(): AuthState & { can: (p: string) => boolean } {
  const { auth } = useClient();
  const state = useSyncExternalStore(auth.subscribe, auth.getState, auth.getState);
  return { ...state, can: (p) => auth.can(p) };
}

export function useShop() {
  return useAuth().user?.company ?? null;
}

/** Money in a currency, in the shop's locale. */
export function useMoneyIn() {
  const shop = useShop();
  const locale = shop?.locale?.replace('_', '-');
  return (v: Numeric, currency?: string | null) => formatMoney(v, currency || shop?.default_currency || 'USD', locale);
}

export function useCurrencies() {
  const api = useApi();
  const shop = useShop();
  const q = useQuery({ queryKey: ['currencies'], queryFn: () => api.currencies.get(), staleTime: 60_000, refetchInterval: 5 * 60_000 });
  const base = q.data?.base_currency ?? shop?.default_currency ?? 'USD';
  const sellable = (q.data?.currencies ?? []).filter((c) => !c.is_base && c.is_active && c.rate !== null);
  return { ...q, base, sellable, rateOf: (code: string | null | undefined): string | null => (!code || code === base ? '1' : sellable.find((c) => c.currency_code === code)?.rate ?? null) };
}

export function useTaxSetup() {
  const api = useApi();
  const company = useShop();
  const vatRegistered = !!company?.vat_registered;
  const rates = useQuery({ queryKey: ['tax-rates'], queryFn: () => api.tax.rates(), staleTime: 5 * 60_000, enabled: vatRegistered });
  return { vatRegistered, inclusive: company?.prices_include_tax ?? true, rates: rates.data };
}
