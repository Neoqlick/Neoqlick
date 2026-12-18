import { describe, expect, it, vi } from 'vitest';
import type { CruisingInboxService } from '../cruising/cruising-inbox.service.js';
import type { SwipeInboxService } from '../swipe/swipe-inbox.service.js';
import type { InboxRead, InboxReadOptions, InboxState } from './inbox.rules.js';
import { InboxService } from './inbox.service.js';
import { inboxQuerySchema } from './inbox.schemas.js';

const at = '2026-12-01T10:00:00.000Z';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function source(app: 'SWIPE' | 'CRUISING', state: InboxState, ids: number[]) {
  const read = vi.fn((_userId: string, options: InboxReadOptions): Promise<InboxRead> =>
    Promise.resolve({
      state,
      entries:
        options.limit > 0
          ? ids.map((n) => ({
              activityAt: new Date(at),
              item: {
                app,
                id: id(n),
                name: 'x',
                unread: 0,
                mine: false,
                lastMessageAt: null,
                createdAt: at,
              },
            }))
          : [],
    }),
  );
  return { app, read };
}

function build(swipe: ReturnType<typeof source>, cruising: ReturnType<typeof source>) {
  return new InboxService(
    swipe as unknown as SwipeInboxService,
    cruising as unknown as CruisingInboxService,
  );
}

describe('InboxService', () => {
  it('asks each app for one row more than the page and reports both standings', async () => {
    const swipe = source('SWIPE', 'OK', [1, 2]);
    const cruising = source('CRUISING', 'TERMS', []);
    const view = await build(swipe, cruising).list('u', inboxQuerySchema.parse({ limit: '2' }));
    expect(swipe.read.mock.calls[0]?.[1].limit).toBe(3);
    expect(view.apps).toEqual({ SWIPE: 'OK', CRUISING: 'TERMS' });
    expect(view.items).toHaveLength(2);
    expect(view.nextCursor).toBeNull();
  });

  it('only asks for the standing of the app the filter leaves out', async () => {
    const swipe = source('SWIPE', 'OK', [1]);
    const cruising = source('CRUISING', 'SUSPENDED', [2]);
    const view = await build(swipe, cruising).list('u', inboxQuerySchema.parse({ app: 'SWIPE' }));
    expect(cruising.read.mock.calls[0]?.[1].limit).toBe(0);
    expect(view.items.map((item) => item.app)).toEqual(['SWIPE']);
    expect(view.apps.CRUISING).toBe('SUSPENDED');
  });

  it('gives a cursor when more rows remain', async () => {
    const view = await build(
      source('SWIPE', 'OK', [1, 2, 3]),
      source('CRUISING', 'NOT_ENTERED', []),
    ).list('u', inboxQuerySchema.parse({ limit: '2' }));
    expect(view.nextCursor).toEqual(expect.any(String));
    expect(view.apps.CRUISING).toBe('NOT_ENTERED');
  });
});
