import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, createClient, type Api, type AuthState, type ChimpClient } from '@chimppos/core';
import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { AppConfig } from './config';
import { isWebApp, platformFetch, platformSecretStore } from './platform';

interface Ctx {
  client: ChimpClient;
  config: AppConfig;
}
const ClientContext = createContext<Ctx | null>(null);

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      // The server often lives on the local network, where navigator.onLine can be false while it is
      // perfectly reachable. Always try the request and report a real error instead of silently pausing.
      mutations: { networkMode: 'always' },
      queries: {
        networkMode: 'always',
        staleTime: 15_000,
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
    });
    return { client, config };
  }, [config.baseUrl, config.companyId, config.deviceLabel]);
  const queryClient = useMemo(makeQueryClient, [value]);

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
