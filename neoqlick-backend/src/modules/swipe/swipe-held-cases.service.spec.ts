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
