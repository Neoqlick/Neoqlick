import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ value: '' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: host.value }) }));

import { appPath, requestWebapp, shortNext } from './webapp-request';

beforeEach(() => {
  host.value = 'app.neoqlick.com';
});

describe('a Server Action’s redirect to one of an app’s routes', () => {
  it('is short on the app’s own host', async () => {
    host.value = 'cruising.neoqlick.com';
    expect(await requestWebapp()).toBe('cruising');
    expect(await appPath('/es/cruising/messages/1', 'es')).toBe('/es/messages/1');
  });

  it('stays whole on the app host, which is no app’s own', async () => {
    expect(await requestWebapp()).toBeNull();
    for (const path of ['/es/cruising/messages/1', '/es/swipe/deck', '/es/videochat/room?x=1']) {
      expect(await appPath(path, 'es')).toBe(path);
      expect(await shortNext(path, 'es')).toBe(path);
    }
  });
});
