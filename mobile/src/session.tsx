import { MutationCache, QueryCache, QueryClient, QueryClientProvider, focusManager, useQuery } from '@tanstack/react-query';
import { AppState } from 'react-native';
import { ApiError, NetworkError, TIMING, createClient, formatMoney, type Api, type AuthState, type ChimpClient, type Numeric, OfflineEngine, type OfflineState } from '@chimppos/core';
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { AppConfig } from './config';
import { secretStore } from './platform';
import { localStore } from './storage/localStore';

interface Ctx {
  client: ChimpClient;
  offline: OfflineEngine;
  config: AppConfig;
  setConfig: (c: AppConfig) => void;
}
const ClientContext = createContext<Ctx | null>(null);

// Screens refresh only while the app is in front.
focusManager.setEventListener((setFocused) => {
  const sub = AppState.addEventListener('change', (s) => setFocused(s === 'active'));
  return () => sub.remove();
});

function makeQueryClient(engine: OfflineEngine) {
  // every request tells the offline engine whether the server can be reached
  const seen = (e: unknown) => {
    if (e instanceof NetworkError) engine.markOffline(e.message);
  };
  return new QueryClient({
    queryCache: new QueryCache({ onError: seen, onSuccess: () => engine.markOnline() }),
    mutationCache: new MutationCache({ onError: seen, onSuccess: () => engine.markOnline() }),
    defaultOptions: {
      // The server is usually on the shop's Wi-Fi: always try, and show a real error instead of pausing.
      mutations: { networkMode: 'always' },
      queries: {
        networkMode: 'always',
        staleTime: TIMING.pageDataFresh,
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      },
    },
  });
}

export function ClientProvider({ config, setConfig, children }: { config: AppConfig; setConfig: (c: AppConfig) => void; children: ReactNode }) {
  const client = useMemo(
    // resumeOffline: opened without a connection, the phone carries on as the last person signed in
    () => createClient({ baseUrl: config.baseUrl, companyId: config.companyId, deviceLabel: config.deviceLabel, store: secretStore(), resumeOffline: true }),
    [config.baseUrl, config.companyId, config.deviceLabel],
  );
  const offline = useMemo(
    () => new OfflineEngine(client.api, client.auth, config.baseUrl, config.companyId, config.deviceLabel, localStore),
    [client, config.baseUrl, config.companyId, config.deviceLabel],
  );
  const queryClient = useMemo(() => {
    const qc = makeQueryClient(offline);
    // sales sent from the outbox change the same figures a sale at the till does
    offline.onApplied = () => {
      for (const k of ['sales', 'stock', 'movements', 'dashboard', 'report', 'alerts', 'session-summary']) void qc.invalidateQueries({ queryKey: [k] });
    };
    return qc;
  }, [offline]);

  // the offline engine runs while someone is signed in
  useEffect(() => {
    let started = false;
    let unsub = () => {};
    void offline.load().then(() => {
      const sync = () => {
        const signedIn = client.auth.getState().status === 'signed_in';
        if (signedIn && !started) { offline.start(); started = true; }
        if (!signedIn && started) { offline.stop(); started = false; }
      };
      sync();
      unsub = client.auth.subscribe(sync);
    });
    // In the background (another app, screen off, phone in a pocket) the phone stays quiet: the
    // engine pauses, and the screens' timed refreshes stop (React Query follows `focusManager`).
    // Back in front, waiting sales are sent and anything due is refreshed straight away.
    const appState = AppState.addEventListener('change', (s) => {
      if (!started) return;
      if (s === 'active') offline.resume();
      else if (s === 'background') offline.pause();
    });
    return () => {
      unsub();
      appState.remove();
      offline.stop();
    };
  }, [client, offline]);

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

  const value = useMemo(() => ({ client, offline, config, setConfig }), [client, offline, config, setConfig]);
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

/** The offline engine and its state (online or not, sales waiting to be sent, …). */
export function useOffline(): OfflineState & { engine: OfflineEngine } {
  const engine = useCtx().offline;
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  return { ...state, engine };
}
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
  const q = useQuery({ queryKey: ['currencies'], queryFn: () => api.currencies.get(), staleTime: 60_000, refetchInterval: TIMING.currencies });
  const base = q.data?.base_currency ?? shop?.default_currency ?? 'USD';
  const sellable = (q.data?.currencies ?? []).filter((c) => !c.is_base && c.is_active && c.rate !== null);
  return { ...q, base, sellable, rateOf: (code: string | null | undefined): string | null => (!code || code === base ? '1' : sellable.find((c) => c.currency_code === code)?.rate ?? null) };
}

export function useTaxSetup() {
  const api = useApi();
  const company = useShop();
  const vatRegistered = !!company?.vat_registered;
  const engine = useCtx().offline;
  const rates = useQuery({ queryKey: ['tax-rates'], queryFn: () => api.tax.rates(), staleTime: 5 * 60_000, enabled: vatRegistered });
  // offline: the rates kept with the phone's copy of the catalogue
  return { vatRegistered, inclusive: company?.prices_include_tax ?? true, rates: rates.data ?? (vatRegistered ? engine.getCatalog().taxRates : undefined) };
}
