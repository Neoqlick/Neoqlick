import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { TranslatedText } from './TranslatedText';
import type { ChatTranslation } from './translate';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { reportBrowserError } from '@/components/layout/ErrorReporter';
import type { LiveMediaAccess, LiveSource } from '@/lib/live-media';
import { countryFlag } from '@/lib/videochat-options';
import { joinGroup, type GroupMedia } from '@/lib/videochat-media';
import { createRun, type Run } from '@/lib/videochat-rejoin';
import { useLocalMediaRecovery, useRemoteVideoPaused } from './media-hooks';
import room from './VideochatRoom.module.css';
import styles from './GroupCall.module.css';

/**
 * A group call between mutual contacts: up to four people in one room of the media server. Each
 * person sends their picture and voice once, whatever the number of people, and the tile of each
 * member draws the picture of the identity that the server's `group-state` says is theirs. The
 * socket carries the invitations, the chat, and the reports and blocks, which name the member.
 */

export const GROUP_MAX = 4;

export type GroupProfile = {
  nickname: string | null;
  gender: 'WOMAN' | 'MAN' | 'NONBINARY' | null;
  country: string | null;
  /** Where their connection is (from the IP, by the API); the only country shown. */
  connectedCountry?: string | null;
  language: string | null;
  interests?: string[];
};
/** What the page reaches in the group's room: a new camera or microphone, and a play again. */
export type GroupRoomHandle = {
  replaceVideo: (track: MediaStreamTrack) => Promise<void>;
  replaceAudio: (track: MediaStreamTrack) => Promise<void>;
  sync: () => void;
};

export type GroupPress = {
  kind: 'block' | 'report';
  memberId: string;
  reason?: string;
  details?: string;
};
export type GroupMember = { memberId: string; profile: GroupProfile };
export type GroupState = {
  groupId: string;
  self: string;
  members: GroupMember[];
  /** The group's room and this person's token for it (from `group`). */
  media: LiveMediaAccess | null;
  /** Who is who in the room: the SFU identity of each member, from `group-state`. */
  identities: Record<string, string>;
};
export type GroupContact = {
  contactId: string;
  nickname: string | null;
  status: 'free' | 'busy' | 'offline' | 'in-group' | 'invited';
};

/** What the room passes on from the socket while in a group. */
export type GroupEvent =
  | { type: 'group-joined'; member: GroupMember }
  | { type: 'group-left'; memberId: string }
  /** A member's socket closed: they are kept for 30 seconds, then they leave. */
  | { type: 'group-reconnecting'; memberId: string }
  | { type: 'group-back'; memberId: string }
  /** After a resume: who is in the group now (the others, with their profiles). */
  | { type: 'group-roster'; groupId: string; self: string; members: GroupMember[] }
  | { type: 'group-chat'; from: string; text: string }
  | { type: 'group-contacts'; items: GroupContact[] }
  /** The answer to the token this screen asked for, or why there is none. */
  | { type: 'media-token'; media: LiveMediaAccess }
  | { type: 'error'; code: 'media-unavailable' | 'media-denied' };

type Line = { id: number; from: string | 'me'; text: string; translated?: string };

const REASONS = [
  'MINOR',
  'NON_CONSENSUAL',
  'ILLEGAL',
  'HARASSMENT',
  'HATE',
  'SPAM',
  'OTHER',
] as const;
const CHAT_MAX = 500;

