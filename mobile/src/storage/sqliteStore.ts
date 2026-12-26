/**
 * Where the offline engine keeps its copy of the products, the sales waiting to be sent and the parked
 * carts. On a phone that is an SQLite file (see localStore.native.ts). This file holds the logic only,
 * with no Expo imports, so the unit tests can run it against a real SQLite in Node.
 */

/** What the engine needs (core's KeyValueStore) plus where the data is, for Settings → Working offline. */
export interface LocalStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  describe(): Promise<string>;
}

/** The SQLite file, opened. */
export interface KvDb {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  /** writes only if the key has no value yet (moving old data must never overwrite newer data) */
  insertIfAbsent(key: string, value: string): Promise<void>;
  /** the file's path */
  where: string;
}

/** AsyncStorage: where earlier versions kept everything, and the fallback. */
export interface OldStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** WAL + synchronous=FULL: a sale written is on the disk before the call returns, even if the phone dies. */
export const KV_SCHEMA = [
  'PRAGMA journal_mode = WAL',
  'PRAGMA synchronous = FULL',
  'CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)',
];
export const KV_GET = 'SELECT value FROM kv WHERE key = ?';
export const KV_SET =
  'INSERT INTO kv (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at';
export const KV_INSERT_IF_ABSENT = 'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING';

/**
 * The SQLite file, with AsyncStorage behind it. What an earlier version kept in AsyncStorage is moved
 * into the file the first time it is read and then removed there, so sales still waiting to be sent
 * survive the update and nothing is kept twice. If the file cannot be opened or written, the phone
 * carries on in AsyncStorage as before and Settings says why.
 */
export class SqliteStore implements LocalStore {
  private db: Promise<KvDb> | null = null;
  private broken: string | null = null;

  constructor(
    private readonly open: () => Promise<KvDb>,
    private readonly old: OldStore,
  ) {}

  private conn(): Promise<KvDb> {
    this.db ??= this.open();
    return this.db;
  }

  private fail(e: unknown) {
    if (this.broken === null) console.warn('Local database unavailable, using AsyncStorage instead:', e);
    this.broken = String(e instanceof Error ? e.message : e);
  }

  async get(key: string): Promise<string | null> {
    if (this.broken === null) {
      try {
        const db = await this.conn();
        const v = await db.get(key);
        if (v !== null && v !== undefined) return v;
        const earlier = await this.old.getItem(key);
        if (earlier === null) return null;
        await db.insertIfAbsent(key, earlier);
        await this.old.removeItem(key);
        return await db.get(key);
      } catch (e) {
        this.fail(e);
      }
    }
    return this.old.getItem(key);
  }

  async set(key: string, value: string): Promise<void> {
    if (this.broken === null) {
      try {
        const db = await this.conn();
        await db.set(key, value);
        await this.old.removeItem(key);
        return;
      } catch (e) {
        this.fail(e);
      }
    }
    await this.old.setItem(key, value);
  }

  async describe(): Promise<string> {
    if (this.broken === null) {
      try {
        return (await this.conn()).where;
      } catch (e) {
        this.fail(e);
      }
    }
    return `this phone’s app storage (the database could not be used: ${this.broken})`;
  }
}

/** AsyncStorage on its own: the web build used for testing. */
export function plainStore(old: OldStore, label: string): LocalStore {
  return { get: (k) => old.getItem(k), set: (k, v) => old.setItem(k, v), describe: async () => label };
}
