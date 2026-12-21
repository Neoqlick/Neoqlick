import { describe, expect, it } from 'vitest';
import { classifyHost, hostOfUrl, mainHost } from './hosts';

const MAIN = 'neoqlick.com';

describe('lib/hosts', () => {
  it('reads the main host from SITE_URL', () => {
    expect(mainHost('https://neoqlick.com')).toBe('neoqlick.com');
    expect(mainHost('http://neoqlick.localhost:3000/')).toBe('neoqlick.localhost:3000');
    expect(mainHost('https://www.neoqlick.com')).toBe('neoqlick.com');
    expect(mainHost(undefined)).toBe('neoqlick.com');
    expect(hostOfUrl('')).toBeNull();
    expect(hostOfUrl('nonsense')).toBeNull();
  });

  it.each([
    ['neoqlick.com', 'portal'],
    ['www.neoqlick.com', 'portal'],
    ['cruising.neoqlick.com', 'app'],
    ['swipe.neoqlick.com:443', 'app'],
    ['videochat.neoqlick.com', 'app'],
    ['account.neoqlick.com', 'account'],
    ['ACCOUNT.Neoqlick.com', 'account'],
    ['admin.neoqlick.com', 'admin'],
    ['app.neoqlick.com', 'shell'],
    ['APP.neoqlick.com:443', 'shell'],
    // Only that name: neither one under it nor one that starts the same.
    ['app.x.neoqlick.com', 'site'],
    ['apps.neoqlick.com', 'site'],
    ['app.evil.test', 'portal'],
    ['meetings.neoqlick.com', 'site'],
    ['stats.neoqlick.com', 'site'],
    // Not a subdomain of ours: nothing to route, the portal's defaults apply.
    ['evilneoqlick.com', 'portal'],
    ['neoqlick.com.evil.test', 'portal'],
    ['127.0.0.1:3000', 'portal'],
    [null, 'portal'],
  ])('classifies %s as %s', (host, kind) => {
    expect(classifyHost(host, MAIN)).toEqual({ kind });
  });

  it('works on local development hosts', () => {
    const dev = 'neoqlick.localhost:3000';
    expect(classifyHost('neoqlick.localhost:3000', dev).kind).toBe('portal');
    expect(classifyHost('cruising.neoqlick.localhost:3000', dev).kind).toBe('app');
    expect(classifyHost('account.neoqlick.localhost:3000', dev).kind).toBe('account');
    expect(classifyHost('admin.neoqlick.localhost:3000', dev).kind).toBe('admin');
    expect(classifyHost('app.neoqlick.localhost:3000', dev).kind).toBe('shell');
  });
});
