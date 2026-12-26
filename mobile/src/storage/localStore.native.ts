import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SQLite from 'expo-sqlite';
import { KV_GET, KV_INSERT_IF_ABSENT, KV_SCHEMA, KV_SET, SqliteStore, type KvDb, type LocalStore } from './sqliteStore';

/** Android and iOS: chimppos.db in the app's private files (expo-sqlite's own SQLite, no size cap). */
async function openKv(): Promise<KvDb> {
  const db = await SQLite.openDatabaseAsync('chimppos.db');
  for (const sql of KV_SCHEMA) await db.execAsync(sql);
  return {
    where: db.databasePath,
    get: async (k) => (await db.getFirstAsync<{ value: string }>(KV_GET, k))?.value ?? null,
    set: async (k, v) => {
      await db.runAsync(KV_SET, k, v);
    },
    insertIfAbsent: async (k, v) => {
      await db.runAsync(KV_INSERT_IF_ABSENT, k, v);
    },
  };
}

export const localStore: LocalStore = new SqliteStore(openKv, AsyncStorage);
