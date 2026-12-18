import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  ARCHIVE_TERMS_FROM,
  ARCHIVE_USAGE_CACHE_MS,
  archiveVerdict,
  type ArchiveVerdict,
} from './swipe-archive.rules.js';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * What the archive and the Destacados of Flashes keep, and whether one more Flash is saved.
 * The capacity is one number for everybody: the sum of the kept Flash files
 * and the covers, read in one statement and remembered for a minute (a capacity limit is a size, so a
 * minute of drift is fine).
 */
@Injectable()
export class SwipeArchiveRepository {
  private cached: { at: number; bytes: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    @Inject(ARCHIVE_TERMS_FROM) private readonly termsFrom: string | null,
  ) {}

  get maxBytes(): number {
    return this.config.swipeArchiveMaxBytes;
  }

  /** Forgets the remembered figure (after a deletion that must show at once, and in tests). */
  forget(): void {
    this.cached = null;
  }

  /**
   * Adds (or, negative, takes away) bytes to the remembered figure once a change has committed, so the
   * capacity stays exact between two readings of the database.
   */
  add(bytes: number): void {
    if (this.cached)
      this.cached = { at: this.cached.at, bytes: Math.max(0, this.cached.bytes + bytes) };
  }

  /** Whether archiving is paused: the capacity is spent. */
  async pause(db: Db = this.prisma): Promise<{ paused: boolean; reason: 'CAP' | null }> {
    const used = await this.usedBytes(db);
    return used >= this.maxBytes
      ? { paused: true, reason: 'CAP' }
      : { paused: false, reason: null };
  }

  /** The bytes kept now: Flash files that are archived or in a Destacado, and the covers' own files. */
  async usedBytes(db: Db = this.prisma, now = Date.now()): Promise<number> {
    if (this.cached && now - this.cached.at < ARCHIVE_USAGE_CACHE_MS && now >= this.cached.at) {
      return this.cached.bytes;
    }
    const rows = await db.$queryRaw<{ bytes: bigint | null }[]>`
      SELECT
        COALESCE((
          SELECT SUM(f.file_bytes) FROM swipe_flashes f
          WHERE f.storage_key IS NOT NULL
            AND (f.archived_at IS NOT NULL
                 OR EXISTS (SELECT 1 FROM swipe_highlight_items i WHERE i.flash_id = f.id))
        ), 0)
        + COALESCE((SELECT SUM(h.cover_bytes) FROM swipe_highlights h WHERE h.cover_key IS NOT NULL), 0)
        AS bytes`;
    const bytes = Number(rows[0]?.bytes ?? 0);
    this.cached = { at: now, bytes };
    return bytes;
  }

  /** Whether the capacity is spent for a file of `bytes` (a Destacado's add answers 507 then). */
  async fits(bytes: number, db: Db = this.prisma): Promise<boolean> {
    return (await this.usedBytes(db)) + bytes <= this.maxBytes;
  }

  /**
   * Whether the Flash that has just ended by time is saved, read inside the lock of its transaction:
   * the author's switch and the terms they accepted are read from their (locked) profile now.
   */
  async verdict(
    db: Db,
    flash: { ownerId: string; fileBytes: number | null; viewMode?: string },
  ): Promise<ArchiveVerdict> {
    const profile = await db.swipeProfile.findUnique({
      where: { userId: flash.ownerId },
      select: { keepArchive: true, termsVersion: true },
    });
    if (!profile) return 'NO_TERMS';
    return archiveVerdict({
      viewMode: flash.viewMode,
      keepArchive: profile.keepArchive,
      termsVersion: profile.termsVersion,
      from: this.termsFrom,
      // The capacity is only read when the first two answers are yes: it is the one query that is
      // not about this person.
      usedBytes: this.termsFrom && profile.keepArchive ? await this.usedBytes(db) : 0,
      fileBytes: flash.fileBytes,
      maxBytes: this.maxBytes,
    });
  }

  /** Whether the author's terms and switch let a Flash be put in a Destacado at all. */
  async mayKeep(db: Db, userId: string): Promise<boolean> {
    const profile = await db.swipeProfile.findUnique({
      where: { userId },
      select: { termsVersion: true },
    });
    return (
      archiveVerdict({
        keepArchive: true,
        termsVersion: profile?.termsVersion ?? null,
        from: this.termsFrom,
        usedBytes: 0,
        fileBytes: 0,
        maxBytes: 1,
      }) === 'ARCHIVE'
    );
  }
}
