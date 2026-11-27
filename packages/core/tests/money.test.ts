import { describe, expect, it } from 'vitest';
import { d, formatMoney, formatQty, isDecimalString, sum, toWire } from '../src';

describe('money', () => {
  it('adds without floating point error', () => {
    expect(sum(['0.1', '0.2']).toFixed()).toBe('0.3');
    expect(d('19.99').times('3').toFixed()).toBe('59.97');
  });
  it('treats empty / invalid input as zero', () => {
    expect(d('').toFixed()).toBe('0');
    expect(d(undefined).toFixed()).toBe('0');
    expect(d('abc').toFixed()).toBe('0');
  });
  it('validates decimal strings', () => {
    expect(isDecimalString('12')).toBe(true);
    expect(isDecimalString('12.5')).toBe(true);
    expect(isDecimalString('0.0001')).toBe(true);
    expect(isDecimalString('0.00001')).toBe(false);
    expect(isDecimalString('-1')).toBe(false);
    expect(isDecimalString('1e3')).toBe(false);
    expect(isDecimalString('')).toBe(false);
  });
  it('produces wire text without exponent or trailing zeros', () => {
    expect(toWire('2.5000')).toBe('2.5');
    expect(toWire(3)).toBe('3');
    expect(toWire('0.0000001')).toBe('0.0000001');
  });
  it('formats money and quantities', () => {
    expect(formatMoney('1234.5', 'USD', 'en-US')).toBe('$1,234.50');
    expect(formatMoney('2.005', 'USD', 'en-US')).toBe('$2.01'); // half-up for display
    expect(formatMoney('1', 'ZZZ', 'en-US')).toContain('1.00'); // unknown currency never throws
    expect(formatQty('3.0000')).toBe('3');
    expect(formatQty('2.5000')).toBe('2.5');
  });
});
