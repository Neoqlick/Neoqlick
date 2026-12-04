import { describe, expect, it } from 'vitest';
import { networkPrefix, quotaKey } from './network.js';

describe('networkPrefix', () => {
  it('is the /24 of an IPv4 address, whether or not it comes IPv4-mapped', () => {
    expect(networkPrefix('203.0.113.5')).toBe('4:203.0.113');
    expect(networkPrefix('203.0.113.250')).toBe('4:203.0.113');
    expect(networkPrefix('::ffff:203.0.113.5')).toBe('4:203.0.113');
    expect(networkPrefix('203.0.114.5')).not.toBe(networkPrefix('203.0.113.5'));
  });

  it('is the /48 of an IPv6 address, however it is written', () => {
    const a = networkPrefix('2001:db8:abcd:1::1');
    expect(a).toBe('6:2001:0db8:abcd');
    expect(networkPrefix('2001:DB8:ABCD:ffff:1:2:3:4')).toBe(a);
    expect(networkPrefix('2001:db8:abcd::')).toBe(a);
    expect(networkPrefix('2001:db8:abce::1')).not.toBe(a);
    expect(networkPrefix('::1')).toBe('6:0000:0000:0000');
  });

  it('is null for anything else', () => {
    expect(networkPrefix(undefined)).toBeNull();
    expect(networkPrefix('')).toBeNull();
    expect(networkPrefix('not an ip')).toBeNull();
    expect(networkPrefix('1.2.3')).toBeNull();
    expect(networkPrefix('1:2:3:4:5:6:7:8:9')).toBeNull();
  });
});

describe('quotaKey', () => {
  it('is the full IPv4 address, mapped or not, and the /64 of an IPv6 one', () => {
    expect(quotaKey('203.0.113.5')).toBe('4:203.0.113.5');
    expect(quotaKey('::ffff:203.0.113.5')).toBe('4:203.0.113.5');
    expect(quotaKey('203.0.113.5')).not.toBe(quotaKey('203.0.113.6'));
    const a = quotaKey('2001:db8:abcd:12::1');
    expect(a).toBe('6:2001:0db8:abcd:0012');
    expect(quotaKey('2001:DB8:ABCD:12:ffff:ffff:ffff:ffff')).toBe(a);
    expect(quotaKey('2001:db8:abcd:13::1')).not.toBe(a);
  });

  it('is null for anything else', () => {
    for (const ip of [undefined, '', 'nonsense', '1.2.3', '1:2:3:4:5:6:7:8:9']) {
      expect(quotaKey(ip)).toBeNull();
    }
  });
});
