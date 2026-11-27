import { describe, expect, it } from 'vitest';
import { UUID_RE, loadConfig, normalizeBaseUrl, saveConfig } from './config';

describe('normalizeBaseUrl', () => {
  it('accepts bare hosts, ports and full URLs', () => {
    expect(normalizeBaseUrl('192.168.1.20:3000')).toBe('http://192.168.1.20:3000');
    expect(normalizeBaseUrl('  localhost:3000  ')).toBe('http://localhost:3000');
    expect(normalizeBaseUrl('https://api.myshop.com/')).toBe('https://api.myshop.com');
    expect(normalizeBaseUrl('https://api.myshop.com/some/path')).toBe('https://api.myshop.com');
  });
  it('rejects empty or unparsable input', () => {
    expect(normalizeBaseUrl('')).toBeNull();
    expect(normalizeBaseUrl('   ')).toBeNull();
    expect(normalizeBaseUrl('http://')).toBeNull();
  });
});

describe('config storage', () => {
  it('round-trips and survives corruption', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(loadConfig(storage)).toBeNull();
    saveConfig({ baseUrl: 'http://x:1', companyId: 'abc', deviceLabel: 'Till 1' }, storage);
    expect(loadConfig(storage)).toEqual({ baseUrl: 'http://x:1', companyId: 'abc', deviceLabel: 'Till 1' });
    mem.set('chimppos.config.v1', '{not json');
    expect(loadConfig(storage)).toBeNull();
  });
  it('recognises company ids', () => {
    expect(UUID_RE.test('123e4567-e89b-12d3-a456-426614174000')).toBe(true);
    expect(UUID_RE.test('not-a-uuid')).toBe(false);
  });
});
