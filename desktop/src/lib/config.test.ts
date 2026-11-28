import { describe, expect, it } from 'vitest';
import { UUID_RE, loadConfig, normalizeBaseUrl, saveConfig, browserLink, defaultDeviceLabel, takeShopFromLink } from './config';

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

describe('the web app', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };

  it('remembers the shop from its link, on this server', () => {
    const storage = memory();
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(takeShopFromLink({ search: `?shop=${id}`, origin: 'https://pos.example.com' }, storage)).toBe(id);
    expect(loadConfig(storage)).toMatchObject({ baseUrl: 'https://pos.example.com', companyId: id });
  });

  it('ignores a link without a proper shop ID', () => {
    const storage = memory();
    expect(takeShopFromLink({ search: '?shop=nope', origin: 'https://pos.example.com' }, storage)).toBeNull();
    expect(takeShopFromLink({ search: '', origin: 'https://pos.example.com' }, storage)).toBeNull();
    expect(loadConfig(storage)).toBeNull();
  });

  it('names the browser in the session label', () => {
    const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
    const edge = chromeWin + ' Edg/131.0';
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    expect(defaultDeviceLabel(chromeWin, true)).toBe('Chrome on Windows');
    expect(defaultDeviceLabel(edge, true)).toBe('Edge on Windows');
    expect(defaultDeviceLabel(iphone, true)).toBe('Safari on iPhone/iPad');
    expect(defaultDeviceLabel(chromeWin, false)).toBe('Windows desktop');
  });

  it('builds the browser link for a shop', () => {
    expect(browserLink('https://pos.example.com/', 'abc')).toBe('https://pos.example.com/?shop=abc');
  });
});
