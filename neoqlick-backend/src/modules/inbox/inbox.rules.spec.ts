import { describe, expect, it } from 'vitest';
import {
  compareEntries,
  cursorBound,
  decodeCursor,
  encodeCursor,
  mergePage,
  type InboxApp,
  type InboxEntry,
} from './inbox.rules.js';
import { inboxQuerySchema } from './inbox.schemas.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const forged = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const entry = (app: InboxApp, n: number, at: string): InboxEntry => ({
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
});

describe('inbox order', () => {
  it('is newest first, then the app, then the id descending', () => {
    const rows = [
      entry('SWIPE', 1, '2026-12-01T10:00:00.000Z'),
      entry('CRUISING', 2, '2026-12-01T10:00:00.000Z'),
      entry('CRUISING', 3, '2026-12-01T10:00:00.000Z'),
      entry('SWIPE', 4, '2026-12-02T10:00:00.000Z'),
    ];
    const sorted = rows.toSorted(compareEntries).map((row) => [row.item.app, row.item.id]);
    expect(sorted).toEqual([
      ['SWIPE', id(4)],
      ['CRUISING', id(3)],
      ['CRUISING', id(2)],
      ['SWIPE', id(1)],
    ]);
  });

  it('cuts the page and says where the next one starts', () => {
    const a = [entry('CRUISING', 1, '2026-12-03T00:00:00.000Z')];
    const b = [
      entry('SWIPE', 2, '2026-12-02T00:00:00.000Z'),
      entry('SWIPE', 3, '2026-12-01T00:00:00.000Z'),
    ];
    const page = mergePage([a, b], 2);
    expect(page.items.map((item) => item.id)).toEqual([id(1), id(2)]);
    expect(page.next?.item.id).toBe(id(2));
    expect(mergePage([a, b], 3).next).toBeNull();
  });
});

describe('inbox cursor', () => {
  it('round-trips and is rejected when it is not one', () => {
    const row = entry('SWIPE', 7, '2026-12-01T10:00:00.000Z');
    expect(decodeCursor(encodeCursor(row))).toEqual({
      activityAt: row.activityAt,
      app: 'SWIPE',
      id: id(7),
    });
    expect(decodeCursor('not-a-cursor')).toBeNull();
    expect(decodeCursor(forged(['2026-12-01T10:00:00.000Z', 'VIDEOCHAT', id(1)]))).toBeNull();
    expect(decodeCursor(forged(['2026-12-01T10:00:00.000Z', 'SWIPE', "1'; DROP"]))).toBeNull();
    expect(decodeCursor(forged(['yesterday', 'SWIPE', id(1)]))).toBeNull();
    expect(decodeCursor(forged(['1999-12-31T23:59:59.999Z', 'SWIPE', id(1)]))).toBeNull();
    expect(decodeCursor(forged(['+010000-01-01T00:00:00.000Z', 'SWIPE', id(1)]))).toBeNull();
    expect(decodeCursor(forged(['2000-01-01T00:00:00.000Z', 'SWIPE', id(1)]))).not.toBeNull();
  });

  it('tells each app how its rows tie with the cursor', () => {
    const cursor = decodeCursor(encodeCursor(entry('CRUISING', 5, '2026-12-01T10:00:00.000Z')));
    expect(cursorBound('CRUISING', cursor)?.ties).toBe('idBefore');
    expect(cursorBound('SWIPE', cursor)?.ties).toBe('all');
    const swipe = decodeCursor(encodeCursor(entry('SWIPE', 5, '2026-12-01T10:00:00.000Z')));
    expect(cursorBound('CRUISING', swipe)?.ties).toBe('none');
    expect(cursorBound('SWIPE', null)).toBeNull();
  });
});

describe('inbox query', () => {
  it('defaults, bounds and refuses other apps', () => {
    expect(inboxQuerySchema.parse({})).toMatchObject({ unread: false, limit: 30 });
    expect(inboxQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(inboxQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(inboxQuerySchema.safeParse({ app: 'VIDEOCHAT' }).success).toBe(false);
    expect(inboxQuerySchema.safeParse({ app: 'SWIPE', unread: 'true' }).success).toBe(true);
    expect(inboxQuerySchema.safeParse({ cursor: 'garbage' }).success).toBe(false);
  });
});
