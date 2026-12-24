import { useCallback, useReducer } from 'react';
import type { LiveMediaPerson } from '@/lib/live-media';
import { tilesOf, trackGone, type StageGuest } from '@/lib/live-stage';
import type { LiveTile } from './LiveStageParts';
import { useTileElements } from './useTileElements';

type State = {
  people: LiveMediaPerson[];
  on: StageGuest[];
  seen: ReadonlySet<number>;
  gone: ReadonlySet<number>;
};
type Action = { type: 'people'; people: LiveMediaPerson[] } | { type: 'on'; on: StageGuest[] };

const guestSlots = (people: readonly LiveMediaPerson[]) =>
  people.filter((person) => person.slot > 0).map((person) => person.slot);

function reduce(state: State, action: Action): State {
  const people = action.type === 'people' ? action.people : state.people;
  const on = action.type === 'on' ? action.on : state.on;
  const { seen, gone } = trackGone(state.seen, guestSlots(people), on);
  return { people, on, seen, gone };
}

/**
 * What a Live's frame is made of: the element of each place drawn from the media room, who is in
 * that room with a picture, and so which tiles there are. A guest the API still lists but whose
 * media left the room has no tile (the place is only held for 30 seconds); one that has just
 * gone on is a dark tile until the picture comes.
 */
export function useLiveTiles(changed: () => void) {
  const elements = useTileElements(changed);
  const [state, dispatch] = useReducer(reduce, {
    people: [],
    on: [],
    seen: new Set<number>(),
    gone: new Set<number>(),
  });

  const onPeople = useCallback(
    (people: LiveMediaPerson[]) => dispatch({ type: 'people', people }),
    [],
  );
  const onGuests = useCallback((on: StageGuest[]) => dispatch({ type: 'on', on }), []);

  /**
   * `ownSlot`: the place drawn from this page's own camera (0 for the host, a guest's slot for a
   * guest, none for a viewer). `ownPicture`: that camera is on.
   */
  const tiles = useCallback(
    (
      host: { nickname: string; verified: boolean },
      ownSlot: number | null,
      ownPicture: boolean,
    ): LiveTile[] =>
      tilesOf(host, state.on, state.gone, ownSlot).map((tile) => {
        const own = tile.slot === ownSlot;
        return {
          ...tile,
          own,
          picture: own
            ? ownPicture
            : (state.people.find((person) => person.slot === tile.slot)?.picture ?? false),
        };
      }),
    [state],
  );

  return { ...elements, onPeople, onGuests, tiles };
}
