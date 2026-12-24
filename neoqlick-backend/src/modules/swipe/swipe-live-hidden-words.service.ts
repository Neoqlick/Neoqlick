import { Injectable, Logger } from '@nestjs/common';
import { assertAllowedProfile } from './swipe-allowed.js';
import { SwipeLiveHiddenWordsRepository } from './swipe-live-hidden-words.repository.js';
import { entriesOf, HIDDEN_WORDS_PAGE, lookupKeys } from './swipe-live-hidden-words.rules.js';

export interface HiddenWordItem {
  id: string;
  word: string;
}

export interface HiddenWordsPage {
  items: HiddenWordItem[];
  next: string | null;
}

/**
 * The hidden words of a host. Private: every route reads and writes the caller's own, and the room
 * only asks whether a comment of the host's room has one. A word and a comment's text never reach a
 * log or an error here.
 */
@Injectable()
export class SwipeLiveHiddenWordsService {
  private readonly logger = new Logger(SwipeLiveHiddenWordsService.name);
  private listener: ((userId: string) => void) | null = null;

  constructor(private readonly repository: SwipeLiveHiddenWordsRepository) {}

  /** The rooms listen (one listener): told whenever a person adds words. */
  onAdded(listener: (userId: string) => void): void {
    this.listener = listener;
  }

  private async allowed(userId: string): Promise<void> {
    assertAllowedProfile(await this.repository.findProfile(userId), new Date());
  }

  async list(userId: string, after: string | undefined): Promise<HiddenWordsPage> {
    await this.allowed(userId);
    const rows = await this.repository.page(userId, after, HIDDEN_WORDS_PAGE + 1);
    const items = rows.slice(0, HIDDEN_WORDS_PAGE);
    return {
      items,
      next: rows.length > HIDDEN_WORDS_PAGE ? (items[items.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * Adding what is there already is accepted and changes nothing; the room hears of every add.
   * Answers the words as they are kept (the first typed of each), so the page needs no other read.
   */
  async add(userId: string, words: readonly string[]): Promise<{ items: HiddenWordItem[] }> {
    await this.allowed(userId);
    const entries = entriesOf(words);
    await this.repository.addAll(userId, entries);
    try {
      this.listener?.(userId);
    } catch (error) {
      this.logger.error(`A hidden words change was not delivered: ${String(error)}`);
    }
    const keys = entries.map((entry) => entry.key);
    return { items: await this.repository.withKeys(userId, keys) };
  }

  /** Removing never tells the room: it keeps looking until the Live ends. */
  async remove(userId: string, id: string): Promise<void> {
    await this.allowed(userId);
    await this.repository.removeOwn(userId, id);
  }

  /** Whether the person has any word (the room reads it once). Throws when it cannot be read. */
  hasAny(userId: string): Promise<boolean> {
    return this.repository.hasAny(userId);
  }

  /** Whether a comment holds a word of this host: one query, none for a text with no token. */
  async matches(hostId: string, text: string): Promise<boolean> {
    const keys = lookupKeys(text);
    if (keys.length === 0) return false;
    return this.repository.hasAnyKey(hostId, keys);
  }
}