export function GroupCall({
  group,
  send,
  onPress,
  subscribe,
  stream,
  translation,
  micOn,
  camOn,
  onToggleMic,
  onToggleCam,
  onLeave,
  onGiveUp,
  handle,
  mirror,
  reconnecting = false,
}: {
  group: GroupState;
  send: (message: object) => boolean;
  /** A block or report of a member: the room sends it and takes this screen away at once. */
  onPress: (press: GroupPress) => boolean;
  /** Group messages from the socket; returns the unsubscribe. */
  subscribe: (handler: (event: GroupEvent) => void) => () => void;
  stream: MediaStream | null;
  translation: ChatTranslation;
  micOn: boolean;
  camOn: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onLeave: () => void;
  /** The room could not be joined again: the group is left, and the person is told. */
  onGiveUp: () => void;
  mirror: boolean;
  /** Our socket is down and the group is kept: chat, invitations, block and report wait. */
  reconnecting?: boolean;
  /** Filled with what the page may ask of the room while this screen is up. */
  handle?: { current: GroupRoomHandle | null };
}) {
  const t = useTranslations('Videochat.group');
  const tr = useTranslations('Videochat.room');
  const [members, setMembers] = useState<GroupMember[]>(group.members);
  /** The members that are in the room (by member id) and whether their picture arrives. */
  const [present, setPresent] = useState<Record<string, { picture: boolean }>>({});
  /** The stream each member's tile is drawing, for "Video paused". */
  const [streams, setStreams] = useState<Record<string, MediaStream>>({});
  /** This page's own connection to the room is healing. */
  const [healing, setHealing] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [contacts, setContacts] = useState<GroupContact[] | null>(null);
  const [reporting, setReporting] = useState<GroupMember | null>(null);
  const [reportError, setReportError] = useState(false);
  /** Members whose socket closed and who are expected back (by member id). */
  const [away, setAway] = useState<Record<string, true>>({});
  const lineId = useRef(0);
  const localVideo = useRef<HTMLVideoElement>(null);
  const reportDialog = useRef<HTMLDialogElement>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  const membersRef = useRef(members);
  const translationRef = useRef(translation);
  const streamRef = useRef(stream);
  const camOnRef = useRef(camOn);
  const micOnRef = useRef(micOn);
  const identitiesRef = useRef(group.identities);
  const sendRef = useRef(send);
  const giveUpRef = useRef(onGiveUp);
  useEffect(() => {
    membersRef.current = members;
    translationRef.current = translation;
    streamRef.current = stream;
    camOnRef.current = camOn;
    micOnRef.current = micOn;
    identitiesRef.current = group.identities;
    sendRef.current = send;
    giveUpRef.current = onGiveUp;
  }, [members, translation, stream, camOn, micOn, group.identities, send, onGiveUp]);

  useEffect(() => {
    if (localVideo.current && stream) localVideo.current.srcObject = stream;
  }, [stream]);

  // --- The room: one per group, joined with the token of `group`, joined again with a new one ---
  const media = useRef<GroupMedia | null>(null);
  const run = useRef<Run | null>(null);
  // What the page asks of this room: the current one, whichever room it is after a rejoin.
  useEffect(() => {
    if (!handle) return;
    handle.current = {
      replaceVideo: async (track) => void (await media.current?.replaceVideo(track)),
      replaceAudio: async (track) => void (await media.current?.replaceAudio(track)),
      sync: () => media.current?.sync(),
    };
    return () => {
      handle.current = null;
    };
  }, [handle]);
  /** The place of each member on screen: a number that is theirs for as long as the screen is. */
  const slots = useRef(new Map<string, number>());
  const elements = useRef(new Map<number, HTMLVideoElement>());
  const slotFor = useCallback((memberId: string) => {
    let slot = slots.current.get(memberId);
    if (slot === undefined) {
      slot = slots.current.size;
      slots.current.set(memberId, slot);
    }
    return slot;
  }, []);
  /** A stable function per member, so that React does not take the element away and give it back. */
  const registers = useRef(new Map<string, (element: HTMLVideoElement | null) => void>());
  const registerFor = useCallback(
    (memberId: string) => {
      let register = registers.current.get(memberId);
      if (!register) {
        register = (element) => {
          const slot = slotFor(memberId);
          if (element) elements.current.set(slot, element);
          else elements.current.delete(slot);
          media.current?.sync();
        };
        registers.current.set(memberId, register);
      }
      return register;
    },
    [slotFor],
  );
  const source = useRef<LiveSource>({
    tracks: () =>
      (streamRef.current?.getTracks() ?? []).filter((track) => track.readyState === 'live'),
    isOff: (kind) => !(kind === 'video' ? camOnRef.current : micOnRef.current),
  });

  useEffect(() => {
    const first = group.media;
    if (!first) return;
    const mine = createRun({
      ask: () => sendRef.current({ type: 'media-token' }),
      join: (token) => open(token),
      giveUp: () => giveUpRef.current(),
    });
    run.current = mine;
    let current: GroupMedia | null = null;
    function open(token: LiveMediaAccess) {
      if (!mine.alive) return;
      current?.close();
      let instance: GroupMedia | null = null;
      const fresh = () => mine.alive && media.current === instance;
      instance = joinGroup(
        token,
        {
          video: (slot) => elements.current.get(slot) ?? null,
          seatOf: (identity) => {
            const member = identitiesRef.current[identity];
            return member ? slotFor(member) : null;
          },
        },
        source.current,
        {
          onState: (state) => {
            if (!fresh()) return;
            if (state === 'live') mine.connected();
            setHealing(state === 'reconnecting');
          },
          onLost: (why) => {
            if (!fresh()) return;
            media.current?.close();
            media.current = null;
            current = null;
            setPresent({});
            setStreams({});
            if (why === 'replaced') {
              giveUpRef.current();
              return;
            }
            setHealing(true);
            mine.lost();
          },
          onPeople: (people) => {
            if (!fresh()) return;
            const byMember = new Map<number, string>();
            for (const [member, slot] of slots.current) byMember.set(slot, member);
            const next: Record<string, { picture: boolean }> = {};
            const drawn: Record<string, MediaStream> = {};
            for (const person of people) {
              const member = byMember.get(person.slot);
              if (!member) continue;
              next[member] = { picture: person.picture };
              const shown = person.picture ? elements.current.get(person.slot)?.srcObject : null;
              if (shown && 'getTracks' in shown) drawn[member] = shown;
            }
            setPresent(next);
            setStreams(drawn);
          },
          onSoundBlocked: () => {
            if (fresh()) setSoundBlocked(true);
          },
        },
        reportBrowserError,
      );
      media.current = instance;
      current = instance;
    }
    open(first);
    return () => {
      // The screen is over: its room is left and nothing is asked for again. The camera stays the
      // page's.
      mine.stop();
      run.current = null;
      media.current?.close();
      media.current = null;
    };
    // The room is made once for this group: a screen is keyed by the group.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The tiles or the identities changed: the room draws what is there now.
  useEffect(() => {
    media.current?.sync();
  }, [members, group.identities]);

  // What the person turned off is told to the room (a track only switched off would go back on).
  useEffect(() => {
    void media.current?.applyOff().catch(() => undefined);
  }, [micOn, camOn]);

  // The socket is back: a token that could not be asked for is asked for now.
  const wasReconnecting = useRef(false);
  useEffect(() => {
    const back = wasReconnecting.current && !reconnecting;
    wasReconnecting.current = reconnecting;
    if (back) run.current?.socketBack();
  }, [reconnecting]);

  // A camera or microphone that ends is reopened once and handed to the room.
  const { lost: mediaLost, retry: retryMedia } = useLocalMediaRecovery({
    stream: () => streamRef.current,
    replace: async (kind, track) => {
      await (kind === 'video'
        ? media.current?.replaceVideo(track)
        : media.current?.replaceAudio(track));
    },
    enabled: (kind) => (kind === 'video' ? camOnRef.current : micOnRef.current),
    // Safari keeps showing the dead track until the element gets the stream again.
    onRecovered: (kind) => {
      const element = localVideo.current;
      if (kind !== 'video' || !element?.srcObject) return;
      const shown = element.srcObject;
      element.srcObject = null;
      element.srcObject = shown;
    },
    active: stream !== null,
  });

  const addLine = useCallback((from: string, text: string) => {
    lineId.current += 1;
    const id = lineId.current;
    setLines((current) => [...current.slice(-199), { id, from, text }]);
    const translator = translationRef.current;
    if (from !== 'me' && translator.on) {
      void translator.translate(text).then((translated) => {
        if (translated)
          setLines((current) =>
            current.map((line) => (line.id === id ? { ...line, translated } : line)),
          );
      });
    }
  }, []);

  useEffect(
    () =>
      subscribe((event) => {
        switch (event.type) {
          case 'group-joined':
            setMembers((current) => [
              ...current.filter((member) => member.memberId !== event.member.memberId),
              event.member,
            ]);
            return;
          case 'group-roster':
            // Taken back after a lost socket: who is here now, as the server lists them.
            setMembers(event.members);
            setAway({});
            return;
          case 'group-left':
            setAway((current) => {
              const next = { ...current };
              delete next[event.memberId];
              return next;
            });
            setMembers((current) => current.filter((member) => member.memberId !== event.memberId));
            return;
          case 'group-reconnecting':
            setAway((current) => ({ ...current, [event.memberId]: true }));
            return;
          case 'group-back':
            setAway((current) => {
              const next = { ...current };
              delete next[event.memberId];
              return next;
            });
            return;
          case 'group-chat':
            addLine(event.from, event.text);
            return;
          case 'group-contacts':
            setContacts(event.items);
            return;
          case 'media-token':
            run.current?.token(event.media);
            return;
          case 'error':
            if (event.code === 'media-unavailable') run.current?.unavailable();
            else run.current?.denied();
            return;
        }
      }),
    [addLine, subscribe],
  );

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [lines]);

  const sendChat = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim().slice(0, CHAT_MAX);
    if (!text || reconnecting) return;
    send({ type: 'group-chat', text });
    addLine('me', text);
    setDraft('');
  };

  const openInvite = () => {
    setContacts([]);
    send({ type: 'group-contacts' });
  };

  const invite = (contactId: string) => {
    send({ type: 'group-invite', contactId });
    setContacts((current) =>
      current
        ? current.map((contact) =>
            contact.contactId === contactId ? { ...contact, status: 'invited' } : contact,
          )
        : current,
    );
  };

  const openReport = (member: GroupMember) => {
    setReporting(member);
    setReportError(false);
    reportDialog.current?.showModal();
  };

  const sendReport = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!reporting) return;
    const form = new FormData(event.currentTarget);
    const details = String(form.get('details') ?? '').trim();
    const sent = onPress({
      kind: 'report',
      memberId: reporting.memberId,
      reason: String(form.get('reason')),
      details: details ? details.slice(0, 1000) : undefined,
    });
    // Sent: the room takes this screen away and answers apart. Not sent: it stays, with its reason.
    if (!sent) setReportError(true);
  };

  const nameOf = (memberId: string) =>
    members.find((member) => member.memberId === memberId)?.profile.nickname ?? tr('stranger');
  const full = members.length + 1 >= GROUP_MAX;

  return (
    <>
      {mediaLost ? (
        <div className={`${room.noticeError} ${room.noticeLost}`} role="alert">
          <p>{tr(mediaLost === 'video' ? 'trackLostVideo' : 'trackLostAudio')}</p>
          <Button variant="secondary" onClick={retryMedia}>
            {tr('trackRetry')}
          </Button>
        </div>
      ) : null}
      {healing && !reconnecting ? (
        <output className={room.notice}>{tr('reconnecting')}</output>
      ) : null}
      {soundBlocked ? (
        <div className={room.noticeLost}>
          <Button
            variant="secondary"
            onClick={() => {
              // Inside the tap: the browser lets the sound start only from a gesture.
              media.current?.unmute();
              setSoundBlocked(false);
            }}
          >
            {tr('tapToHear')}
          </Button>
        </div>
      ) : null}
      <div className={room.stage}>
        <p className={styles.header}>
          {t('title')} · {t('count', { count: members.length + 1, max: GROUP_MAX })}
        </p>
        <ul className={styles.grid} data-count={members.length + 1}>
          <li className={styles.tile}>
            {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- own camera, muted */}
            <video
              ref={localVideo}
              autoPlay
              playsInline
              muted
              className={mirror ? `${room.video} ${room.mirror}` : room.video}
            />
            <span className={`${room.tag} ${styles.tag}`}>{tr('you')}</span>
          </li>
          {members.map((member) => (
            <li key={member.memberId} className={styles.tile}>
              <RemoteVideo
                stream={streams[member.memberId]}
                register={registerFor(member.memberId)}
              />
              {!present[member.memberId] ? (
                <span className={styles.connecting}>{tr('connecting')}</span>
              ) : null}
              {away[member.memberId] ? (
                <output className={styles.connecting}>{tr('tileReconnecting')}</output>
              ) : null}
              <span className={`${room.tag} ${styles.tag}`}>
                {member.profile.nickname ?? tr('stranger')}
                {member.profile.connectedCountry
                  ? ` ${countryFlag(member.profile.connectedCountry)}`
                  : ''}
              </span>
              <div className={styles.tileActions}>
                <button
                  type="button"
                  className={styles.tileButton}
                  onClick={() => onPress({ kind: 'block', memberId: member.memberId })}
                  disabled={reconnecting}
                >
                  {tr('block')}
                </button>
                <button
                  type="button"
                  className={styles.tileButton}
                  onClick={() => openReport(member)}
                  disabled={reconnecting}
                >
                  {tr('report')}
                </button>
              </div>
            </li>
          ))}
        </ul>
        {members.length === 0 ? <p className={styles.alone}>{t('alone')}</p> : null}
      </div>

      <div className={styles.controls}>
        <Button size="sm" onClick={openInvite} disabled={full || reconnecting}>
          {full ? t('full') : t('invite')}
        </Button>
        <Button
          variant="secondary"
          iconOnly
          onClick={onToggleMic}
          aria-pressed={!micOn}
          aria-label={tr('mute')}
          title={micOn ? tr('mute') : tr('unmute')}
        >
          <Icon name={micOn ? 'mic' : 'micOff'} size="lg" />
        </Button>
        <Button
          variant="secondary"
          iconOnly
          onClick={onToggleCam}
          aria-pressed={!camOn}
          aria-label={tr('cameraOff')}
          title={camOn ? tr('cameraOff') : tr('cameraOn')}
        >
          <Icon name={camOn ? 'video' : 'videoOff'} size="lg" />
        </Button>
        <span className={styles.spacer} />
        <Button size="sm" variant="danger" onClick={onLeave}>
          {t('leave')}
        </Button>
      </div>

      {contacts !== null ? (
        <section className={styles.invite} aria-label={t('invite')}>
          <div className={styles.inviteHead}>
            <h2 className={styles.inviteTitle}>{t('inviteTitle')}</h2>
            <Button variant="secondary" onClick={() => setContacts(null)}>
              {t('close')}
            </Button>
          </div>
          {contacts.length === 0 ? <p>{t('noContacts')}</p> : null}
          <ul className={styles.inviteList}>
            {contacts.map((contact) => (
              <li key={contact.contactId} className={styles.inviteRow}>
                <span>{contact.nickname ?? tr('stranger')}</span>
                {contact.status === 'free' ? (
                  <Button onClick={() => invite(contact.contactId)} disabled={full}>
                    {t('inviteOne')}
                  </Button>
                ) : (
                  <span className={styles.inviteStatus}>{t(`status.${contact.status}`)}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={room.chat} aria-label={tr('chatLabel')}>
        <div className={room.chatLog} aria-live="polite">
          {lines.length === 0 ? <p className={room.chatEmpty}>{t('chatEmpty')}</p> : null}
          {lines.map((line) => (
            <p key={line.id} className={line.from === 'me' ? room.lineMe : room.lineThem}>
              <span className={room.lineWho}>
                {line.from === 'me' ? tr('chatMe') : nameOf(line.from)}
              </span>
              <TranslatedText text={line.text} translated={line.translated} />
            </p>
          ))}
          <div ref={chatEnd} />
        </div>
        {translation.supported ? (
          <fieldset className={room.reactions}>
            <legend className="visually-hidden">{tr('translate')}</legend>
            <label className={room.sounds}>
              <input
                type="checkbox"
                checked={translation.on}
                onChange={(event) => translation.setOn(event.target.checked)}
              />
              {tr('translate')}
            </label>
          </fieldset>
        ) : null}
        <form className={room.chatForm} onSubmit={sendChat}>
          <label className="visually-hidden" htmlFor="videochat-group-message">
            {tr('chatPlaceholder')}
          </label>
          <input
            id="videochat-group-message"
            className={room.chatInput}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={CHAT_MAX}
            placeholder={tr('chatPlaceholder')}
            autoComplete="off"
          />
          <Button type="submit" variant="secondary" disabled={reconnecting || !draft.trim()}>
            {tr('chatSend')}
          </Button>
        </form>
      </section>

      <dialog
        ref={reportDialog}
        className={room.dialog}
        aria-labelledby="videochat-group-report-title"
        onClose={() => setReporting(null)}
      >
        <form onSubmit={sendReport} className={room.dialogForm}>
          <h2 id="videochat-group-report-title" className={room.dialogTitle}>
            {t('reportTitle', { name: reporting?.profile.nickname ?? tr('stranger') })}
          </h2>
          <p>{t('reportLead')}</p>
          {reportError ? (
            <p className={room.noticeError} role="alert">
              {tr('reportNotSent')}
            </p>
          ) : null}
          <label className={room.label} htmlFor="videochat-group-report-reason">
            {tr('reportReason')}
          </label>
          <select id="videochat-group-report-reason" name="reason" className={room.select} required>
            {REASONS.map((reason) => (
              <option key={reason} value={reason}>
                {tr(`reasons.${reason}`)}
              </option>
            ))}
          </select>
          <label className={room.label} htmlFor="videochat-group-report-details">
            {tr('reportDetails')}
          </label>
          <textarea
            id="videochat-group-report-details"
            name="details"
            maxLength={1000}
            rows={3}
            className={room.select}
          />
          <div className={room.dialogActions}>
            <Button variant="secondary" onClick={() => reportDialog.current?.close()}>
              {tr('reportCancel')}
            </Button>
            <Button type="submit" variant="danger">
              {tr('reportSend')}
            </Button>
          </div>
        </form>
      </dialog>
    </>
  );
}

function RemoteVideo({
  stream,
  register,
}: {
  stream: MediaStream | undefined;
  register: (element: HTMLVideoElement | null) => void;
}) {
  const tr = useTranslations('Videochat.room');
  const paused = useRemoteVideoPaused(stream ?? null);
  return (
    <>
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- a live call: no captions exist */}
      <video ref={register} autoPlay playsInline className={room.video} />
      {paused ? <output className={room.paused}>{tr('videoPaused')}</output> : null}
    </>
  );
}
