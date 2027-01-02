// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  callErrorOf,
  callEventsEndpoint,
  callPageHref,
  chatHref,
  isCallPath,
  isMarked,
  markCall,
  parseCallEvent,
  readFrames,
  ringMsLeft,
  secondsLeft,
} from './calls';

const ID = '7b2f6f39-7a43-4f0d-9e2c-5d3b1a9c1e11';
const OTHER = '0f8f2d7a-3a0e-4d6b-8d0a-2c4f5a6b7c8d';

describe('the events of the stream', () => {
  it('reads each kind the API sends', () => {
    expect(
      parseCallEvent(
        'call.ringing',
        JSON.stringify({
          id: ID,
          tieId: OTHER,
          name: 'Ana',
          ringExpiresAt: '2027-01-02T10:00:30Z',
        }),
      ),
    ).toEqual({
      type: 'ringing',
      id: ID,
      tieId: OTHER,
      name: 'Ana',
      ringExpiresAt: '2027-01-02T10:00:30Z',
    });
    expect(parseCallEvent('call.ended', JSON.stringify({ id: ID, reason: 'missed' }))).toEqual({
      type: 'ended',
      id: ID,
      reason: 'missed',
    });
    expect(parseCallEvent('call.accepted', JSON.stringify({ id: ID }))).toEqual({
      type: 'accepted',
      id: ID,
    });
    expect(parseCallEvent('call.snapshot', JSON.stringify({ call: null }))).toEqual({
      type: 'snapshot',
      call: null,
    });
  });

  it('drops what is not the contract: a name we do not know, a bad id, a reason that says more', () => {
    expect(parseCallEvent('call.other', '{}')).toBeNull();
    expect(parseCallEvent('call.accepted', JSON.stringify({ id: 'x' }))).toBeNull();
    expect(parseCallEvent('call.ended', JSON.stringify({ id: ID, reason: 'declined' }))).toBeNull();
    expect(parseCallEvent('call.ended', 'not json')).toBeNull();
  });
});

describe('the frames of a stream', () => {
  it('reads whole frames, skips the keep-alive comments and keeps a half frame for later', () => {
    const seen: Array<[string, string]> = [];
    const rest = readFrames(
      ': ping\n\nevent: call.accepted\ndata: {"id":"a"}\n\nevent: call.ended\ndata: {"id',
      (name, data) => seen.push([name, data]),
    );
    expect(seen).toEqual([['call.accepted', '{"id":"a"}']]);
    expect(rest).toBe('event: call.ended\ndata: {"id');
    readFrames(`${rest}":"a"}\n\n`, (name, data) => seen.push([name, data]));
    expect(seen[1]).toEqual(['call.ended', '{"id":"a"}']);
  });

  it('reads CRLF frames', () => {
    const seen: string[] = [];
    readFrames('event: call.state\r\ndata: {}\r\n\r\n', (name) => seen.push(name));
    expect(seen).toEqual(['call.state']);
  });
});

describe('the ring clock', () => {
  it('counts whole seconds up and never below zero', () => {
    const end = '2027-01-02T10:00:30.000Z';
    expect(secondsLeft(end, Date.parse('2027-01-02T10:00:00.400Z'))).toBe(30);
    expect(secondsLeft(end, Date.parse('2027-01-02T10:00:29.999Z'))).toBe(1);
    expect(secondsLeft(end, Date.parse('2027-01-02T10:00:31Z'))).toBe(0);
    expect(secondsLeft('never', 0)).toBe(0);
  });
});

