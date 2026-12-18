import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { NotificationCentreService } from '../notifications/notification-centre.service.js';
import type { NotificationPreferencesRepository } from '../notifications/notification-preferences.repository.js';
import type { NotificationPushService } from '../notifications/notification-push.service.js';
import type { MatchPrefs } from './matchmaker.js';
import {
  CONTACT_CALL_COOLDOWN_MS,
  madridHour,
  peakHours,
  pickRecipients,
  PUSH_ROUND_MS,
  VideochatPushService,
} from './videochat-push.service.js';
import type { VideochatRepository } from './videochat.repository.js';
import { VIDEOCHAT_TERMS_VERSION } from './videochat.schemas.js';
import type { VideochatStatsRepository } from './videochat-stats.repository.js';

function prefs(overrides: Partial<MatchPrefs>): MatchPrefs {
  return {
    gender: null,
    seeking: [],
    country: null,
    language: null,
    sameCountryOnly: false,
    sameLanguageOnly: false,
    ...overrides,
  };
}

const row = (userId: string) => ({ userId, user: { videochatProfile: prefs({}) } });

describe('pickRecipients', () => {
  it('skips blocks, the waiter and filters that do not match both ways', () => {
    const waiter = {
      userId: 'w',
      blocked: new Set(['blocked']),
      prefs: prefs({ gender: 'WOMAN', seeking: ['MAN'] }),
    };
    const picked = pickRecipients(
      waiter,
      [
        { userId: 'w' },
        { userId: 'blocked', prefs: prefs({ gender: 'MAN' }) },
        { userId: 'woman', prefs: prefs({ gender: 'WOMAN' }) },
        { userId: 'man-seeking-men', prefs: prefs({ gender: 'MAN', seeking: ['MAN'] }) },
        { userId: 'man', prefs: prefs({ gender: 'MAN' }) },
        { userId: 'man', prefs: prefs({ gender: 'MAN' }) },
      ],
      10,
    );
    expect(picked).toEqual(['man']);
  });

  it('stops at the maximum', () => {
    const candidates = Array.from({ length: 30 }, (_, i) => ({ userId: `u${i}` }));
    expect(pickRecipients({ userId: 'w', blocked: new Set() }, candidates, 5)).toHaveLength(5);
  });
});

