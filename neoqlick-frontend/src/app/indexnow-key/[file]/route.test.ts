import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: 'cruising.neoqlick.com' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: host.value }) }));

import { GET } from './route';

const KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const ask = (file: string) => GET(new Request('http://x'), { params: Promise.resolve({ file }) });

describe('/<key>.txt', () => {
  beforeEach(() => {
    host.value = 'cruising.neoqlick.com';
    vi.stubEnv('INDEXNOW_KEY', KEY);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('serves the key as plain text', async () => {
    const response = await ask(`${KEY}.txt`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe(KEY);
  });

  it('answers 404 to another name', async () => {
    expect((await ask('abcdef12.txt')).status).toBe(404);
  });

  it('answers 404 when the key is unset, empty or not a key', async () => {
    for (const value of ['', '   ', 'not-hex']) {
      vi.stubEnv('INDEXNOW_KEY', value);
      expect((await ask(`${KEY}.txt`)).status, value).toBe(404);
      expect((await ask(`${value}.txt`)).status, value).toBe(404);
    }
  });

  it("answers 404 on a host that is not Cruising's", async () => {
    host.value = 'neoqlick.com';
    expect((await ask(`${KEY}.txt`)).status).toBe(404);
  });
});