describe('the addresses', () => {
  it('puts the call page where each host keeps its pages', () => {
    expect(callPageHref('swipe', 'es', ID, true)).toBe(`/es/matches/${ID}/call`);
    expect(callPageHref('swipe', 'es', ID, false)).toBe(`/es/swipe/matches/${ID}/call`);
    expect(callPageHref('cruising', 'pt-br', ID, true)).toBe(`/pt-br/messages/${ID}/call`);
    expect(callPageHref('cruising', 'en', ID, false)).toBe(`/en/cruising/messages/${ID}/call`);
    expect(callPageHref('cruising', 'en', ID, true, { start: true })).toBe(
      `/en/messages/${ID}/call?new=1`,
    );
    expect(chatHref('swipe', 'en', ID, true)).toBe(`/en/matches/${ID}`);
  });

  it('asks the route of the app, on its own host or in its folder', () => {
    expect(callEventsEndpoint('swipe', 'fr', true)).toBe('/fr/api/calls/events');
    expect(callEventsEndpoint('cruising', 'fr', false)).toBe('/fr/cruising/api/calls/events');
  });

  it('knows a call page from the chat and the list', () => {
    expect(isCallPath(`/en/matches/${ID}/call`)).toBe(true);
    expect(isCallPath(`/en/cruising/messages/${ID}/call/`)).toBe(true);
    expect(isCallPath(`/en/matches/${ID}`)).toBe(false);
    expect(isCallPath('/en/matches')).toBe(false);
  });
});

describe('what a refusal means', () => {
  it.each([
    [429, undefined, 'later'],
    [503, 'CALL_CAPACITY', 'unavailable'],
    [503, 'CALL_UNAVAILABLE', 'unavailable'],
    [409, 'CALL_IN_PROGRESS', 'busy'],
    [409, 'CALL_ENDED', 'ended'],
    [409, 'CALL_NOT_AVAILABLE', 'notAllowed'],
    [404, undefined, 'ended'],
    [403, undefined, 'notAllowed'],
    [500, undefined, 'failed'],
  ] as const)('%s %s is %s', (status, code, expected) => {
    expect(callErrorOf(status, code)).toBe(expected);
  });

  it('says a missing conversation when starting, a missing call otherwise', () => {
    expect(callErrorOf(404, undefined, 'notAllowed')).toBe('notAllowed');
    expect(callErrorOf(404, undefined)).toBe('ended');
  });
});

describe('how long a ring has left when it arrives', () => {
  const end = '2027-01-02T10:00:30Z';
  const at = (time: string) => Date.parse(time);

  it('counts a ring that was just made whole, whatever the clock says', () => {
    expect(ringMsLeft(end, at('2027-01-02T10:00:00Z'), true)).toBe(30_000);
    expect(ringMsLeft(end, at('2027-01-02T12:00:00Z'), true)).toBe(30_000);
  });

  it('reads the time left of an older one when the clock agrees with it', () => {
    expect(ringMsLeft(end, at('2027-01-02T10:00:12Z'), false)).toBe(18_000);
  });

  it('counts from the arrival when the device clock cannot be right (ahead or far behind)', () => {
    // An hour ahead: the end already passed; an hour behind: the end is an hour away.
    expect(ringMsLeft(end, at('2027-01-02T11:00:00Z'), false)).toBe(30_000);
    expect(ringMsLeft(end, at('2027-01-02T09:00:00Z'), false)).toBe(30_000);
    expect(ringMsLeft('never', 0, false)).toBe(30_000);
  });
});

describe('the mark of a call in this tab', () => {
  it('remembers the call this tab answered or started, and no other', () => {
    expect(isMarked(ID)).toBe(false);
    markCall(ID);
    expect(isMarked(ID)).toBe(true);
    expect(isMarked(OTHER)).toBe(false);
  });
});

describe('what the browser gets of the calls', () => {
  it('imports no schema library: zod probes for eval, which the pages of the apps forbid', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(import.meta.dirname, '..', 'components', 'calls');
    const files = [
      ...readdirSync(dir)
        .filter((name) => /\.(ts|tsx)$/.test(name) && !name.includes('.test.'))
        .map((name) => join(dir, name)),
      ...['calls.ts', 'call-machine.ts', 'call-media.ts'].map((name) =>
        join(import.meta.dirname, name),
      ),
    ];
    expect(files.length).toBeGreaterThan(8);
    for (const file of files) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/from ['"]zod/);
    }
  });

  it('does not read an event that is not what it says', () => {
    expect(parseCallEvent('call.ended', JSON.stringify({ id: ID, reason: 'exploded' }))).toBeNull();
    expect(parseCallEvent('call.snapshot', JSON.stringify({ call: { id: ID } }))).toBeNull();
    expect(parseCallEvent('call.state', '[]')).toBeNull();
  });
});
