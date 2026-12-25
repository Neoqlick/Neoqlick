import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { LIVE_OFF_BUTTON_MS, type LiveTileInfo, type StageAsk } from '@/lib/live-stage';
import type { Look } from '@/lib/live-looks';
import { LiveLooksStrip } from './LiveLooks';
import { LiveSheet, LiveVideo, type VideoRef } from './LiveRoomParts';
import styles from './LiveRoom.module.css';

/** The parts of the stage a Live's two screens share: the tiles, the line, the preview sheet. */

export type LiveTile = LiveTileInfo & {
  /** Drawn from this page's own camera. */
  own: boolean;
  /** A picture is on screen: otherwise the tile is dark with the first letter of the name. */
  picture: boolean;
};

type LiveTilesProps = {
  /** The host first, then the guests in the order they went on. */
  tiles: LiveTile[];
  muted: boolean;
  /** The element of a place that is drawn from the room. */
  remoteRef: (slot: number) => VideoRef;
  /** This page's own camera: the host's preview, or a guest's own tile. */
  ownRef: VideoRef;
  mirrored: boolean;
  onOwnSize?: () => void;
  /** The host's: a tap on a guest's tile shows "Off camera" for a few seconds. */
  onOff?: (turn: string) => void;
  /** Over the host's tile, while the host is away. */
  hostStatus?: ReactNode;
};

const firstLetter = (name: string) => Array.from(name.trim())[0]?.toUpperCase() ?? '';

/**
 * The frame divided into one tile per person: the host first, then the guests, with a 2 px gap and
 * square corners, each picture covering its tile. A guest's name is a small pill at the tile's bottom
 * left; nothing else is drawn over a picture. One tile is the whole frame, as it always was.
 */
export function LiveTiles({
  tiles,
  muted,
  remoteRef,
  ownRef,
  mirrored,
  onOwnSize,
  onOff,
  hostStatus,
}: LiveTilesProps) {
  const t = useTranslations('Swipe.live');
  const many = tiles.length > 1;
  const [chosen, setChosen] = useState<number | null>(null);
  // "Off camera" goes by itself, and with the guest it belongs to.
  const shown = chosen !== null && tiles.some((tile) => tile.slot === chosen) ? chosen : null;
  /** The keyboard is on "Off camera": it does not go away from under it. */
  const [holdingSlot, setHoldingSlot] = useState<number | null>(null);
  const holding = shown !== null && holdingSlot === shown;
  const offRef = useRef<HTMLButtonElement | null>(null);
  const nameRefs = useRef(new Map<number, HTMLButtonElement>());
  const wasShown = useRef<number | null>(null);
  const hadFocus = useRef(false);
  /** The tile was opened with the keyboard: only then the focus moves, and is kept. */
  const byKeyboard = useRef(false);
  useEffect(() => {
    if (shown === null || holding) return undefined;
    const timer = setTimeout(() => setChosen(null), LIVE_OFF_BUTTON_MS);
    return () => clearTimeout(timer);
  }, [shown, holding]);
  // The focus goes to "Off camera" when it comes, and back to the name when it goes.
  useEffect(() => {
    if (shown !== null) {
      if (byKeyboard.current) offRef.current?.focus({ preventScroll: true });
    } else if (wasShown.current !== null && hadFocus.current) {
      nameRefs.current.get(wasShown.current)?.focus({ preventScroll: true });
    }
    if (shown === null) hadFocus.current = false;
    wasShown.current = shown;
  }, [shown]);

  return (
    <div className={styles.tiles} data-count={tiles.length}>
      {tiles.map((tile) => {
        const guest = tile.slot > 0;
        const canOff = guest && Boolean(onOff && tile.turn);
        return (
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the name pill is the keyboard's way to the same thing
          <figure
            key={tile.slot}
            className={styles.tile}
            aria-label={tile.nickname}
            data-slot={tile.slot}
            data-off={canOff || undefined}
            onClick={
              canOff
                ? (event) => {
                    // A click with no pointer (Enter or Space on the name) is the keyboard's.
                    byKeyboard.current = event.detail === 0;
                    setChosen(shown === tile.slot ? null : tile.slot);
                  }
                : undefined
            }
          >
            <LiveVideo
              videoRef={tile.own ? ownRef : remoteRef(tile.slot)}
              muted={tile.own || muted}
              own={tile.own && !many}
              mirrored={tile.own && mirrored}
              tiled={many}
              onSize={tile.own ? onOwnSize : undefined}
            />
            {many && !tile.picture ? (
              <span className={styles.dark} aria-hidden="true" data-dark>
                <span className={styles.initial}>{firstLetter(tile.nickname)}</span>
              </span>
            ) : null}
            {guest ? (
              <div className={styles.pillRow}>
                {canOff && shown === tile.slot ? (
                  // In the place of the name, in one line, for a few seconds.
                  <Button
                    ref={offRef}
                    variant="secondary"
                    size="sm"
                    onDark
                    className={styles.offButton}
                    onFocus={() => {
                      hadFocus.current = true;
                      setHoldingSlot(tile.slot);
                    }}
                    onBlur={(event) => {
                      // A button that is taken out of the page loses its focus without moving it.
                      if (!event.currentTarget.isConnected) return;
                      hadFocus.current = false;
                      setHoldingSlot(null);
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      setChosen(null);
                      onOff?.(tile.turn!);
                    }}
                  >
                    {t('guest.off')}
                  </Button>
                ) : canOff ? (
                  <button
                    type="button"
                    ref={(element) => {
                      if (element) nameRefs.current.set(tile.slot, element);
                      else nameRefs.current.delete(tile.slot);
                    }}
                    className={`${styles.pill} ${styles.pillButton}`}
                    aria-expanded="false"
                  >
                    <span className={styles.pillName}>{tile.nickname}</span>
                  </button>
                ) : (
                  <span className={styles.pill}>
                    <span className={styles.pillName}>{tile.nickname}</span>
                  </span>
                )}
              </div>
            ) : null}
            {!guest ? hostStatus : null}
          </figure>
        );
      })}
    </div>
  );
}

