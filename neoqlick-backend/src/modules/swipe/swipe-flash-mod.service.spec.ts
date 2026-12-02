import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { SwipeFlashModRepository } from './swipe-flash-mod.repository.js';
import { SwipeFlashModService } from './swipe-flash-mod.service.js';
import type { FlashStorage } from './swipe.storage.js';

const ADMIN: AuthUser = { id: 'a1', email: 'admin@neoqlick.test', name: 'Admin', role: 'ADMIN' };

function setup() {
  const repository = {
    findFlashById: vi.fn(),
    confirmMinorReport: vi.fn(),
    deleteBlockedHash: vi.fn(),
    releaseFlash: vi.fn(),
  } as unknown as SwipeFlashModRepository;
  const storage = {
    readAll: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
  } as unknown as FlashStorage;
  const activity = {
    record: vi.fn().mockResolvedValue(undefined),
    recordRequired: vi.fn().mockResolvedValue(undefined),
  } as unknown as ActivityService;
  return {
    service: new SwipeFlashModService(repository, storage, activity),
    repository,
    storage,
    activity,
  };
}

describe('SwipeFlashModService', () => {
  it('logs swipe.flash_opened via recordRequired BEFORE reading the file (fail closed)', async () => {
    const { service, repository, storage, activity } = setup();
    const order: string[] = [];
    vi.mocked(repository.findFlashById).mockResolvedValue({
      id: 'f1',
      ref: 'F123456789',
      status: 'HELD',
      storageKey: 'abc.webp',
    } as never);
    vi.mocked(activity.recordRequired).mockImplementation(async () => {
      order.push('log');
    });
    vi.mocked(storage.readAll).mockImplementation(async () => {
      order.push('read');
      return Buffer.from('webp');
    });

    const bytes = await service.openAdminFile(ADMIN, 'f1');
    expect(bytes.toString()).toBe('webp');
    expect(order).toEqual(['log', 'read']);
    expect(activity.recordRequired).toHaveBeenCalledWith(ADMIN, {
      action: 'swipe.flash_opened',
      targetId: 'f1',
      targetLabel: 'F123456789',
      details: { status: 'HELD' },
    });
  });

  it('refuses to read the file when recordRequired fails (503 fail closed)', async () => {
    const { service, repository, storage, activity } = setup();
    vi.mocked(repository.findFlashById).mockResolvedValue({
      id: 'f1',
      ref: 'F123456789',
      status: 'HIDDEN',
      storageKey: 'abc.webp',
    } as never);
    vi.mocked(activity.recordRequired).mockRejectedValue(
      new ServiceUnavailableException('Audit log unavailable'),
    );

    await expect(service.openAdminFile(ADMIN, 'f1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(storage.readAll).not.toHaveBeenCalled();
  });

  it('returns 404 when Flash has no file on disk or is EXPIRED even with a file key', async () => {
    const { service, repository, activity } = setup();
    vi.mocked(repository.findFlashById).mockResolvedValue({
      id: 'f1',
      ref: 'F123456789',
      status: 'EXPIRED',
      storageKey: 'still-on-disk.webp',
    } as never);

    await expect(service.openAdminFile(ADMIN, 'f1')).rejects.toBeInstanceOf(NotFoundException);
    expect(activity.recordRequired).not.toHaveBeenCalled();
  });

  it('rejects confirming a non-MINOR report with 409', async () => {
    const { service, repository } = setup();
    vi.mocked(repository.confirmMinorReport).mockResolvedValue('not_minor');
    await expect(service.confirmMinorReport(ADMIN, 'r1')).rejects.toBeInstanceOf(ConflictException);
  });
});
