import { ApiError, HttpClient, NetworkError } from './http';
import type { LoginResponse, MeUser, TokenResponse } from './types';
import type { SecretStore } from './storage';

export type AuthStatus = 'initializing' | 'signed_out' | 'signed_in';

export interface AuthState {
  status: AuthStatus;
  user: MeUser | null;
  /** An administrator reset this password: the user must choose a new one before doing anything else. */
  mustChangePassword: boolean;
  /** Set when the stored session could not be restored because the server is unreachable. */
  offline: boolean;
}

export interface AuthOptions {
  companyId: string;
  deviceLabel?: string;
  /** Refresh the access token shortly before it expires (default true). */
  autoRefresh?: boolean;
  /**
   * Keep working when the app starts without a connection (default false): the last signed-in user is
   * remembered with the refresh token, and a restore that cannot reach the server signs that user back in
   * with `offline: true`. Call restore() again once the server is reachable to get a fresh access token.
   */
  resumeOffline?: boolean;
}

const refreshKey = (companyId: string) => `refresh_token:${companyId}`;

/** Header that asks the server to keep the refresh token in an HttpOnly cookie (web app). */
export const WEB_CLIENT_HEADER = 'x-chimppos-client';
/**
 * Stored instead of the refresh token when the server keeps it in a cookie: it only says "there may be a
 * session to resume". The server takes the real token from the cookie when the body's token is empty.
 */
export const COOKIE_SESSION = 'cookie-session';
const sendable = (token: string) => (token === COOKIE_SESSION ? '' : token);
const userKey = (companyId: string) => `user:${companyId}`;

/**
 * Holds the session: the short-lived access token lives in memory, the rotating refresh token in the
 * SecretStore. Refreshes are single-flight (concurrent 401s share one refresh), and the new refresh token
 * is persisted BEFORE anything else because the old one dies after the server's grace window.
 */
export class AuthManager {
  private access: string | null = null;
  private state: AuthState = { status: 'initializing', user: null, mustChangePassword: false, offline: false };
  private readonly listeners = new Set<() => void>();
  private refreshing: Promise<boolean> | null = null;
  private restoring: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private http!: HttpClient;

  constructor(
    private readonly store: SecretStore,
    private readonly opts: AuthOptions,
  ) {}

  /** Wired by createClient(): the HttpClient needs this manager's hooks and this manager needs the client. */
  attach(http: HttpClient) {
    this.http = http;
  }

  readonly getAccessToken = () => this.access;
  readonly getState = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  can(permission: string): boolean {
    return this.state.user?.permissions.includes(permission) ?? false;
  }
  canAny(...permissions: string[]): boolean {
    return permissions.some((p) => this.can(p));
  }

  private set(patch: Partial<AuthState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Try to resume a previous session from the stored refresh token. Safe to call repeatedly. */
  restore(): Promise<void> {
    this.restoring ??= this.doRestore().finally(() => {
      this.restoring = null;
    });
    return this.restoring;
  }

  private async doRestore(): Promise<void> {
    const token = await this.store.get(refreshKey(this.opts.companyId));
    if (!token) {
      this.set({ status: 'signed_out', user: null, offline: false });
      return;
    }
    try {
      const ok = await this.exchange(token);
      if (ok) await this.loadUser();
      else this.set({ status: 'signed_out', user: null, offline: false });
    } catch (e) {
      if (!(e instanceof NetworkError)) throw e;
      // Keep the stored token: the session may be fine, we just cannot tell right now.
      const cached = this.opts.resumeOffline ? await this.cachedUser() : null;
      if (cached && !cached.must_change_password) {
        this.set({ status: 'signed_in', user: cached, mustChangePassword: false, offline: true });
      } else {
        this.set({ status: 'signed_out', user: null, offline: true });
      }
    }
  }

  private async cachedUser(): Promise<MeUser | null> {
    try {
      const raw = await this.store.get(userKey(this.opts.companyId));
      return raw ? (JSON.parse(raw) as MeUser) : null;
    } catch {
      return null;
    }
  }

  async login(username: string, password: string): Promise<void> {
    const res = await this.http.post<LoginResponse>(
      '/auth/login',
      {
        company_id: this.opts.companyId,
        username: username.trim(),
        password,
        device_label: this.opts.deviceLabel,
      },
      { auth: false },
    );
    await this.applyTokens(res);
    await this.loadUser();
  }

  async logout(): Promise<void> {
    const token = await this.store.get(refreshKey(this.opts.companyId));
    if (token) {
      try {
        await this.http.post('/auth/logout', { refresh_token: sendable(token) }, { auth: false });
      } catch {
        // Signing out locally must work even when the server is unreachable.
      }
    }
    await this.clearLocal();
  }

  /** Ends every session of this user on every device. */
  async logoutAll(): Promise<void> {
    try {
      await this.http.post('/auth/logout-all');
    } finally {
      await this.clearLocal();
    }
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const res = await this.http.post<TokenResponse>('/auth/change-password', {
      current_password: currentPassword,
      new_password: newPassword,
    });
    await this.applyTokens(res);
    await this.loadUser();
  }

  /** `HttpClient.onUnauthorized` hook: true when a fresh access token is now available. */
  readonly refreshAccessToken = (): Promise<boolean> => {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const token = await this.store.get(refreshKey(this.opts.companyId));
      if (!token) {
        await this.clearLocal();
        return false;
      }
      try {
        return await this.exchange(token);
      } catch (e) {
        if (e instanceof NetworkError) return false; // transient: stay signed in, caller reports the error
        throw e;
      }
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  };

  /** Exchange a refresh token for a new pair. Returns false (and signs out) if the session is over. */
  private async exchange(refreshToken: string): Promise<boolean> {
    try {
      const res = await this.http.post<TokenResponse>(
        '/auth/refresh',
        { refresh_token: sendable(refreshToken), device_label: this.opts.deviceLabel },
        { auth: false },
      );
      await this.applyTokens(res);
      return true;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.code === 'INVALID_REFRESH_TOKEN')) {
        await this.clearLocal();
        return false;
      }
      throw e;
    }
  }

  private async applyTokens(t: TokenResponse): Promise<void> {
    await this.store.set(refreshKey(this.opts.companyId), t.refresh_token || COOKIE_SESSION); // persist first
    this.access = t.access_token;
    this.set({ mustChangePassword: t.must_change_password });
    this.scheduleRefresh(t.expires_in);
  }

  private scheduleRefresh(expiresInSeconds: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.opts.autoRefresh === false) return;
    const delayMs = Math.max(5_000, expiresInSeconds * 0.8 * 1000);
    this.timer = setTimeout(() => {
      void this.refreshAccessToken().catch(() => undefined);
    }, delayMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async loadUser(): Promise<void> {
    const me = await this.http.get<MeUser>('/auth/me');
    if (this.opts.resumeOffline) await this.store.set(userKey(this.opts.companyId), JSON.stringify(me));
    this.set({ status: 'signed_in', user: me, mustChangePassword: me.must_change_password, offline: false });
  }

  /** Re-read the current user (e.g. after roles changed). */
  async reloadUser(): Promise<void> {
    await this.loadUser();
  }

  private async clearLocal(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.access = null;
    await this.store.delete(refreshKey(this.opts.companyId));
    await this.store.delete(userKey(this.opts.companyId));
    this.set({ status: 'signed_out', user: null, mustChangePassword: false, offline: false });
  }

  /** Test hook: simulate an expired access token. */
  __expireAccessToken() {
    this.access = 'expired.invalid.token';
  }
}
