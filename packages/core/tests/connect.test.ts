import { describe, expect, it } from 'vitest';
import { connectCode, isLoopback, normalizeBaseUrl, parseConnectCode } from '../src';

const company = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('connect codes', () => {
  it('round-trips the server and company', () => {
    const code = connectCode('http://192.168.1.5:3000', company);
    expect(code.startsWith('chimppos://connect?')).toBe(true);
    expect(parseConnectCode(code)).toEqual({ baseUrl: 'http://192.168.1.5:3000', companyId: company });
  });
  it('rejects anything else', () => {
    expect(parseConnectCode('6001234567890')).toBeNull();
    expect(parseConnectCode('https://example.com')).toBeNull();
    expect(parseConnectCode('chimppos://connect?server=x%2&company=' + company)).toBeNull();
    expect(parseConnectCode('chimppos://connect?server=http%3A%2F%2Fa%3A1&company=nope')).toBeNull();
  });
  it('normalizes addresses and spots loopback', () => {
    expect(normalizeBaseUrl(' 10.0.0.2:3000/ ')).toBe('http://10.0.0.2:3000');
    expect(normalizeBaseUrl('')).toBeNull();
    expect(isLoopback('http://localhost:3000')).toBe(true);
    expect(isLoopback('http://127.0.0.1:3000')).toBe(true);
    expect(isLoopback('http://192.168.1.5:3000')).toBe(false);
  });
});
