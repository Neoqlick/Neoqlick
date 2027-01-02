/**
 * The media server's room as the page's tests see it: `joinCall` and `joinGroup` replaced by rooms
 * that record what they were given and that a test drives (the other person comes, goes, the room
 * is lost). Used through `vi.mock` in the component tests; never by the page.
 */
import { vi } from 'vitest';
import type { CallMediaEvents } from '@/lib/call-media';
import type { GroupMediaEvents, GroupView } from '@/lib/videochat-media';
import type { LiveMediaAccess, LiveSource, LiveView } from '@/lib/live-media';

export const MEDIA: LiveMediaAccess = { url: 'wss://rtc.test', token: 'token-1' };

export type FakeCall = {
  access: LiveMediaAccess;
  view: Pick<LiveView, 'video'>;
  source: LiveSource;
  events: CallMediaEvents;
  closed: boolean;
  sync: ReturnType<typeof vi.fn>;
  unmute: ReturnType<typeof vi.fn>;
  replaceVideo: ReturnType<typeof vi.fn>;
  replaceAudio: ReturnType<typeof vi.fn>;
  applyOff: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

export type FakeGroup = Omit<FakeCall, 'events' | 'view'> & {
  events: GroupMediaEvents;
  view: GroupView;
};

export const calls: FakeCall[] = [];
export const groups: FakeGroup[] = [];

export function resetFakeMedia() {
  calls.length = 0;
  groups.length = 0;
}

export function joinCall(
  access: LiveMediaAccess,
  view: Pick<LiveView, 'video'>,
  source: LiveSource,
  events: CallMediaEvents,
) {
  const room: FakeCall = {
    access,
    view,
    source,
    events,
    closed: false,
    sync: vi.fn(),
    unmute: vi.fn(),
    replaceVideo: vi.fn(async () => undefined),
    replaceAudio: vi.fn(async () => undefined),
    applyOff: vi.fn(async () => undefined),
    close: vi.fn(() => {
      room.closed = true;
    }),
  };
  calls.push(room);
  return room;
}

export function joinGroup(
  access: LiveMediaAccess,
  view: GroupView,
  source: LiveSource,
  events: GroupMediaEvents,
) {
  const room: FakeGroup = {
    access,
    view,
    source,
    events,
    closed: false,
    sync: vi.fn(),
    unmute: vi.fn(),
    replaceVideo: vi.fn(async () => undefined),
    replaceAudio: vi.fn(async () => undefined),
    applyOff: vi.fn(async () => undefined),
    close: vi.fn(() => {
      room.closed = true;
    }),
  };
  groups.push(room);
  return room;
}
