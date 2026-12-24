import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import { LIVE_OFF_BUTTON_MS, liveGrid, type LiveTileInfo, type StageAsk } from '@/lib/live-stage';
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
 * square corners, each picture covering its tile. A guest's name is a small pill at the tile's top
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
  const tv = useTranslations('Swipe');
  const grid = liveGrid(tiles.length);
  const many = tiles.length > 1;
  const [chosen, setChosen] = useState<number | null>(null);
  // "Off camera" goes by itself, and with the guest it belongs to.
  const shown = chosen !== null && tiles.some((tile) => tile.slot === chosen) ? chosen : null;
  useEffect(() => {
    if (shown === null) return undefined;
    const timer = setTimeout(() => setChosen(null), LIVE_OFF_BUTTON_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  return (
    <div
      className={styles.tiles}
      data-count={tiles.length}
      style={{
        gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
      }}
    >
      {tiles.map((tile, index) => {
        const cell = grid.cells[index]!;
        const guest = tile.slot > 0;
        const canOff = guest && Boolean(onOff && tile.turn);
        return (
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the name pill is the keyboard's way to the same thing
          <figure
            key={tile.slot}
            className={styles.tile}
            aria-label={tile.nickname}
            data-slot={tile.slot}
            data-top={cell.row === 1 || undefined}
            style={{
              gridColumn: `${cell.column} / span ${cell.columns}`,
              gridRow: cell.row,
            }}
            onClick={canOff ? () => setChosen(shown === tile.slot ? null : tile.slot) : undefined}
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
              <span className={styles.dark} aria-hidden="true">
                <span className={styles.initial}>{firstLetter(tile.nickname)}</span>
              </span>
            ) : null}
            {guest ? (
              <div className={styles.pillRow}>
                {canOff ? (
                  <button
                    type="button"
                    className={`${styles.pill} ${styles.pillButton}`}
                    aria-expanded={shown === tile.slot}
                  >
                    <span className={styles.pillName}>{tile.nickname}</span>
                    {tile.verified ? <VerifiedBadge label={tv('verified')} /> : null}
                  </button>
                ) : (
                  <span className={styles.pill}>
                    <span className={styles.pillName}>{tile.nickname}</span>
                  </span>
                )}
                {canOff && shown === tile.slot ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onDark
                    className={styles.offButton}
                    onClick={(event) => {
                      event.stopPropagation();
                      setChosen(null);
                      onOff?.(tile.turn!);
                    }}
                  >
                    {t('guest.off')}
                  </Button>
                ) : null}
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
    <output className={styles.stageLine} data-stage-line="request">
      <span className={styles.stageText}>{t('guest.wants', { name: ask.nickname })}</span>
      <span className={styles.stageActions}>
        <Button variant="primary" size="sm" onClick={onAccept}>
          {t('guest.accept')}
        </Button>
        <Button variant="secondary" size="sm" onDark onClick={onDecline}>
          {t('guest.decline')}
        </Button>
      </span>
    </output>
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
    <output className={styles.stageLine} data-stage-line="invitation">
      <span className={styles.stageText}>{t('guest.invitedYou', { name: host })}</span>
      <span className={styles.stageActions}>
        <Button variant="primary" size="sm" onClick={onJoin}>
          {t('guest.join')}
        </Button>
        <Button variant="secondary" size="sm" onDark onClick={onNotNow}>
          {t('guest.notNow')}
        </Button>
      </span>
    </output>
  );
}

export function LiveNotNowLine() {
  const t = useTranslations('Swipe.live');
  return (
    <output className={styles.stageLine} data-stage-line="not-now">
      <span className={styles.stageText}>{t('guest.notNow')}</span>
    </output>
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
}) {
  const t = useTranslations('Swipe.live');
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
            <Button variant="secondary" onClick={onCancel}>
              {t('guest.cancel')}
            </Button>
          </div>
        </div>
      </div>
    </LiveSheet>
  );
}
