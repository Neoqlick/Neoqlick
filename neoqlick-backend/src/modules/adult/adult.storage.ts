import { Injectable } from '@nestjs/common';
import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { PrivateFileStorage } from '../../common/storage/private-storage.js';
import { AppConfigService } from '../../config/app-config.service.js';

/**
 * The verification photos of the 18+ apps, in `verification/` of the safety volume (its own
 * volume, outside the backups, mode 0600): nothing serves the volume by name, and the orphan
 * sweep only lists this folder, never `hold/` or `quarantine/`.
 */
@Injectable()
export class AdultVerificationStorage extends PrivateFileStorage {
  constructor(protected readonly config: AppConfigService) {
    super();
  }

  protected dir(): string {
    return join(this.config.safetyUploadsDir, 'verification');
  }
}

/** Where a file that was set apart goes: the same volume, so moving it is one rename. */
@Injectable()
export abstract class AdultSetApartStorage extends PrivateFileStorage {
  constructor(protected readonly config: AppConfigService) {
    super();
  }

  /**
   * Moves the file `key` of `source` here under the same key. `gone` when it is not there any
   * more (already moved, or deleted); `here` when it is already in this folder.
   */
  async take(source: PrivateFileStorage, key: string): Promise<'moved' | 'gone' | 'here'> {
    if ((await this.size(key)) !== undefined) return 'here';
    await mkdir(this.dir(), { recursive: true, mode: 0o700 });
    try {
      await rename(source.path(key), this.path(key));
      return 'moved';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'gone';
      throw error;
    }
  }
}

/** Files of a possible minor: never served, kept 90 days for the authorities. */
@Injectable()
export class AdultQuarantineStorage extends AdultSetApartStorage {
  protected dir(): string {
    return join(this.config.safetyUploadsDir, 'quarantine');
  }
}

/** Files withdrawn or left by a deleted account after the team opened them: 24 hours. */
@Injectable()
export class AdultHoldStorage extends AdultSetApartStorage {
  protected dir(): string {
    return join(this.config.safetyUploadsDir, 'hold');
  }
}
