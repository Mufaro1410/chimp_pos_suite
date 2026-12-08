import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TIMING, ApiError, NetworkError, OfflineEngine, createClient, type Api, type AuthState, type ChimpClient, type KeyValueStore, type OfflineState } from '@chimppos/core';
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { AppConfig } from './config';
import { isWebApp, platformFetch, platformSecretStore } from './platform';

interface Ctx {
  client: ChimpClient;
  config: AppConfig;
  offline: OfflineEngine;
}
const ClientContext = createContext<Ctx | null>(null);

/**
 * The desktop till keeps selling without a connection (a hosted server and the shop's internet drops).
 * The web app cannot: it is loaded from the server, so without the server there is no page at all.
 */
export const sellsOffline = () => !isWebApp();

/** The offline copy and outbox live in this computer's local storage. */
const localStore: KeyValueStore = {
  get: async (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: async (k, v) => {
    localStorage.setItem(k, v);
  },
};

function makeQueryClient(engine: OfflineEngine) {
  // every request tells the offline engine whether the server can be reached
  const seen = (e: unknown) => {
    if (e instanceof NetworkError && sellsOffline()) engine.markOffline(e.message);
  };
  return new QueryClient({
    queryCache: new QueryCache({ onError: seen, onSuccess: () => engine.markOnline() }),
    mutationCache: new MutationCache({ onError: seen, onSuccess: () => engine.markOnline() }),
    defaultOptions: {
      // The server often lives on the local network, where navigator.onLine can be false while it is
      // perfectly reachable. Always try the request and report a real error instead of silently pausing.
      mutations: { networkMode: 'always' },
      queries: {
        networkMode: 'always',
        staleTime: TIMING.pageDataFresh,
        refetchOnWindowFocus: false,
        // A 4xx will not fix itself: only retry network blips and 5xx.
        retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      },
    },
  });
}

export function ClientProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  const value = useMemo(() => {
    const client = createClient({
      baseUrl: config.baseUrl,
      companyId: config.companyId,
      deviceLabel: config.deviceLabel,
      store: platformSecretStore(),
      fetchImpl: platformFetch(),
      cookieSession: isWebApp(),
      // opened without a connection, the till carries on as the last person signed in
      resumeOffline: sellsOffline(),
    });
    const offline = new OfflineEngine(client.api, client.auth, config.baseUrl, config.companyId, config.deviceLabel, localStore);
    return { client, config, offline };
  }, [config.baseUrl, config.companyId, config.deviceLabel]);
  const queryClient = useMemo(() => {
    const qc = makeQueryClient(value.offline);
    // sales sent from the outbox change the same figures a sale at the till does
    value.offline.onApplied = () => {
      for (const k of ['sales', 'stock', 'movements', 'dashboard', 'sales-trend', 'report', 'alerts', 'session-summary', 'pos-products']) void qc.invalidateQueries({ queryKey: [k] });
    };
    return qc;
  }, [value]);

  // the offline engine runs while someone is signed in (desktop app only)
  useEffect(() => {
    if (!sellsOffline()) return;
    const { auth } = value.client;
    const engine = value.offline;
    let started = false;
    let alive = true;
    let unsub = () => {};
    void engine.load().then(() => {
      if (!alive) return;
      const sync = () => {
        const signedIn = auth.getState().status === 'signed_in';
        if (signedIn && !started) { engine.start(); started = true; }
        if (!signedIn && started) { engine.stop(); started = false; }
      };
      sync();
      unsub = auth.subscribe(sync);
    });
    return () => {
      alive = false;
      unsub();
      engine.stop();
    };
  }, [value]);

  // Cached server data belongs to the person who fetched it. When the signed-in user changes (or signs
  // out) drop everything, so the next person never sees the previous person's figures.
  const lastUser = useRef<string | null>(null);
  useEffect(() => {
    const { auth } = value.client;
    const onChange = () => {
      const id = auth.getState().user?.user_id ?? null;
      if (id !== lastUser.current) {
        if (lastUser.current !== null || id === null) queryClient.clear();
        lastUser.current = id;
      }
    };
    onChange();
    const unsubscribe = auth.subscribe(onChange);
    return () => {
      unsubscribe();
    };
  }, [value, queryClient]);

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
export const useConfig = () => useCtx().config;

export function useAuth(): AuthState & { can: (p: string) => boolean; canAny: (...p: string[]) => boolean } {
  const { auth } = useClient();
  const state = useSyncExternalStore(auth.subscribe, auth.getState, auth.getState);
  return { ...state, can: (p) => auth.can(p), canAny: (...p) => auth.canAny(...p) };
}

/** The offline engine and its state: online or not, sales waiting to be sent, the local copy. */
export function useOffline(): OfflineState & { engine: OfflineEngine; capable: boolean } {
  const engine = useCtx().offline;
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  return { ...state, engine, capable: sellsOffline() };
}
