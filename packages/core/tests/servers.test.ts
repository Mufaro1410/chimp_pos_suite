import { describe, expect, it } from 'vitest';
import { CHIMPPOS_SERVER, defaultServer } from '../src/servers';

describe('defaultServer', () => {
  it('starts release builds on the hosted server', () => {
    expect(CHIMPPOS_SERVER).toBe('https://app.chimppos.com');
    expect(defaultServer({ dev: false })).toBe('https://app.chimppos.com');
  });
  it('leaves development builds to the developer', () => {
    expect(defaultServer({ dev: true })).toBe('');
  });
  it('lets a build choose another server', () => {
    expect(defaultServer({ dev: false, override: ' https://pos.myshop.co.zw ' })).toBe('https://pos.myshop.co.zw');
    expect(defaultServer({ dev: true, override: '' })).toBe('');
  });
});