/** The host's line over the comment box: the oldest request, with its two answers. */
export function LiveRequestLine({
  ask,
  onAccept,
  onDecline,
}: {
  ask: StageAsk;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const t = useTranslations('Swipe.live');
  return (
    <div className={styles.stageLine} data-stage-line="request">
      <span className={styles.stageText}>{t('guest.wants', { name: ask.nickname })}</span>
      <span className={styles.stageActions}>
        <Button variant="primary" size="sm" onClick={onAccept}>
          {t('guest.accept')}
        </Button>
        <Button variant="secondary" size="sm" onDark onClick={onDecline}>
          {t('guest.decline')}
        </Button>
      </span>
    </div>
  );
}

/** The viewer's line over the comment box: an invitation, or "Not now" after an answer. */
export function LiveInvitationLine({
  host,
  onJoin,
  onNotNow,
}: {
  host: string;
  onJoin: () => void;
  onNotNow: () => void;
}) {
  const t = useTranslations('Swipe.live');
  return (
    <div className={styles.stageLine} data-stage-line="invitation">
      <span className={styles.stageText}>{t('guest.invitedYou', { name: host })}</span>
      <span className={styles.stageActions}>
        <Button variant="primary" size="sm" onClick={onJoin}>
          {t('guest.join')}
        </Button>
        <Button variant="secondary" size="sm" onDark onClick={onNotNow}>
          {t('guest.notNow')}
        </Button>
      </span>
    </div>
  );
}

export function LiveNotNowLine() {
  const t = useTranslations('Swipe.live');
  return (
    <div className={styles.stageLine} data-stage-line="not-now">
      <span className={styles.stageText}>{t('guest.notNow')}</span>
    </div>
  );
}

/**
 * A guest's step before going on: their own camera in a 9:16 preview, one line of text and two
 * buttons, pinned together at the foot like the host's start sheet. Nothing is sent to anybody
 * until "Go live" is pressed, and pressing it is the guest's consent.
 */
export function LiveGuestSheet({
  ready,
  error,
  going,
  videoRef,
  mirrored,
  onSize,
  onGo,
  onCancel,
  looks,
}: {
  /** The camera is open: "Go live" waits for it. */
  ready: boolean;
  error: string | null;
  /** "Go live" was pressed and the server has not answered. */
  going: boolean;
  videoRef: VideoRef;
  mirrored: boolean;
  onSize: () => void;
  onGo: () => void;
  onCancel: () => void;
  /** Looks for the camera, where the browser can make them: a button and its row. */
  looks?: { look: Look; onPick: (look: Look) => void };
}) {
  const t = useTranslations('Swipe.live');
  const [looksOpen, setLooksOpen] = useState(false);
  const missing = !ready;
  return (
    <LiveSheet title={t('guest.goLive')} onClose={onCancel}>
      <div className={styles.guestSheet}>
        <div className={styles.preview}>
          <LiveVideo videoRef={videoRef} muted own tiled mirrored={mirrored} onSize={onSize} />
          {!ready && !error ? (
            <p className={styles.previewStatus}>{t('studio.cameraWait')}</p>
          ) : null}
          {error ? (
            <p className={styles.previewStatus} role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className={styles.guestFoot}>
          <p id="live-guest-notice" className={styles.sheetText}>
            {t('guest.notice')}
          </p>
          {missing ? (
            <p id="live-guest-hint" className={styles.hint}>
              {t('studio.startHint')}
            </p>
          ) : null}
          {looks && looksOpen ? <LiveLooksStrip look={looks.look} onPick={looks.onPick} /> : null}
          <div className={styles.sheetActions}>
            <Button
              variant="publish"
              disabled={missing || going}
              aria-busy={going}
              aria-describedby={missing ? 'live-guest-notice live-guest-hint' : 'live-guest-notice'}
              onClick={onGo}
            >
              {t('guest.goLive')}
            </Button>
            {looks ? (
              <Button
                variant="secondary"
                aria-expanded={looksOpen}
                disabled={missing}
                onClick={() => setLooksOpen((open) => !open)}
              >
                {t('looks.title')}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={onCancel}>
              {t('guest.cancel')}
            </Button>
          </div>
        </div>
      </div>
    </LiveSheet>
  );
}
