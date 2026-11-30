import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/env', () => ({ env: { API_URL: 'http://api.test/v1' } }));
vi.mock('next/headers', () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }));

const places = { countries: [{ countryCode: 'ES', count: 1, cities: [] }] };
const ok = () => new Response(JSON.stringify(places), { status: 200 });

describe('getPortalPlaces', () => {
  const fetchMock = vi.fn();
  let getPortalPlaces: () => Promise<unknown>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    ({ getPortalPlaces } = await import('./cruising'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks the public list, cached 300 s, with no Authorization or visitor address', async () => {
    fetchMock.mockResolvedValue(ok());
    expect(await getPortalPlaces()).toEqual(places);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit & { next?: unknown }];
    expect(url).toBe('http://api.test/v1/cruising/places');
    expect(init.next).toEqual({ revalidate: 300 });
    const headers = init.headers as Headers;
    expect(headers.has('Authorization')).toBe(false);
    expect(headers.has('X-Forwarded-For')).toBe(false);
  });

  it('is null when the API fails', async () => {
    fetchMock.mockRejectedValue(new Error('down'));
    expect(await getPortalPlaces()).toBeNull();
  });

  it('is null after 2 s even when the fetch never settles, and pauses for 20 s', async () => {
    fetchMock.mockReturnValue(new Promise(() => undefined));
    const pending = getPortalPlaces();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(19_000);
    expect(await getPortalPlaces()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValue(ok());
    await vi.advanceTimersByTimeAsync(1100);
    expect(await getPortalPlaces()).toEqual(places);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not pause after a success', async () => {
    fetchMock.mockImplementation(async () => ok());
    await getPortalPlaces();
    await getPortalPlaces();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
