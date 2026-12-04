import { isIPv4, isIPv6 } from 'node:net';

/**
 * The network a visitor's address belongs to: the /24 of an IPv4 address and the /48 of an IPv6
 * one (an IPv4-mapped IPv6 address is read as the IPv4 one). Null when it is neither.
 */
export function networkPrefix(ip: string | undefined): string | null {
  if (!ip) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  const address = mapped?.[1] ?? ip;
  if (isIPv4(address)) return `4:${address.split('.').slice(0, 3).join('.')}`;
  if (isIPv6(address)) {
    const groups = expandIPv6(address);
    return groups ? `6:${groups.slice(0, 3).join(':')}` : null;
  }
  return null;
}

/** The eight 16-bit groups of an IPv6 address, as four hex digits each. */
function expandIPv6(address: string): string[] | null {
  const bare = address.split('%')[0] ?? address;
  const [head, tail, ...rest] = bare.split('::');
  if (rest.length > 0) return null;
  const left = head === undefined || head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  const zeros = tail === undefined ? [] : Array<string>(missing).fill('0');
  const groups = [...left, ...zeros, ...right];
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return null;
  return groups.map((group) => group.toLowerCase().padStart(4, '0'));
}

/**
 * Who a rate limit counts: the full IPv4 address (an IPv4-mapped IPv6 one is read as IPv4), or the
 * /64 of an IPv6 address, which is what one home or phone normally gets. Null when it is neither.
 * Unlike `networkPrefix` (the /24 or /48 a token is bound to) this is narrow, so one heavy user
 * behind a carrier's shared range does not use up everybody's quota.
 */
export function quotaKey(ip: string | undefined): string | null {
  if (!ip) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  const address = mapped?.[1] ?? ip;
  if (isIPv4(address)) return `4:${address}`;
  if (isIPv6(address)) {
    const groups = expandIPv6(address);
    return groups ? `6:${groups.slice(0, 4).join(':')}` : null;
  }
  return null;
}
