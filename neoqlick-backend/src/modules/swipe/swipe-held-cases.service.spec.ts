import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { SwipeHeldCasesRepository } from './swipe-held-cases.repository.js';
import { SwipeHeldCasesService } from './swipe-held-cases.service.js';
import type { FlashStorage } from './swipe.storage.js';

const ADMIN: AuthUser = { id: 'a1', email: 'admin@neoqlick.test', name: 'Admin', role: 'ADMIN' };

function setup() {
  const repository = {
    findById: vi.fn(),
    list: vi.fn(),
  } as unknown as SwipeHeldCasesRepository;
  const storage = {
    readAll: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
  } as unknown as FlashStorage;
  const activity = {
    record: vi.fn().mockResolvedValue(undefined),
    recordRequired: vi.fn().mockResolvedValue(undefined),
  } as unknown as ActivityService;
  return {
    service: new SwipeHeldCasesService(repository, storage, activity),
    repository,
    storage,
    activity,
  };
}

describe('SwipeHeldCasesService (fail-closed file opening)', () => {
  it('writes swipe.held_case_opened via recordRequired BEFORE reading file', async () => {
    const { service, repository, storage, activity } = setup();
    const order: string[] = [];
    vi.mocked(repository.findById).mockResolvedValue({
      id: 'hc1',
      kind: 'FLASH',
      flashRef: 'F123456789',
      storageKey: 'abc.webp',
      category: 'MINOR',
    } as never);
    vi.mocked(activity.recordRequired).mockImplementation(async () => {
      order.push('log');
    });
    vi.mocked(storage.readAll).mockImplementation(async () => {
      order.push('read');
      return Buffer.from('webp');
    });

    const bytes = await service.openFile(ADMIN, 'hc1');
    expect(bytes.toString()).toBe('webp');
    expect(order).toEqual(['log', 'read']);
  });

  it('fails closed (HTTP 503) and never reads file if recordRequired throws', async () => {
    const { service, repository, storage, activity } = setup();
    vi.mocked(repository.findById).mockResolvedValue({
      id: 'hc1',
      kind: 'FLASH',
      flashRef: 'F123456789',
      storageKey: 'abc.webp',
      category: 'MINOR',
    } as never);
    vi.mocked(activity.recordRequired).mockRejectedValue(
      new ServiceUnavailableException('Audit log unavailable'),
    );

    await expect(service.openFile(ADMIN, 'hc1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(storage.readAll).not.toHaveBeenCalled();
  });

  it('returns 404 when held case has no file', async () => {
    const { service, repository, activity } = setup();
    vi.mocked(repository.findById).mockResolvedValue({
      id: 'hc1',
      kind: 'NOW',
      flashRef: null,
      storageKey: null,
      category: 'MINOR',
    } as never);

    await expect(service.openFile(ADMIN, 'hc1')).rejects.toBeInstanceOf(NotFoundException);
    expect(activity.recordRequired).not.toHaveBeenCalled();
  });
});

/** A held case as the repository reads it, with the stickers it kept. */
const row = (stickers: unknown) => ({
  id: 'hc1',
  kind: 'FLASH',
  flashRef: 'F123456789',
  storageKey: null,
  category: 'MINOR',
  reports: [],
  authorNickname: 'ana',
  stickers,
  openedAt: new Date('2026-12-01T10:00:00Z'),
  decidedAt: null,
  decision: null,
  fileKeepUntil: null,
  preserve: false,
  preserveNote: null,
});

describe('SwipeHeldCasesService.list (the stickers the team reads)', () => {
  const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };

  it('shows the prompts, options and emoji, and never a mention', async () => {
    const { service, repository } = setup();
    vi.mocked(repository.list).mockResolvedValue([
      row([
        {
          id: '11111111-1111-4111-8111-111111111111',
          type: 'POLL',
          prompt: 'Tea or coffee?',
          options: ['Tea', 'Coffee'],
          ...at,
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          type: 'SLIDER',
          prompt: 'How much',
          emoji: '😍',
          ...at,
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          type: 'MENTION',
          userId: '55555555-5555-4555-8555-555555555555',
          ...at,
        },
      ]),
    ] as never);
    const { items } = await service.list();
    expect(items[0]?.stickers.map((s) => s.type)).toEqual(['POLL', 'SLIDER']);
    expect(JSON.stringify(items)).not.toContain('55555555');
    // Texts only: nothing says where a sticker sits or how big it is.
    for (const sticker of items[0]?.stickers ?? []) {
      for (const key of ['x', 'y', 'scale', 'rotation']) expect(sticker).not.toHaveProperty(key);
    }
    expect(items[0]?.stickers[0]).toEqual({
      id: '11111111-1111-4111-8111-111111111111',
      type: 'POLL',
      prompt: 'Tea or coffee?',
      options: ['Tea', 'Coffee'],
    });
  });

  it('is an empty list when the held case kept no stickers or a value it cannot read', async () => {
    const { service, repository } = setup();
    vi.mocked(repository.list).mockResolvedValue([row(null), row({ not: 'a list' })] as never);
    const { items } = await service.list();
    expect(items.map((item) => item.stickers)).toEqual([[], []]);
  });
});
