import AsyncStorage from '@react-native-async-storage/async-storage';
import { plainStore, type LocalStore } from './sqliteStore';

/**
 * The web build (used for the browser tests) keeps browser storage. Android and iOS load
 * localStore.native.ts instead, which uses the SQLite file.
 */
export const localStore: LocalStore = plainStore(AsyncStorage, 'this browser’s storage');
