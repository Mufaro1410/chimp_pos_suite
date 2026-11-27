/** Where long-lived secrets (the refresh token) are kept. Desktop uses the OS keychain; web uses browser storage. */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export class MemorySecretStore implements SecretStore {
  private readonly map = new Map<string, string>();
  async get(key: string) {
    return this.map.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.map.set(key, value);
  }
  async delete(key: string) {
    this.map.delete(key);
  }
}

/**
 * Browser storage. NOTE: anything in localStorage is readable by script running on the page, so the
 * web build should be served with a strict Content-Security-Policy. The desktop build should use the OS
 * keychain instead (see the Tauri secret store).
 */
export class WebSecretStore implements SecretStore {
  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
    private readonly prefix = 'chimppos.secret.',
  ) {}
  async get(key: string) {
    return this.storage.getItem(this.prefix + key);
  }
  async set(key: string, value: string) {
    this.storage.setItem(this.prefix + key, value);
  }
  async delete(key: string) {
    this.storage.removeItem(this.prefix + key);
  }
}
