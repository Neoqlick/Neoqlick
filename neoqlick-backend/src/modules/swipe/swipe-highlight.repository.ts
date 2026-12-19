import { Injectable } from '@nestjs/common';
import { PLACE_SELECT, placeView, type PlaceView } from './swipe-places.view.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  ARCHIVE_PAGE_SIZE,
  HIGHLIGHT_DISTINCT_MAX,
  HIGHLIGHT_ITEMS_MAX,
  HIGHLIGHTS_MAX,
  highlightRefusal,
  nextPosition,
  orderIsComplete,
} from './swipe-archive.rules.js';
import { SwipeArchiveRepository } from './swipe-archive.repository.js';
import {
  highlightFlashWhere,
  ownEndedFlashWhere,
  type CircleViewer,
} from './swipe-flash.viewable.js';

type Tx = Prisma.TransactionClient;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a mutation of a Destacado refuses, as the service turns it into a 404, 409 or 507. */
export type HighlightProblem =
  | 'NOT_FOUND'
  | 'TERMS'
  | 'LIMIT'
  | 'ONCE'
  | 'VIDEO'
  | 'NOT_KEPT'
  | 'NOT_OWN'
  | 'COVER'
  | 'ORDER'
  | 'FULL';

export interface ArchiveRow {
  id: string;
  ref: string;
  endedAt: Date;
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
  highlighted: boolean;
  place: PlaceView | null;
  altText: string | null;
}

export interface MineRow {
  id: string;
  title: string;
  count: number;
  coverFlashId: string | null;
  position: number;
}

/** The cover a mutation sets: the Flash, and the file of its crop when it has one. */
export interface CoverChange {
  flashId: string;
  key: string | null;
  bytes: number | null;
}

export interface HighlightEdit {
  title?: string;
  cover?: CoverChange;
  add?: string[];
  remove?: string[];
  order?: string[];
}

export type Mutated =
  | {
      ok: true;
      id: string;
      /** Covers' own files that no row points to now: removed after the commit. */
      staleKeys: string[];
      /** Flashes that lost their last keeper: the service settles their file. */
      unkept: string[];
      /** A change that took the last Flash out: the Destacado went, with its cover. */
      deleted?: boolean;
    }
  | { ok: false; problem: HighlightProblem };

