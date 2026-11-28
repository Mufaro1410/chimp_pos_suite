import { createApi, createPublicApi, type Api } from './api';
import { AuthManager, WEB_CLIENT_HEADER } from './auth';
import { HttpClient } from './http';
import type { SecretStore } from './storage';

export interface ClientOptions {
  baseUrl: string;
  companyId: string;
  store: SecretStore;
  deviceLabel?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  autoRefresh?: boolean;
  /** See AuthOptions.resumeOffline. */
  resumeOffline?: boolean;
  /**
   * For the web app served by the server itself: the server keeps the refresh token in an HttpOnly
   * cookie, so page scripts (and anything injected into the page) never see it.
   */
  cookieSession?: boolean;
}

export interface ChimpClient {
  http: HttpClient;
  auth: AuthManager;
  api: Api;
}

/** Wires the HTTP client, the session manager and the typed API together. */
export function createClient(o: ClientOptions): ChimpClient {
  const auth = new AuthManager(o.store, {
    companyId: o.companyId,
    deviceLabel: o.deviceLabel,
    autoRefresh: o.autoRefresh,
    resumeOffline: o.resumeOffline,
  });
  const http = new HttpClient({
    baseUrl: o.baseUrl,
    fetchImpl: o.fetchImpl,
    timeoutMs: o.timeoutMs,
    getAccessToken: auth.getAccessToken,
    onUnauthorized: auth.refreshAccessToken,
    headers: o.cookieSession ? { [WEB_CLIENT_HEADER]: 'web' } : undefined,
  });
  auth.attach(http);
  return { http, auth, api: createApi(http) };
}

/** For screens that run before a company is known (first-run setup). */
export function createSetupClient(baseUrl: string, fetchImpl?: typeof fetch) {
  const http = new HttpClient({ baseUrl, fetchImpl });
  return { http, api: createPublicApi(http) };
}

export interface HealthResult {
  ok: boolean;
  database?: string;
  error?: string;
}

/** `GET /health` lives outside /api/v1, so it is not part of the typed API. Never throws. */
export async function checkHealth(baseUrl: string, fetchImpl: typeof fetch = (...a) => fetch(...a), timeoutMs = 6000): Promise<HealthResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/health`, { signal: controller.signal });
    if (!res.ok) return { ok: false, error: `The server answered with status ${res.status}` };
    const body = (await res.json().catch(() => ({}))) as { status?: string; database?: string };
    return body.status === 'ok' ? { ok: true, database: body.database } : { ok: false, error: 'The server is up but reports a problem' };
  } catch {
    return { ok: false, error: 'Cannot reach the server at that address' };
  } finally {
    clearTimeout(timer);
  }
}
