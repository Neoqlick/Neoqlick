/**
 * Remembers, in memory, since when each room the API expects has been missing from `listRooms`.
 * A restart forgets it, which only gives a room a fresh grace: the clock is never read from a row.
 */
export class SfuRoomGoneTracker {
  private readonly goneSince = new Map<string, number>();

  /**
   * One round: `expected` are the rooms that should exist, `listed` the names the SFU returned.
   * A room found again is forgotten; a room no longer expected is dropped.
   */
  observe(expected: Iterable<string>, listed: ReadonlySet<string>, now: Date): void {
    const wanted = new Set(expected);
    for (const room of this.goneSince.keys()) {
      if (!wanted.has(room)) this.goneSince.delete(room);
    }
    for (const room of wanted) {
      if (listed.has(room)) this.goneSince.delete(room);
      else if (!this.goneSince.has(room)) this.goneSince.set(room, now.getTime());
    }
  }

  /** When the room was first found gone; null while it is there (or not tracked). */
  since(room: string): Date | null {
    const at = this.goneSince.get(room);
    return at === undefined ? null : new Date(at);
  }

  /** Whether the room has been gone for more than `ms`. */
  goneFor(room: string, ms: number, now: Date): boolean {
    const at = this.goneSince.get(room);
    return at !== undefined && now.getTime() - at > ms;
  }
}
