import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { ActivityRepository } from './activity.repository.js';
import { ActivityService } from './activity.service.js';

const actor: AuthUser = {
  id: 'a1',
  email: 'ada@neoqlick.com',
  name: 'Ada',
  role: 'ADMIN',
};

describe('ActivityService', () => {
  it('stores the actor name, the target type and the label at the time', async () => {
    const create = vi.fn().mockResolvedValue(undefined);
    const service = new ActivityService({ create } as unknown as ActivityRepository);

    await service.record(actor, {
      action: 'cruising.spot_approved',
      targetId: 'p1',
      targetLabel: 'Hello',
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'a1',
        actorName: 'Ada',
        action: 'cruising.spot_approved',
        targetType: 'cruising',
        targetId: 'p1',
        targetLabel: 'Hello',
      }),
    );
  });

  it('falls back to the email when the actor has no name', async () => {
    const create = vi.fn().mockResolvedValue(undefined);
    const service = new ActivityService({ create } as unknown as ActivityRepository);

    await service.record({ ...actor, name: '' }, { action: 'user.created' });

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ actorName: 'ada@neoqlick.com' }));
  });

  it('never fails the change it records', async () => {
    const create = vi.fn().mockRejectedValue(new Error('database down'));
    const service = new ActivityService({ create } as unknown as ActivityRepository);

    await expect(service.record(actor, { action: 'user.deleted' })).resolves.toBeUndefined();
  });
});
