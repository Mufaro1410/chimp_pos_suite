import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { WebSecretStore, type SecretStore } from '@chimppos/core';

/**
 * The refresh token lives in the phone's keychain (iOS) / keystore (Android). SecureStore keys allow
 * only letters, digits, ".", "-" and "_", so the core's "refresh_token:<company>" becomes
 * "chimppos.refresh_token.<company>". The web build (used for testing) falls back to browser storage.
 */
class DeviceSecretStore implements SecretStore {
  private key(k: string) {
    return `chimppos.${k.replace(/[^A-Za-z0-9._-]/g, '.')}`;
  }
  get(k: string) {
    return SecureStore.getItemAsync(this.key(k));
  }
  set(k: string, v: string) {
    return SecureStore.setItemAsync(this.key(k), v, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  }
  delete(k: string) {
    return SecureStore.deleteItemAsync(this.key(k));
  }
}

export function secretStore(): SecretStore {
  return Platform.OS === 'web' ? new WebSecretStore(window.localStorage) : new DeviceSecretStore();
}

/** Plain settings (server address, company, register): not secret. */
export const settings = {
  get: (k: string) => AsyncStorage.getItem(k),
  set: (k: string, v: string) => AsyncStorage.setItem(k, v),
  remove: (k: string) => AsyncStorage.removeItem(k),
};

/**
 * Idempotency keys must be unpredictable. Hermes has no crypto.getRandomValues, which the core's uuid()
 * uses when present, so provide it from expo-crypto before anything runs.
 */
export function installCrypto() {
  const g = globalThis as { crypto?: Partial<Crypto> };
  if (g.crypto?.getRandomValues) return;
  g.crypto = { ...(g.crypto ?? {}), getRandomValues: Crypto.getRandomValues as Crypto['getRandomValues'], randomUUID: Crypto.randomUUID as Crypto['randomUUID'] };
}
