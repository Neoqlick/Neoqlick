import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

/** The hidden words of a host: only these queries touch the table, and each is of one account. */
@Injectable()
export class SwipeLiveHiddenWordsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findProfile(userId: string) {
    return this.prisma.swipeProfile.findUnique({ where: { userId } });
  }

  /**
   * One page, the latest words first: the id is made in the order of time, so a page after an id
   * needs no other column, and a deleted word never shifts one. Nobody else's word is ever in it.
   */
  page(userId: string, after: string | undefined, take: number) {
    return this.prisma.swipeLiveHiddenWord.findMany({
      where: { userId, ...(after === undefined ? {} : { id: { lt: after } }) },
      orderBy: { id: 'desc' },
      take,
      select: { id: true, word: true },
    });
  }

  /** The words are kept once per key: a key that is there already changes nothing. */
  async addAll(userId: string, entries: readonly { word: string; key: string }[]): Promise<void> {
    if (entries.length === 0) return;
    await this.prisma.swipeLiveHiddenWord.createMany({
      data: entries.map(({ word, key }) => ({ userId, word, key })),
      skipDuplicates: true,
    });
  }

  /** The person's words kept under these keys, the latest first. */
  withKeys(userId: string, keys: readonly string[]) {
    return this.prisma.swipeLiveHiddenWord.findMany({
      where: { userId, key: { in: [...keys] } },
      orderBy: { id: 'desc' },
      select: { id: true, word: true },
    });
  }

  /** Only the caller's own: someone else's id, or one that is gone, deletes nothing. */
  async removeOwn(userId: string, id: string): Promise<void> {
    await this.prisma.swipeLiveHiddenWord.deleteMany({ where: { id, userId } });
  }

  async hasAny(userId: string): Promise<boolean> {
    const row = await this.prisma.swipeLiveHiddenWord.findFirst({
      where: { userId },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * Whether one of these keys is a word of the person: one query on the unique index. The keys go as
   * one array: a comment can need thousands, and an `IN` would send a parameter for each.
   */
  async hasAnyKey(userId: string, keys: readonly string[]): Promise<boolean> {
    const [row] = await this.prisma.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM swipe_live_hidden_words
        WHERE user_id = ${userId}::uuid AND key = ANY(${[...keys]}::text[])
      ) AS found`;
    return row?.found === true;
  }
}
