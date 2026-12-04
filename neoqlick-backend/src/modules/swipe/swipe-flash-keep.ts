/**
 * What keeps the file of an ended Flash (architecture 6.2.1.20): it is in its author's private
 * archive (`archivedAt`) or an item of a Destacado points to it. Read under the Flash's lock by every
 * path that could delete the file, so the archive, the expiry job and the moderation paths agree.
 */
import type { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

type Db = PrismaService | Prisma.TransactionClient;

export async function isKept(
  db: Db,
  flash: { id: string; archivedAt: Date | null },
): Promise<boolean> {
  if (flash.archivedAt !== null) return true;
  return (await db.swipeHighlightItem.count({ where: { flashId: flash.id }, take: 1 })) > 0;
}

/**
 * Takes a Flash out of the archive and every Destacado, in the caller's transaction (the Flash row
 * is locked): `archivedAt` is cleared, its items go, and a cover that was the Flash or was cut from
 * it is cleared. Returns the keys of the covers' own files, which the caller removes after the commit
 * (a failure leaves a stray file the orphan sweep deletes).
 */
export async function letGo(db: Prisma.TransactionClient, flashId: string): Promise<string[]> {
  const touched = (
    await db.swipeHighlightItem.findMany({ where: { flashId }, select: { highlightId: true } })
  ).map((row) => row.highlightId);
  await db.swipeHighlightItem.deleteMany({ where: { flashId } });
  await db.swipeFlash.update({ where: { id: flashId }, data: { archivedAt: null } });
  const covers = await db.swipeHighlight.findMany({
    where: { coverFlashId: flashId },
    select: { id: true, coverKey: true },
  });
  const keys: string[] = [];
  for (const cover of covers) {
    await db.swipeHighlight.update({
      where: { id: cover.id },
      data: { coverFlashId: null, coverKey: null, coverBytes: null },
    });
    if (cover.coverKey) keys.push(cover.coverKey);
  }
  // A Destacado this left with no Flash goes, with its cover (on every path: the archive's delete, the
  // author's delete of a Flash, a team removal).
  const emptied = await db.swipeHighlight.findMany({
    where: { id: { in: touched }, items: { none: {} } },
    select: { id: true, coverKey: true },
  });
  if (emptied.length > 0) {
    await db.swipeHighlight.deleteMany({ where: { id: { in: emptied.map((row) => row.id) } } });
    for (const row of emptied) if (row.coverKey) keys.push(row.coverKey);
  }
  return keys;
}