/** The Destacados and the archive of Flashes: every read and write of them. */
@Injectable()
export class SwipeHighlightRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly archive: SwipeArchiveRepository,
  ) {}

  // ---- The author's archive ----------------------------------------------------------------------

  /** The author's ended Flashes with a kept file, newest archived first, a page of 24. */
  async archivePage(
    ownerId: string,
    page: number,
  ): Promise<{ items: ArchiveRow[]; total: number }> {
    const where: Prisma.SwipeFlashWhereInput = {
      ...ownEndedFlashWhere(ownerId),
      archivedAt: { not: null },
    };
    const [total, rows] = await Promise.all([
      this.prisma.swipeFlash.count({ where }),
      this.prisma.swipeFlash.findMany({
        where,
        orderBy: [{ archivedAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * ARCHIVE_PAGE_SIZE,
        take: ARCHIVE_PAGE_SIZE,
        select: {
          id: true,
          ref: true,
          endedAt: true,
          expiresAt: true,
          viewMode: true,
          audience: true,
          altText: true,
          ...PLACE_SELECT,
          _count: { select: { highlightItems: true } },
        },
      }),
    ]);
    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        ref: row.ref,
        endedAt: row.endedAt ?? row.expiresAt,
        viewMode: row.viewMode,
        audience: row.audience,
        highlighted: row._count.highlightItems > 0,
        place: placeView(row),
        altText: row.altText,
      })),
    };
  }

  /** The key of the author's own ended file that they keep (archive or Destacado), else null. */
  async ownKeptKey(ownerId: string, flashId: string): Promise<string | null> {
    const row = await this.prisma.swipeFlash.findFirst({
      where: {
        id: flashId,
        ...ownEndedFlashWhere(ownerId),
        OR: [{ archivedAt: { not: null } }, { highlightItems: { some: {} } }],
      },
      select: { storageKey: true },
    });
    return row?.storageKey ?? null;
  }

  /** The author's own Flash a cover may be cut from: live or ended, with its file. */
  async ownFlashForCover(
    ownerId: string,
    flashId: string,
  ): Promise<{ storageKey: string; ref: string; nickname: string | null } | null> {
    const row = await this.prisma.swipeFlash.findFirst({
      where: {
        id: flashId,
        ownerId,
        storageKey: { not: null },
        status: { in: ['LIVE', 'EXPIRED'] },
      },
      select: { storageKey: true, ref: true, owner: { select: { swipeProfile: true } } },
    });
    if (!row?.storageKey) return null;
    return {
      storageKey: row.storageKey,
      ref: row.ref,
      nickname: row.owner.swipeProfile?.nickname ?? null,
    };
  }

  // ---- Reads of Destacados -----------------------------------------------------------------------

  async ownerOf(highlightId: string): Promise<string | null> {
    const row = await this.prisma.swipeHighlight.findUnique({
      where: { id: highlightId },
      select: { ownerId: true },
    });
    return row?.ownerId ?? null;
  }

  async mine(ownerId: string): Promise<MineRow[]> {
    const rows = await this.prisma.swipeHighlight.findMany({
      where: { ownerId },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        title: true,
        coverFlashId: true,
        position: true,
        _count: { select: { items: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      count: row._count.items,
      coverFlashId: row.coverFlashId,
      position: row.position,
    }));
  }

  /**
   * Which Flashes of a Destacado a viewer may see now: the author's own, or the ones the audience,
   * the blocks, the standing and the viewer's own reports allow. Null: the Destacado does not exist,
   * or the team hid it for everybody but its author.
   */
  async itemWhere(
    viewer: CircleViewer,
    highlightId: string,
    now: Date,
  ): Promise<{
    ownerId: string;
    where: Prisma.SwipeFlashWhereInput;
    title: string;
    own: boolean;
  } | null> {
    const row = await this.prisma.swipeHighlight.findUnique({
      where: { id: highlightId },
      select: { ownerId: true, title: true, hiddenByTeam: true },
    });
    if (!row) return null;
    if (row.ownerId === viewer.id) {
      return {
        ownerId: row.ownerId,
        title: row.title,
        where: ownEndedFlashWhere(viewer.id),
        own: true,
      };
    }
    if (row.hiddenByTeam) return null;
    return {
      ownerId: row.ownerId,
      title: row.title,
      where: highlightFlashWhere(viewer, now),
      own: false,
    };
  }

  /** `GET /swipe/highlights/:id`: the Flashes of it the viewer may see, in the author's order. */
  async view(
    viewer: CircleViewer,
    highlightId: string,
    now: Date,
  ): Promise<{
    id: string;
    title: string;
    nickname: string | null;
    items: {
      id: string;
      ref: string;
      ageDays: number;
      place: PlaceView | null;
      altText: string | null;
    }[];
  } | null> {
    const found = await this.itemWhere(viewer, highlightId, now);
    if (!found) return null;
    const [items, owner] = await Promise.all([
      this.prisma.swipeHighlightItem.findMany({
        where: { highlightId, flash: found.where },
        orderBy: [{ position: 'asc' }, { flashId: 'asc' }],
        select: {
          flash: {
            select: { id: true, ref: true, createdAt: true, altText: true, ...PLACE_SELECT },
          },
        },
      }),
      this.prisma.swipeProfile.findUnique({
        where: { userId: found.ownerId },
        select: { nickname: true },
      }),
    ]);
    if (items.length === 0) return null;
    return {
      id: highlightId,
      title: found.title,
      nickname: owner?.nickname ?? null,
      items: items.map((item) => ({
        id: item.flash.id,
        ref: item.flash.ref,
        ageDays: Math.max(0, Math.floor((now.getTime() - item.flash.createdAt.getTime()) / DAY_MS)),
        place: placeView(item.flash),
        altText: item.flash.altText,
        stickers: [],
      })),
    };
  }

  /**
   * One item of a Destacado that the viewer may see now: its author, its file's key and what a report
   * needs. Read again by the caller after the bytes are read, so an end in between sends nothing.
   */
  async viewableItem(
    viewer: CircleViewer,
    highlightId: string,
    flashId: string,
    now: Date,
  ): Promise<{ ownerId: string; storageKey: string; ref: string; own: boolean } | null> {
    const found = await this.itemWhere(viewer, highlightId, now);
    if (!found) return null;
    const row = await this.prisma.swipeHighlightItem.findFirst({
      where: { highlightId, flashId, flash: found.where },
      select: { flash: { select: { storageKey: true, ref: true } } },
    });
    if (!row?.flash.storageKey) return null;
    return {
      ownerId: found.ownerId,
      storageKey: row.flash.storageKey,
      ref: row.flash.ref,
      own: found.own,
    };
  }

  /** The author of a Destacado the viewer may see now (it has a Flash for them): the block from it. */
  async visibleAuthor(
    viewer: CircleViewer,
    highlightId: string,
    now: Date,
  ): Promise<{ ownerId: string; nickname: string | null } | null> {
    const found = await this.itemWhere(viewer, highlightId, now);
    if (!found || found.own) return null;
    const some = await this.prisma.swipeHighlightItem.count({
      where: { highlightId, flash: found.where },
      take: 1,
    });
    if (some === 0) return null;
    const owner = await this.prisma.swipeProfile.findUnique({
      where: { userId: found.ownerId },
      select: { nickname: true },
    });
    return { ownerId: found.ownerId, nickname: owner?.nickname ?? null };
  }

  /**
   * The key of a Destacado's cover for this viewer: its own crop or its Flash's file, only while the
   * Destacado has something this viewer may see and, when the cover is a Flash, that Flash is one of
   * them (otherwise the cover is hidden and the page draws the initial).
   */
  async coverKey(viewer: CircleViewer, highlightId: string, now: Date): Promise<string | null> {
    const found = await this.itemWhere(viewer, highlightId, now);
    if (!found) return null;
    const row = await this.prisma.swipeHighlight.findUnique({
      where: { id: highlightId },
      select: { coverKey: true, coverFlashId: true, coverFlash: { select: { storageKey: true } } },
    });
    if (!row) return null;
    if (!found.own) {
      const some = await this.prisma.swipeHighlightItem.count({
        where: { highlightId, flash: found.where },
        take: 1,
      });
      if (some === 0) return null;
    }
    if (row.coverFlashId) {
      const visible = await this.prisma.swipeFlash.count({
        where: { id: row.coverFlashId, ...found.where },
        take: 1,
      });
      if (visible === 0) return null;
    }
    return row.coverKey ?? row.coverFlash?.storageKey ?? null;
  }

  /** A person's Destacados as a viewer sees them: only the ones with a Flash they may see. */
  async circlesOf(
    viewer: CircleViewer,
    ownerId: string,
    now: Date,
  ): Promise<{ id: string; title: string; count: number }[]> {
    if (ownerId === viewer.id) {
      return (await this.mine(ownerId)).map(({ id, title, count }) => ({ id, title, count }));
    }
    const where = highlightFlashWhere(viewer, now);
    const rows = await this.prisma.swipeHighlight.findMany({
      where: { ownerId, hiddenByTeam: false, items: { some: { flash: where } } },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        title: true,
        _count: { select: { items: { where: { flash: where } } } },
      },
    });
    return rows.map((row) => ({ id: row.id, title: row.title, count: row._count.items }));
  }

  // ---- Writes ------------------------------------------------------------------------------------

  /** The locks of every change of a person's Destacados, in the order of the whole feature. */
  private async lockOwner(tx: Tx, ownerId: string): Promise<boolean> {
    const account = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM users WHERE id = ${ownerId}::uuid FOR KEY SHARE`;
    if (account.length === 0) return false;
    await tx.$queryRaw`SELECT 1 FROM swipe_profiles WHERE user_id = ${ownerId}::uuid FOR UPDATE`;
    return true;
  }

  /**
   * Adds Flashes to a Destacado inside a locked transaction: each is the author's own, not `ONCE`,
   * live or ended with its file kept, within the limits and the capacity. Flashes already in it stay.
   */
  private async addItems(
    tx: Tx,
    ownerId: string,
    highlightId: string,
    flashIds: string[],
    now: Date,
    coverBytes: number,
    added: { bytes: number },
  ): Promise<HighlightProblem | null> {
    const have = await tx.swipeHighlightItem.findMany({
      where: { highlightId },
      select: { flashId: true, position: true },
    });
    const haveIds = new Set(have.map((row) => row.flashId));
    const fresh = [...new Set(flashIds)].filter((id) => !haveIds.has(id));
    if (fresh.length === 0) return null;
    if (haveIds.size + fresh.length > HIGHLIGHT_ITEMS_MAX) return 'LIMIT';
    const all = [...new Set([...haveIds, ...fresh])].toSorted();
    await tx.$queryRaw`SELECT id FROM swipe_flashes WHERE id = ANY(${all}::uuid[]) ORDER BY id FOR UPDATE`;
    const rows = await tx.swipeFlash.findMany({
      where: { id: { in: fresh } },
      select: {
        id: true,
        ownerId: true,
        viewMode: true,
        status: true,
        expiresAt: true,
        storageKey: true,
        archivedAt: true,
        fileBytes: true,
      },
    });
    if (rows.length !== fresh.length || rows.some((row) => row.ownerId !== ownerId)) {
      return 'NOT_OWN';
    }
    const itemOf = new Set(
      (
        await tx.swipeHighlightItem.findMany({
          where: { flashId: { in: fresh } },
          select: { flashId: true },
        })
      ).map((row) => row.flashId),
    );
    let newBytes = coverBytes;
    for (const row of rows) {
      const kept = row.archivedAt !== null || itemOf.has(row.id);
      const refusal = highlightRefusal({ ...row, kept }, now);
      if (refusal) return refusal;
      if (!kept) newBytes += row.fileBytes ?? 0;
    }
    // At most 60 distinct Flashes across all of a person's Destacados.
    const distinct = new Set(
      (
        await tx.swipeHighlightItem.findMany({
          where: { highlight: { ownerId } },
          select: { flashId: true },
        })
      ).map((row) => row.flashId),
    );
    for (const id of fresh) distinct.add(id);
    if (distinct.size > HIGHLIGHT_DISTINCT_MAX) return 'LIMIT';
    if (!(await this.archive.fits(newBytes, tx))) return 'FULL';
    added.bytes += newBytes;
    let position = nextPosition(have.map((row) => row.position));
    for (const id of fresh) {
      await tx.swipeHighlightItem.create({ data: { highlightId, flashId: id, position } });
      position += 1;
    }
    return null;
  }

  /** `POST /swipe/highlights`: a Destacado with its first Flashes and its cover. */
  async create(
    ownerId: string,
    input: { title: string; flashIds: string[]; cover: CoverChange | null },
    now: Date,
  ): Promise<Mutated> {
    const added = { bytes: 0 };
    const result = await this.prisma
      .$transaction(
        async (tx): Promise<Mutated> => {
          if (!(await this.lockOwner(tx, ownerId))) return { ok: false, problem: 'NOT_FOUND' };
          if (!(await this.archive.mayKeep(tx, ownerId))) return { ok: false, problem: 'TERMS' };
          const existing = await tx.swipeHighlight.findMany({
            where: { ownerId },
            select: { position: true },
          });
          if (existing.length >= HIGHLIGHTS_MAX) return { ok: false, problem: 'LIMIT' };
          const flashIds = [...new Set(input.flashIds)];
          const coverFlashId = input.cover?.flashId ?? flashIds[0]!;
          if (!flashIds.includes(coverFlashId)) return { ok: false, problem: 'COVER' };
          const created = await tx.swipeHighlight.create({
            data: {
              ownerId,
              title: input.title,
              position: nextPosition(existing.map((row) => row.position)),
              coverFlashId,
              coverKey: input.cover?.key ?? null,
              coverBytes: input.cover?.bytes ?? null,
            },
          });
          const problem = await this.addItems(
            tx,
            ownerId,
            created.id,
            flashIds,
            now,
            input.cover?.bytes ?? 0,
            added,
          );
          // A problem rolls the whole transaction back: the Destacado is not left half made.
          if (problem) throw new Refused(problem);
          return { ok: true, id: created.id, staleKeys: [], unkept: [] };
        },
        { timeout: 15_000 },
      )
      .catch((error: unknown) => {
        if (error instanceof Refused) return { ok: false, problem: error.problem } as const;
        throw error;
      });
    if (result.ok) this.archive.add(added.bytes);
    return result;
  }

  /** `PATCH /swipe/highlights/:id`. */
  async update(
    ownerId: string,
    highlightId: string,
    edit: HighlightEdit,
    now: Date,
  ): Promise<Mutated> {
    const added = { bytes: 0 };
    const result = await this.prisma
      .$transaction(
        async (tx): Promise<Mutated> => {
          if (!(await this.lockOwner(tx, ownerId))) return { ok: false, problem: 'NOT_FOUND' };
          const highlight = await tx.swipeHighlight.findFirst({
            where: { id: highlightId, ownerId },
            select: { id: true, coverFlashId: true, coverKey: true, coverBytes: true },
          });
          if (!highlight) return { ok: false, problem: 'NOT_FOUND' };
          const staleKeys: string[] = [];
          const before = (
            await tx.swipeHighlightItem.findMany({
              where: { highlightId },
              select: { flashId: true },
            })
          ).map((row) => row.flashId);

          if (edit.add && edit.add.length > 0) {
            if (!(await this.archive.mayKeep(tx, ownerId))) throw new Refused('TERMS');
            const problem = await this.addItems(tx, ownerId, highlightId, edit.add, now, 0, added);
            if (problem) throw new Refused(problem);
          }
          if (edit.remove && edit.remove.length > 0) {
            await tx.swipeHighlightItem.deleteMany({
              where: { highlightId, flashId: { in: edit.remove } },
            });
          }
          const items = await tx.swipeHighlightItem.findMany({
            where: { highlightId },
            orderBy: [{ position: 'asc' }, { flashId: 'asc' }],
            select: { flashId: true },
          });
          const heldIds = items.map((row) => row.flashId);
          if (edit.order) {
            if (!orderIsComplete(edit.order, heldIds)) throw new Refused('ORDER');
            for (const [index, flashId] of edit.order.entries()) {
              await tx.swipeHighlightItem.update({
                where: { highlightId_flashId: { highlightId, flashId } },
                data: { position: index },
              });
            }
          }

          // Removing every Flash empties the Destacado: it goes, with its cover, as on every other path.
          if (edit.remove && edit.remove.length > 0 && heldIds.length === 0) {
            if (highlight.coverKey) staleKeys.push(highlight.coverKey);
            await tx.swipeHighlight.delete({ where: { id: highlightId } });
            added.bytes -= highlight.coverBytes ?? 0;
            return {
              ok: true,
              id: highlightId,
              staleKeys,
              unkept: await this.unkeptAmong(
                tx,
                before.filter((id) => !heldIds.includes(id)),
              ),
              deleted: true,
            };
          }

          const data: Prisma.SwipeHighlightUncheckedUpdateInput = {};
          if (edit.title !== undefined) data.title = edit.title;
          if (edit.cover) {
            if (!heldIds.includes(edit.cover.flashId)) throw new Refused('COVER');
            if (highlight.coverKey) staleKeys.push(highlight.coverKey);
            data.coverFlashId = edit.cover.flashId;
            data.coverKey = edit.cover.key;
            data.coverBytes = edit.cover.bytes;
          } else if (highlight.coverFlashId && !heldIds.includes(highlight.coverFlashId)) {
            // The cover's Flash left: the first one that is still there takes its place.
            if (highlight.coverKey) staleKeys.push(highlight.coverKey);
            data.coverFlashId = heldIds[0] ?? null;
            data.coverKey = null;
            data.coverBytes = null;
          }
          if ('coverBytes' in data) {
            // A new cover file counts against the capacity, with or without added Flashes, and the
            // old one is given back.
            const delta = ((data.coverBytes as number | null) ?? 0) - (highlight.coverBytes ?? 0);
            if (delta > 0 && !(await this.archive.fits(delta, tx))) throw new Refused('FULL');
            added.bytes += delta;
          }
          if (Object.keys(data).length > 0) {
            await tx.swipeHighlight.update({ where: { id: highlightId }, data });
          }
          const gone = before.filter((id) => !heldIds.includes(id));
          return { ok: true, id: highlightId, staleKeys, unkept: await this.unkeptAmong(tx, gone) };
        },
        { timeout: 15_000 },
      )
      .catch((error: unknown) => {
        if (error instanceof Refused) return { ok: false, problem: error.problem } as const;
        throw error;
      });
    if (result.ok) this.archive.add(added.bytes);
    return result;
  }

  /** `DELETE /swipe/highlights/:id`: idempotent; the Flashes fall back to the archive rules. */
  async remove(ownerId: string, highlightId: string): Promise<Mutated | null> {
    return this.prisma.$transaction(async (tx): Promise<Mutated | null> => {
      if (!(await this.lockOwner(tx, ownerId))) return null;
      const highlight = await tx.swipeHighlight.findFirst({
        where: { id: highlightId, ownerId },
        select: { coverKey: true, items: { select: { flashId: true } } },
      });
      if (!highlight) return null;
      await tx.swipeHighlight.delete({ where: { id: highlightId } });
      const unkept = await this.unkeptAmong(
        tx,
        highlight.items.map((item) => item.flashId),
      );
      return {
        ok: true,
        id: highlightId,
        staleKeys: highlight.coverKey ? [highlight.coverKey] : [],
        unkept,
      };
    });
  }

  /** Of these Flashes, the ones that no archive and no Destacado keeps any more. */
  private async unkeptAmong(tx: Tx, flashIds: string[]): Promise<string[]> {
    if (flashIds.length === 0) return [];
    const rows = await tx.swipeFlash.findMany({
      where: { id: { in: flashIds }, archivedAt: null, highlightItems: { none: {} } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** The team hides a Destacado (name or cover): nobody but its author reads it. */
  async hide(
    highlightId: string,
    hidden = true,
  ): Promise<{ ownerId: string; title: string } | null> {
    const row = await this.prisma.swipeHighlight.updateMany({
      where: { id: highlightId },
      data: { hiddenByTeam: hidden },
    });
    if (row.count === 0) return null;
    const found = await this.prisma.swipeHighlight.findUnique({
      where: { id: highlightId },
      select: { ownerId: true, title: true },
    });
    return found;
  }
}

/** Thrown inside a transaction to roll it back with a reason. */
class Refused extends Error {
  constructor(readonly problem: HighlightProblem) {
    super(problem);
  }
}
