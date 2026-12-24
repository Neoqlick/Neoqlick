import 'server-only';
import {
  getFlashTray,
  listLiveStreams,
  listMyFlashes,
  type FlashTrayData,
  type LiveCard,
} from '@/lib/api/swipe-social';
import { oldestLiveId } from '@/lib/swipe-flash';

/** What the row of circles is drawn from. A part that could not be read is null. */
export type CirclesRow = {
  tray: FlashTrayData | null;
  /** The viewer's own oldest live Flash: their circle opens the author mode on it. */
  ownFlashId: string | null;
  lives: LiveCard[] | null;
};

/** Reads the row; it never throws, so the deck stays usable when a part of it is down. */
export async function readCirclesRow(): Promise<CirclesRow> {
  const [tray, lives] = await Promise.all([
    getFlashTray().catch(() => null),
    listLiveStreams().catch(() => null),
  ]);
  // The tray carries only a count of the viewer's own, so the list is read only when there is one.
  const ownFlashId =
    tray && tray.mine.live > 0
      ? oldestLiveId(await listMyFlashes().catch(() => []), Date.now())
      : null;
  return { tray, ownFlashId, lives };
}