describe('VideochatPushService', () => {
  const vapid = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:hello@neoqlick.com' };
  let repository: {
    pushCandidates: ReturnType<typeof vi.fn>;
    markPushNotified: ReturnType<typeof vi.fn>;
    peakCandidates: ReturnType<typeof vi.fn>;
    markPeakNotified: ReturnType<typeof vi.fn>;
    findProfile: ReturnType<typeof vi.fn>;
  };
  let push: { notify: ReturnType<typeof vi.fn> };
  let centre: { subscribe: ReturnType<typeof vi.fn>; unsubscribe: ReturnType<typeof vi.fn> };
  let preferences: { setPeakAlerts: ReturnType<typeof vi.fn> };
  let service: VideochatPushService;
  let stats: { callsByHour: ReturnType<typeof vi.fn> };

  const build = (config: unknown) =>
    new VideochatPushService(
      repository as unknown as VideochatRepository,
      stats as unknown as VideochatStatsRepository,
      config as AppConfigService,
      push as unknown as NotificationPushService,
      centre as unknown as NotificationCentreService,
      preferences as unknown as NotificationPreferencesRepository,
    );

  beforeEach(() => {
    repository = {
      pushCandidates: vi.fn(),
      markPushNotified: vi.fn(),
      peakCandidates: vi.fn(),
      markPeakNotified: vi.fn(),
      findProfile: vi.fn().mockResolvedValue({ termsVersion: VIDEOCHAT_TERMS_VERSION }),
    };
    push = { notify: vi.fn().mockResolvedValue({ outcome: 'created', id: 'n' }) };
    centre = { subscribe: vi.fn(), unsubscribe: vi.fn() };
    preferences = { setPeakAlerts: vi.fn() };
    stats = { callsByHour: vi.fn() };
    service = build({ vapid });
  });

  it('tells matching people once per round, one entry per account, and no more than a minute apart', async () => {
    repository.pushCandidates.mockResolvedValue([row('a'), row('a'), row('b')]);
    const now = new Date('2026-11-07T20:00:00Z');

    const sent = await service.someoneWaiting({ userId: 'w', blocked: new Set() }, ['online'], now);

    expect(sent).toBe(2);
    expect(repository.pushCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ excludeUserIds: ['w', 'online'] }),
    );
    expect(repository.markPushNotified).toHaveBeenCalledWith(['a', 'b'], now);
    // One entry per account (the push service decides who has a device and what is held back),
    // with no actor: nobody is named.
    expect(push.notify).toHaveBeenCalledTimes(2);
    expect(push.notify).toHaveBeenCalledWith({
      userId: 'a',
      app: 'VIDEOCHAT',
      kind: 'WAITING',
      data: {},
      now,
    });

    // A second round within the minute does nothing.
    const again = await service.someoneWaiting(
      { userId: 'w', blocked: new Set() },
      [],
      new Date(now.getTime() + PUSH_ROUND_MS - 1),
    );
    expect(again).toBe(0);
    expect(repository.pushCandidates).toHaveBeenCalledTimes(1);
  });

  it('is off without VAPID keys', async () => {
    const off = build({});
    expect(off.publicKey).toBeNull();
    expect(await off.someoneWaiting({ userId: 'w', blocked: new Set() }, [])).toBe(0);
    expect(repository.pushCandidates).not.toHaveBeenCalled();
    expect(await off.incomingCall('callee-1', 'caller', 'call')).toBe(false);
    expect(push.notify).not.toHaveBeenCalled();
  });

  it('alerts at peak time: a busy hour and enough people online, once per account', async () => {
    // 20:00 UTC on 7 November is 21:00 in Madrid.
    const now = new Date('2026-11-07T20:00:00Z');
    stats.callsByHour.mockResolvedValue([
      { hour: 21, total: 40 },
      { hour: 22, total: 30 },
      { hour: 23, total: 10 },
      { hour: 10, total: 2 },
    ]);
    repository.peakCandidates.mockResolvedValue([row('a'), row('a')]);

    expect(await service.peakTime(4, [], now)).toBe(0);
    expect(await service.peakTime(12, ['online'], now)).toBe(1);
    expect(repository.peakCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ excludeUserIds: ['online'] }),
    );
    expect(repository.markPeakNotified).toHaveBeenCalledWith(['a'], now);
    // The entry says no count: the text is the same discreet one for every kind.
    expect(push.notify).toHaveBeenCalledTimes(1);
    expect(push.notify).toHaveBeenCalledWith({
      userId: 'a',
      app: 'VIDEOCHAT',
      kind: 'PEAK_TIME',
      data: {},
      now,
    });

    // 10:00 in Madrid is not a busy hour (and the ranking is cached).
    expect(await service.peakTime(12, [], new Date('2026-11-07T09:00:00Z'))).toBe(0);
    expect(stats.callsByHour).toHaveBeenCalledTimes(1);
  });

  it('writes an urgent entry naming the caller for a contact call or invitation, with a per-callee cooldown', async () => {
    const now = new Date('2026-11-07T20:00:00Z');

    expect(await service.incomingCall('callee-1', 'caller-1', 'call', now)).toBe(true);
    expect(push.notify).toHaveBeenLastCalledWith({
      userId: 'callee-1',
      app: 'VIDEOCHAT',
      kind: 'INCOMING_CALL',
      actorId: 'caller-1',
      data: {},
      now,
    });

    // A second call within the cooldown is suppressed.
    expect(
      await service.incomingCall(
        'callee-1',
        'caller-2',
        'group',
        new Date(now.getTime() + CONTACT_CALL_COOLDOWN_MS - 1),
      ),
    ).toBe(false);
    expect(push.notify).toHaveBeenCalledTimes(1);

    // After the cooldown a group invitation goes.
    expect(
      await service.incomingCall(
        'callee-1',
        'caller-2',
        'group',
        new Date(now.getTime() + CONTACT_CALL_COOLDOWN_MS + 1),
      ),
    ).toBe(true);
    expect(push.notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'GROUP_INVITE', actorId: 'caller-2' }),
    );
  });

  it('does not spend the cooldown when nothing was written (a block, say)', async () => {
    push.notify.mockResolvedValueOnce({ outcome: 'skipped', reason: 'blocked' });
    expect(await service.incomingCall('callee-1', 'caller-1', 'call')).toBe(false);
    expect(await service.incomingCall('callee-1', 'caller-1', 'call')).toBe(true);
  });

  it('subscribes a Videochat device with the waiting choice (the old route), and peak alerts by choice', async () => {
    const input = {
      endpoint: 'https://push.example/x',
      keys: { p256dh: 'p', auth: 'a' },
      locale: 'es' as const,
    };
    await service.subscribe('u', input);
    expect(centre.subscribe).toHaveBeenCalledWith('u', 'VIDEOCHAT', {
      ...input,
      enableKinds: ['WAITING'],
    });
    await service.unsubscribe('u', input.endpoint);
    expect(centre.unsubscribe).toHaveBeenCalledWith('u', input.endpoint);
    expect(await service.setPeakAlerts('u', true)).toEqual({ on: true });
    expect(preferences.setPeakAlerts).toHaveBeenCalledWith('u', true);
    repository.findProfile.mockResolvedValue(null);
    await expect(service.setPeakAlerts('u', true)).rejects.toMatchObject({ status: 409 });
  });
});

describe('peakHours', () => {
  it('keeps the three busiest hours with at least three calls', () => {
    expect([
      ...peakHours([
        { hour: 1, total: 2 },
        { hour: 20, total: 9 },
        { hour: 21, total: 9 },
        { hour: 22, total: 5 },
        { hour: 23, total: 4 },
      ]),
    ]).toEqual([20, 21, 22]);
    expect(peakHours([{ hour: 3, total: 2 }]).size).toBe(0);
  });

  it('reads the hour in Madrid', () => {
    expect(madridHour(new Date('2026-07-01T22:30:00Z'))).toBe(0);
    expect(madridHour(new Date('2026-11-07T20:00:00Z'))).toBe(21);
  });
});
