import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../../common/unique-violation.js';
import type {
  AdultApp,
  AdultQuarantine,
  AdultQuarantineState,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface NewQuarantine {
  state: AdultQuarantineState;
  fileKey: string;
  photoHash: string | null;
  userId: string;
  emailHash?: string | null;
  sourceApp: AdultApp | null;
  decidedById?: string | null;
  createdAt: Date;
  deleteAfter: Date;
}

/**
 * The files nobody can open any more: a possible minor's (kept 90 days for the authorities) and a
 * withdrawn or deleted account's photo that the team had already opened (24 hours). The rows hold
 * no foreign key, so an account's deletion never reaches them.
 */
@Injectable()
export class AdultQuarantineRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates the row; null when one exists for the key (already held, moving or quarantined). */
  async create(data: NewQuarantine): Promise<AdultQuarantine | null> {
    try {
      return await this.prisma.adultQuarantine.create({ data });
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  findByKey(fileKey: string): Promise<AdultQuarantine | null> {
    return this.prisma.adultQuarantine.findUnique({ where: { fileKey } });
  }

  findById(id: string): Promise<AdultQuarantine | null> {
    return this.prisma.adultQuarantine.findUnique({ where: { id } });
  }

  forUser(userId: string): Promise<AdultQuarantine[]> {
    return this.prisma.adultQuarantine.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Everything the panel lists, newest first: metadata only. */
  list(): Promise<AdultQuarantine[]> {
    return this.prisma.adultQuarantine.findMany({ orderBy: { createdAt: 'desc' }, take: 500 });
  }

  /** A held photo becomes a possible minor: only while it is still held (the first writer wins). */
  async convertHold(id: string, now: Date, deleteAfter: Date, decidedById: string | null) {
    const { count } = await this.prisma.adultQuarantine.updateMany({
      where: { id, state: 'DECISION_HOLD' },
      data: { state: 'MOVING', deleteAfter, createdAt: now, decidedById },
    });
    return count > 0;
  }

  async markQuarantined(id: string): Promise<boolean> {
    const { count } = await this.prisma.adultQuarantine.updateMany({
      where: { id, state: 'MOVING' },
      data: { state: 'QUARANTINED' },
    });
    return count > 0;
  }

  /** Claims the suspension step: true for the one writer that may start it. */
  async claimSuspension(id: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.adultQuarantine.updateMany({
      where: { id, suspendedAt: null },
      data: { suspendedAt: now },
    });
    return count > 0;
  }

  async releaseSuspension(id: string): Promise<void> {
    await this.prisma.adultQuarantine.updateMany({ where: { id }, data: { suspendedAt: null } });
  }

  async setReport(id: string, authorityRef: string, now: Date): Promise<boolean> {
    const { count } = await this.prisma.adultQuarantine.updateMany({
      where: { id, state: 'QUARANTINED' },
      data: { reportedAt: now, authorityRef },
    });
    return count > 0;
  }

  async setHold(id: string, holdUntil: Date): Promise<boolean> {
    const { count } = await this.prisma.adultQuarantine.updateMany({
      where: { id, state: 'QUARANTINED' },
      data: { holdUntil },
    });
    return count > 0;
  }

  /** The rows of `state` whose time is up (a quarantine also waits for `holdUntil`). */
  due(state: AdultQuarantineState, now: Date): Promise<AdultQuarantine[]> {
    return this.prisma.adultQuarantine.findMany({
      where: {
        state,
        deleteAfter: { lte: now },
        OR: [{ holdUntil: null }, { holdUntil: { lte: now } }],
      },
      orderBy: { deleteAfter: 'asc' },
      take: 200,
    });
  }

  /**
   * Claims the row with a conditional delete (`WHERE id AND state`) and runs `removeFile` inside the
   * same transaction: a failed removal rolls the delete back, so the row is tried again later; a
   * conversion or another job that changed the state first makes the claim match nothing.
   */
  claimAndDelete(id: string, state: AdultQuarantineState, removeFile: () => Promise<void>) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adultQuarantine.deleteMany({ where: { id, state } });
      if (count === 0) return false;
      await removeFile();
      return true;
    });
  }

  /**
   * Keys of rows whose file may still be in `verification/` or is held (the orphan sweep keeps
   * them: a held or moving file is never an orphan).
   */
  async keptKeys(): Promise<Set<string>> {
    const rows = await this.prisma.adultQuarantine.findMany({
      where: { state: { in: ['MOVING', 'DECISION_HOLD'] } },
      select: { fileKey: true },
    });
    return new Set(rows.map((row) => row.fileKey));
  }
}
