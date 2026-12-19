import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: 'swipe.neoqlick.com' }));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: host.value }),
}));

const { default: robots } = await import('./robots');

async function disallowed(value: string): Promise<string[]> {
  host.value = value;
  const rules = (await robots()).rules;
  const rule = Array.isArray(rules) ? rules[0] : rules;
  const list = rule?.disallow;
  return typeof list === 'string' ? [list] : (list ?? []);
}

describe('robots.txt', () => {
  it('keeps the private pages of Swipe, Flash and Now included, out of search', async () => {
    const list = await disallowed('swipe.neoqlick.com');
    for (const path of [
      '/*/deck',
      '/*/photos',
      '/*/me',
      '/*/matches',
      '/*/img/',
      '/*/swipe/',
      '/*/flash/',
      '/*/flash-file/',
      '/*/highlight/',
      '/*/highlight-file/',
      '/*/highlight-cover/',
      '/*/archive',
      '/*/archive-file/',
      '/*/create',
      '/*/my-flashes',
      '/*/now',
      '/*/notices',
    ]) {
      expect(list).toContain(path);
    }
  });

  it('keeps the private pages of Videochat, My profile and its old address, out of search', async () => {
    const list = await disallowed('videochat.neoqlick.com');
    for (const path of ['/*/room', '/*/contacts', '/*/me', '/*/settings', '/*/videochat/']) {
      expect(list).toContain(path);
    }
    expect(list).not.toContain('/*/rules');
  });

  it('adds nothing of Flash or Now to the other hosts', async () => {
    for (const other of ['cruising.neoqlick.com', 'videochat.neoqlick.com', 'neoqlick.com']) {
      const list = await disallowed(other);
      for (const path of [
        '/*/flash/',
        '/*/flash-file/',
        '/*/highlight/',
        '/*/archive',
        '/*/create',
        '/*/my-flashes',
        '/*/now',
        '/*/notices',
      ]) {
        expect(list, other).not.toContain(path);
      }
    }
  });

  it('disallows everything on the admin and account hosts', async () => {
    for (const h of ['admin.neoqlick.com', 'account.neoqlick.com']) {
      host.value = h;
      expect((await robots()).rules).toEqual([{ userAgent: '*', disallow: '/' }]);
    }
  });
});
