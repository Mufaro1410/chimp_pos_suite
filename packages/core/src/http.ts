/** Error returned by the API: `{ "error": { "code", "message" } }` plus the HTTP status. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;

  constructor(status: number, code: string, message: string, requestId: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

/** The server could not be reached (offline, DNS, refused, timeout). */
export class NetworkError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = 'NetworkError';
  }
}

export type Query = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Attach the bearer token and retry once after a refresh on 401 (default true). */
  auth?: boolean;
  signal?: AbortSignal;
  /** A longer time limit for one slow request (an import), instead of the client's default. */
  timeoutMs?: number;
}

export interface HttpClientOptions {
  baseUrl: string;
  /** Inject a different fetch (e.g. Tauri's HTTP plugin, which is not bound by CORS). */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  getAccessToken?: () => string | null;
  /** Called on 401; resolve true when a fresh token is available so the request can be retried. */
  onUnauthorized?: () => Promise<boolean>;
  /** Sent with every request (e.g. X-ChimpPOS-Client for the web app's cookie session). */
  headers?: Record<string, string>;
}

export function buildQuery(query?: Query): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

export class HttpClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly hooks: Pick<HttpClientOptions, 'getAccessToken' | 'onUnauthorized' | 'headers'>;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.hooks = { getAccessToken: options.getAccessToken, onUnauthorized: options.onUnauthorized, headers: options.headers };
  }

  get<T>(path: string, query?: Query, opts: Omit<RequestOptions, 'query' | 'body'> = {}) {
    return this.request<T>('GET', path, { ...opts, query });
  }
  post<T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'body'> = {}) {
    return this.request<T>('POST', path, { ...opts, body });
  }
  put<T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'body'> = {}) {
    return this.request<T>('PUT', path, { ...opts, body });
  }
  patch<T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'body'> = {}) {
    return this.request<T>('PATCH', path, { ...opts, body });
  }
  delete<T>(path: string, opts: Omit<RequestOptions, 'body'> = {}) {
    return this.request<T>('DELETE', path, opts);
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const auth = opts.auth ?? true;
    try {
      return await this.once<T>(method, path, opts, auth);
    } catch (e) {
      if (auth && e instanceof ApiError && e.status === 401 && this.hooks.onUnauthorized) {
        // Only an expired/invalid *access token* is worth a refresh; refresh-token errors have their own code.
        const refreshed = await this.hooks.onUnauthorized();
        if (refreshed) return this.once<T>(method, path, opts, auth);
      }
      throw e;
    }
  }

  private async once<T>(method: string, path: string, opts: RequestOptions, auth: boolean): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json', ...this.hooks.headers };
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (auth) {
      const token = this.hooks.getAccessToken?.();
      if (token) headers['authorization'] = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), opts.timeoutMs ?? this.timeoutMs);
    const onAbort = () => controller.abort(opts.signal?.reason);
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/v1${path}${buildQuery(opts.query)}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
    } catch (e) {
      if (opts.signal?.aborted) throw e; // caller cancelled: not a network failure
      throw new NetworkError(
        controller.signal.aborted ? 'The server did not respond in time' : 'Cannot reach the server',
        e,
      );
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }

    const requestId = response.headers.get('x-request-id');
    if (response.status === 204) return undefined as T;

    const text = await response.text();
    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }

    if (!response.ok) {
      const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new ApiError(
        response.status,
        err?.code ?? `HTTP_${response.status}`,
        err?.message ?? (text && text.length < 300 ? text : `Request failed (${response.status})`),
        requestId,
      );
    }
    return json as T;
  }
}
