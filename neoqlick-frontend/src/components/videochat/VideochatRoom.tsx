'use client';

import { useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useRealtimeBusy } from '@/components/notifications/busy';
import { Link } from '@/i18n/navigation';
import { AdZone } from './AdZone';
import {
  GroupCall,
  type GroupContact,
  type GroupEvent,
  type GroupMember,
  type GroupState,
} from './GroupCall';
import {
  decideIceRecovery,
  ICE_RESTART_TIMEOUT_MS,
  ICE_RESTART_WAIT_MARGIN_MS,
} from './ice-recovery';
import { roomView, type RoomPhase } from './room-view';
import { TranslatedText } from './TranslatedText';
import { useChatTranslation } from './translate';
import { switchTrack } from '@/lib/media-switch';
import {
  applySenderCaps,
  callCaps,
  normalizeIce,
  rtcConfiguration,
  VIDEO_CONSTRAINTS,
  type IceConfig,
} from '@/lib/relay-media';
import { useLocalMediaRecovery, useRemoteVideoPaused } from './media-hooks';
import { isInterest } from '@/lib/videochat-interests';
import { keepsCallOnClose } from '@/lib/videochat-resume';
import { createRestartBackoff, isServiceRestart } from '@/lib/ws-restart';
import { countryFlag, countryName, languageName } from '@/lib/videochat-options';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import styles from './VideochatRoom.module.css';

/**
 * The video chat room. The browser keeps the camera stream, opens the
 * signaling WebSocket with a single-use ticket the server asked for (BFF: no token here), and
 * talks WebRTC with whoever the server pairs it with. Media goes browser to browser (or through
 * our TURN relay); only negotiation and text messages pass through the WebSocket.
 */

type IceServer = { urls: string[]; username?: string; credential?: string };
type TicketResult =
  | {
      ok: true;
      ticket: {
        ticket: string;
        expiresIn: number;
        iceServers: IceServer[];
        iceTransportPolicy?: 'relay' | 'all';
        expiresAt?: number;
        now?: number;
      };
    }
  | { ok: false; reason: 'suspended' | 'signed-out' | 'unavailable' | 'error' };

type SignalData =
  { sdp: { type: 'offer' | 'answer'; sdp: string } } | { candidate: RTCIceCandidateInit };

type ServerMessage =
  | { type: 'ready'; refs?: boolean }
  | { type: 'waiting'; others: number; filtered: boolean; widened: boolean }
  | {
      type: 'matched';
      initiator: boolean;
      partner: PartnerProfile;
      ref?: string;
      resume?: string;
    }
  | { type: 'signal'; data: SignalData }
  | { type: 'chat'; text: string }
  | { type: 'typing'; on: boolean }
  | { type: 'react'; emoji: string }
  | { type: 'partner-left' }
  | { type: 'reported'; ref?: string }
  | { type: 'blocked'; ref?: string }
  | { type: 'suspended' }
  | { type: 'liked'; ref?: string }
  | { type: 'mutual'; nickname: string | null }
  | { type: 'calling'; callId: string; partner: PartnerProfile }
  | { type: 'incoming'; callId: string; partner: PartnerProfile }
  | {
      type: 'call-ended';
      callId: string;
      reason: 'declined' | 'timeout' | 'busy' | 'offline' | 'cancelled';
    }
  | { type: 'online'; count: number }
  | { type: 'group'; groupId: string; self: string; members: GroupMember[]; resume?: string }
  | { type: 'resume-token'; token: string }
  | {
      type: 'ice';
      iceServers: IceServer[];
      iceTransportPolicy: 'relay' | 'all';
      expiresAt: number;
      now?: number;
    }
  | { type: 'resumed'; ref?: string; resume: string; partnerAway?: boolean }
  | { type: 'resume-gone' }
  | { type: 'partner-reconnecting' }
  | { type: 'partner-back' }
  | { type: 'group-reconnecting'; memberId: string }
  | { type: 'group-back'; memberId: string }
  | { type: 'group-joined'; member: GroupMember }
  | { type: 'group-left'; memberId: string }
  | { type: 'group-signal'; from: string; data: SignalData }
  | { type: 'group-chat'; from: string; text: string }
  | { type: 'group-contacts'; items: GroupContact[] }
  | { type: 'group-invited'; groupId: string; from: PartnerProfile; size: number }
  | {
      type: 'group-invite-ended';
      groupId: string;
      nickname: string | null;
      reason: GroupInviteEndReason;
    }
  | { type: 'error'; code: string; ref?: string };

type GroupInviteEndReason =
  'declined' | 'timeout' | 'busy' | 'offline' | 'full' | 'gone' | 'blocked' | 'not-contact';

/** An invitation to a contact's group, waiting for an answer. */
type GroupInvitation = { groupId: string; from: PartnerProfile; size: number };

/** A call to or from a contact that is ringing. */
type Ringing = { callId: string; partner: PartnerProfile; direction: 'out' | 'in' };

type PartnerProfile = {
  nickname: string | null;
  gender: 'WOMAN' | 'MAN' | 'NONBINARY' | null;
  country: string | null;
  /**
   * Where their connection is (the API derives it from the IP; never stored, nobody can hide it).
   * The only country shown in the call. Absent with an API that does not send it yet.
   */
  connectedCountry?: string | null;
  language: string | null;
  interests?: string[];
  /** Their verification photo was approved by the team. */
  verified?: boolean;
};

/** After this long waiting with filters on, the room offers to search without them once. */
const WIDEN_AFTER_MS = 30_000;

type Phase = RoomPhase;

/** No answer to a block or report after this long: it could not be confirmed. A write has two
 * attempts, each up to 15 s of transaction and 10 s to get a connection; that is under this. */
const SAVING_TIMEOUT_MS = 60_000;
/** A failed block or report can be tried again for this long (the server keeps it as long). */
const RETRY_MS = 5 * 60_000;

/** A block or report that was pressed: waiting for its answer, or kept for a retry. */
interface Press {
  kind: 'block' | 'report';
  ref: string;
  group: boolean;
  reason?: string;
  details?: string;
  at: number;
}

type NoticeKey =
  | 'partnerLeft'
  | 'reported'
  | 'blocked'
  | 'noPartner'
  | 'blockFailed'
  | 'blockNotSent'
  | 'saveUnconfirmed'
  | 'reportTimeout'
  | 'callUnavailable'
  | 'targetGone'
  | 'reportNotSent'
  | 'reportConnection'
  | 'reportCannotSend'
  | 'reportFailed'
  | 'reportBlockFailed'
  | 'rateLimited'
  | 'replaced'
  | 'suspended'
  | 'connectionLost'
  | 'reconnecting'
  | 'partnerReconnecting'
  | 'callFailed'
  | 'deviceSwitchFailed'
  | 'ticketError'
  | 'unavailable'
  | 'cameraDenied'
  | 'cameraMissing'
  | 'unsupported'
  | 'liked'
  | 'mutual'
  | 'mutualAnonymous'
  | 'callDeclined'
  | 'callTimeout'
  | 'callBusy'
  | 'callOffline'
  | 'callMissed'
  | 'notContact'
  | 'groupLeft'
  | 'groupReported'
  | 'groupBlocked'
  | 'groupInviteMissed'
  | `groupInvite_${GroupInviteEndReason}`;

/** A message about a call carries the server's reference to it, when there is one. */
const withRef = (message: object, ref: string | undefined) => ({
  ...message,
  ...(ref ? { ref } : {}),
});

const CALL_END_NOTICE = {
  declined: 'callDeclined',
  timeout: 'callTimeout',
  busy: 'callBusy',
  offline: 'callOffline',
  cancelled: 'callMissed',
} as const;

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
/** How often a call's connection quality is checked, and the limits of a weak connection. */
const QUALITY_EVERY_MS = 3_000;
const WEAK_RTT_S = 0.6;
const WEAK_LOSS = 0.08;
const WEAK_FPS = 8;

/** A short vibration where the phone supports it (a match, a contact's call). */
function buzz(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Not supported: nothing to do.
  }
}

/** A call with no media after this long moves on to the next person. */
const CALL_TIMEOUT_MS = 15_000;
/** Waits between reconnection attempts (the last one repeats), and how many attempts. */
const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
const RECONNECT_ATTEMPTS = 10;

/** A short two-note chime (Web Audio), so a match is noticed from another tab. */
function chime(): void {
  try {
    const audio = new AudioContext();
    const gain = audio.createGain();
    gain.gain.value = 0.08;
    gain.connect(audio.destination);
    [660, 880].forEach((frequency, index) => {
      const tone = audio.createOscillator();
      tone.frequency.value = frequency;
      tone.connect(gain);
      tone.start(audio.currentTime + index * 0.12);
      tone.stop(audio.currentTime + index * 0.12 + 0.1);
    });
    setTimeout(() => void audio.close(), 500);
  } catch {
    // No sound is fine.
  }
}

type ChatLine = {
  id: number;
  from: 'me' | 'them' | 'system';
  text: string;
  reaction?: boolean;
  /**
   * A system line ("You're now connected with X, from Y"): never sent, never from a person, and
   * shown only in this browser. Kept as data so the text follows the page's language.
   */
  connected?: { nickname: string | null; country: string | null };
  /** The text in the page's language (chat translation). */
  translated?: string;
};

/** Quick reactions (the server accepts only these). */
const REACTIONS = ['❤️', '😂', '😮', '🔥', '👍', '😘'] as const;
/** "Typing…" stops being sent after this long without a key, and shown after this long without news. */
const TYPING_IDLE_MS = 3_000;
const TYPING_SHOWN_MS = 6_000;
const FLOAT_MS = 2_400;

/** Tones on or off, remembered on this device. */
const SOUNDS_KEY = 'cq-videochat-sounds';
const soundsEvent = 'cq-videochat-sounds';
function soundsOn(): boolean {
  try {
    return localStorage.getItem(SOUNDS_KEY) !== 'off';
  } catch {
    return true;
  }
}
function subscribeSounds(callback: () => void): () => void {
  window.addEventListener('storage', callback);
  window.addEventListener(soundsEvent, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(soundsEvent, callback);
  };
}
function setSounds(on: boolean): void {
  try {
    localStorage.setItem(SOUNDS_KEY, on ? 'on' : 'off');
  } catch {
    // Private mode: it just isn't remembered.
  }
  window.dispatchEvent(new Event(soundsEvent));
}

/** A short soft tone for an incoming message or reaction. */
function tick(): void {
  try {
    const audio = new AudioContext();
    const gain = audio.createGain();
    gain.gain.value = 0.05;
    gain.connect(audio.destination);
    const tone = audio.createOscillator();
    tone.frequency.value = 740;
    tone.connect(gain);
    tone.start();
    tone.stop(audio.currentTime + 0.07);
    setTimeout(() => void audio.close(), 300);
  } catch {
    // No sound is fine.
  }
}

export function VideochatRoom({
  wsUrl,
  getTicketAction,
  locale,
  myInterests = [],
  callContactId,
  groupContactId,
}: {
  wsUrl: string;
  getTicketAction: () => Promise<TicketResult>;
  locale: string;
  /** This person's interests, to highlight the ones a partner shares. */
  myInterests?: string[];
  /** Opened from the contacts page to call this contact (their account id). */
  callContactId?: string;
  /** Opened from the contacts page to start a group call with this contact. */
  groupContactId?: string;
}) {
  const t = useTranslations('Videochat.room');
  const ti = useTranslations('Videochat.interests');
  const tg = useTranslations('Videochat.genders');
  const tv = useTranslations('Videochat');
  const [partner, setPartner] = useState<PartnerProfile | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [notice, setNotice] = useState<{
    key: NoticeKey;
    tone: 'info' | 'error';
    values?: Record<string, string>;
  } | null>(null);
  const [ringing, setRinging] = useState<Ringing | null>(null);
  /** People connected to the video chat now. */
  const [onlineCount, setOnlineCount] = useState<number | null>(null);
  /** The group call this person is in. */
  const [group, setGroup] = useState<GroupState | null>(null);
  const groupRef = useRef<GroupState | null>(null);
  /** The camera and ICE servers the group call uses (taken when it starts). */
  const [groupMedia, setGroupMedia] = useState<{ stream: MediaStream | null }>({ stream: null });
  /** An invitation to a contact's group. */
  const [groupInvite, setGroupInvite] = useState<GroupInvitation | null>(null);
  const groupInviteRef = useRef<GroupInvitation | null>(null);
  const showInvite = useCallback((invitation: GroupInvitation | null) => {
    groupInviteRef.current = invitation;
    setGroupInvite(invitation);
  }, []);
  /** After a deploy (1012): its own retry schedule, not counted against the lost-connection limit. */
  const restart = useRef(createRestartBackoff());
  /** The server's token to take the call (or the group) back on a new socket. */
  const resumeToken = useRef<string | null>(null);
  /** The socket is gone but the call is kept (the peer connection and the media go on). */
  const kept = useRef(false);
  /** `resume` is sent and its answer has not come: nothing else is sent meanwhile. */
  const resuming = useRef(false);
  /** The call was ended on this side while the socket was down: tell the server when it is back. */
  const abandoned = useRef(false);
  /** The media failed while there was no signaling: the initiator restarts ICE after `resumed`. */
  const iceRestartPending = useRef(false);
  const restartIceNow = useRef<(() => void) | null>(null);
  /** Starts the restart window's give-up timer (for the side that waits for the other's offer). */
  const armIceGiveUp = useRef<(() => void) | null>(null);
  /** Chat, report, block and like wait for `resumed` (shown disabled). */
  const [held, setHeld] = useState(false);
  /** The partner's socket closed: their call is kept for 30 seconds, and nothing reaches them. */
  const [partnerAway, setPartnerAwayState] = useState(false);
  /** The same, readable inside the peer's timers. */
  const partnerAwayRef = useRef(false);
  const setPartnerAway = useCallback((value: boolean) => {
    partnerAwayRef.current = value;
    setPartnerAwayState(value);
  }, []);
  const hold = useCallback((value: boolean) => {
    kept.current = value;
    setHeld(value);
  }, []);
  const enterGroup = useCallback((state: GroupState | null) => {
    const wasInGroup = groupRef.current !== null;
    groupRef.current = state;
    if (!state && wasInGroup) {
      resumeToken.current = null;
      // Left while the socket was down: the server still keeps the member, and is told on return.
      if (kept.current) {
        abandoned.current = true;
        kept.current = false;
        setHeld(false);
      }
    }
    setGroup(state);
  }, []);
  /** Who listens to the group's messages (the group call, while it is on screen). */
  const groupListeners = useRef(new Set<(event: GroupEvent) => void>());
  const subscribeGroup = useCallback((handler: (event: GroupEvent) => void) => {
    groupListeners.current.add(handler);
    return () => {
      groupListeners.current.delete(handler);
    };
  }, []);
  const translation = useChatTranslation(locale);
  const translationRef = useRef(translation);
  useEffect(() => {
    translationRef.current = translation;
  }, [translation]);
  // The bell's polling waits while the camera and the call are on.
  // Not once it has closed (the connection was lost, or it was ended): the camera is off by then.
  useRealtimeBusy((phase !== 'idle' && phase !== 'closed') || group !== null);
  /** Liked the current (or last) partner. */
  const [liked, setLiked] = useState(false);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState('');
  const [micOn, setMicOn] = useState(true);
  const micOnRef = useRef(true);
  const [camOn, setCamOn] = useState(true);
  /** The camera switch the person last chose, for a track that arrives later (a pending switch). */
  const camOnRef = useRef(true);
  const [hadPartner, setHadPartner] = useState(false);
  /** People waiting who can't be paired with this person now (filters, blocks, just met). */
  const [othersWaiting, setOthersWaiting] = useState(0);
  /** This person has filters, and whether this wait ignores them. */
  const [filters, setFilters] = useState({ filtered: false, widened: false });
  /** Waited long enough with filters on to be offered a wider search. */
  const [canWiden, setCanWiden] = useState(false);
  /** The camera stream is on (kept in a ref; this mirrors it for rendering). */
  const [hasCamera, setHasCamera] = useState(false);
  /** Which camera is on (phones): the front one is mirrored, the back one isn't. */
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  /** The device has more than one camera. */
  const [canSwitch, setCanSwitch] = useState(false);
  const [switching, setSwitchingState] = useState(false);
  /** The same, readable at once (the recovery of a lost track waits while a device is swapped). */
  const switchingRef = useRef(false);
  const setSwitching = useCallback((value: boolean) => {
    switchingRef.current = value;
    setSwitchingState(value);
  }, []);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState('');
  const [selectedAudioId, setSelectedAudioId] = useState('');
  const [testingDevices, setTestingDevices] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const previewVideo = useRef<HTMLVideoElement>(null);
  /** The call fills the screen. */
  const [immersive, setImmersive] = useState(false);
  /** The call's connection is poor (see QUALITY_EVERY_MS). */
  const [weak, setWeak] = useState(false);
  const roomRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  /** False once the room is gone: whatever finishes after that must not keep a camera or a socket. */
  const mounted = useRef(true);
  /** A start is in flight: a second click must not open a second camera and socket. */
  const starting = useRef(false);
  const [booting, setBooting] = useState(false);
  const [partnerTyping, setPartnerTyping] = useState(false);
  const [floats, setFloats] = useState<Array<{ id: number; emoji: string; mine: boolean }>>([]);
  const sounds = useSyncExternalStore(subscribeSounds, soundsOn, () => true);
  const soundsRef = useRef(true);
  useEffect(() => {
    soundsRef.current = sounds;
  }, [sounds]);
  const typingSent = useRef(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const partnerTypingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const floatId = useRef(0);

  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const reportDialog = useRef<HTMLDialogElement>(null);
  /** The call a Block, Like or Next is about (the server's opaque reference; none from an old one). */
  const callRef = useRef<string | undefined>(undefined);
  /** The references this connection was given (an answer naming one of them is about that call). */
  const seenRefs = useRef(new Set<string>());
  const isEarlier = useCallback(
    (ref: string | undefined) => !!ref && ref !== callRef.current && seenRefs.current.has(ref),
    [],
  );
  /** The call the open report dialog is about: kept from the moment it was opened. */
  const reportRef = useRef<string | undefined>(undefined);
  /** The person has changed since the dialog was opened: it says so. */
  const [reportElsewhere, setReportElsewhere] = useState(false);
  /** The report is sent and the dialog stays until the server answers: nothing is lost silently. */
  const reportPending = useRef(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<NoticeKey | null>(null);
  const reportForm = useRef<HTMLFormElement>(null);
  const closeReport = useCallback(() => {
    reportPending.current = false;
    setReportBusy(false);
    setReportError(null);
    reportDialog.current?.close();
    reportForm.current?.reset();
  }, []);
  /** The answer is for the report waiting in the dialog (by reference; no one means no one). */
  const answersReport = useCallback(
    (ref: string | undefined) => reportPending.current && ref === reportRef.current,
    [],
  );
  const failReport = useCallback((key: NoticeKey) => {
    if (!reportPending.current) return;
    reportPending.current = false;
    setReportBusy(false);
    setReportError(key);
  }, []);
  const chatEnd = useRef<HTMLDivElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const peer = useRef<RTCPeerConnection | null>(null);
  /** The newest ICE set (the ticket's, then the server's `ice` messages): new connections use it. */
  const iceConfig = useRef<IceConfig>({ iceServers: [], iceTransportPolicy: 'all' });
  const getIce = useCallback(() => iceConfig.current, []);
  /** The remote stream, for the "Video paused" overlay. */
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const remotePaused = useRemoteVideoPaused(remoteStream);
  const { lost: mediaLost, retry: retryMedia } = useLocalMediaRecovery({
    stream: () => stream.current,
    senders: () => peer.current?.getSenders() ?? [],
    enabled: (kind) => (kind === 'video' ? camOnRef.current : micOnRef.current),
    hold: () => switchingRef.current,
    // Safari keeps showing the dead track until the element gets the stream again.
    onRecovered: (kind) => {
      if (kind !== 'video') return;
      for (const element of [localVideo.current, previewVideo.current]) {
        if (!element?.srcObject) continue;
        const shown = element.srcObject;
        element.srcObject = null;
        element.srcObject = shown;
      }
    },
    active: hasCamera && phase !== 'group',
  });
  const pendingCandidates = useRef<RTCIceCandidateInit[]>([]);
  const closingOnPurpose = useRef(false);
  const lineId = useRef(0);
  /** Gives up on a call that doesn't connect (see CALL_TIMEOUT_MS). */
  const callTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Schedules a one-shot ICE restart after transient disconnect or glare delay. */
  const iceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerInitiator = useRef(false);
  const iceRestarts = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttempt = useRef(0);
  /** The person pressed Stop: a reconnection doesn't start searching again by itself. */
  const paused = useRef(false);
  const connectRef = useRef<() => Promise<void>>(async () => undefined);
  /** A contact to call once the socket is ready (from the contacts page), used once. */
  const pendingCall = useRef(callContactId);
  /** A contact to invite to a new group once the socket is ready, used once. */
  const pendingGroup = useRef(groupContactId);
  const ringingRef = useRef<Ringing | null>(null);
  const setRing = useCallback((ring: Ringing | null) => {
    ringingRef.current = ring;
    setRinging(ring);
  }, []);

  const send = useCallback((message: object): boolean => {
    if (socket.current?.readyState !== WebSocket.OPEN) return false;
    socket.current.send(JSON.stringify(message));
    return true;
  }, []);

  /** An emoji floats up over the partner's video for a moment. */
  const float = useCallback((emoji: string, mine: boolean) => {
    floatId.current += 1;
    const id = floatId.current;
    setFloats((items) => [...items.slice(-5), { id, emoji, mine }]);
    setTimeout(() => setFloats((items) => items.filter((item) => item.id !== id)), FLOAT_MS);
  }, []);

  /** Something arrived from the partner: a soft tone and, in a hidden tab, the title flashes. */
  const notify = useCallback((title: string) => {
    if (soundsRef.current) tick();
    flashTitle(title);
  }, []);

  const stopTyping = useCallback(() => {
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = null;
    if (!typingSent.current) return;
    typingSent.current = false;
    if (socket.current?.readyState === WebSocket.OPEN) {
      socket.current.send(JSON.stringify({ type: 'typing', on: false }));
    }
  }, []);

  const closePeer = useCallback(() => {
    // Ended here while the socket was down: the server still keeps it, and is told on return.
    if (kept.current) abandoned.current = true;
    resumeToken.current = null;
    setPartnerAway(false);
    restartIceNow.current = null;
    armIceGiveUp.current = null;
    iceRestartPending.current = false;
    resuming.current = false;
    if (kept.current) {
      kept.current = false;
      setHeld(false);
    }
    typingSent.current = false;
    if (typingTimer.current) clearTimeout(typingTimer.current);
    if (partnerTypingTimer.current) clearTimeout(partnerTypingTimer.current);
    setPartnerTyping(false);
    pendingCandidates.current = [];
    if (callTimer.current) clearTimeout(callTimer.current);
    callTimer.current = null;
    if (iceTimer.current) clearTimeout(iceTimer.current);
    iceTimer.current = null;
    iceRestarts.current = 0;
    setRemoteStream(null);
    setPartner(null);
    if (peer.current) {
      peer.current.ontrack = null;
      peer.current.onicecandidate = null;
      peer.current.onconnectionstatechange = null;
      peer.current.close();
      peer.current = null;
    }
    if (remoteVideo.current) remoteVideo.current.srcObject = null;
  }, [setPartnerAway]);

  /** Turns the camera and microphone off and forgets them: the room goes back to its start panel. */
  const releaseMedia = useCallback(() => {
    for (const track of stream.current?.getTracks() ?? []) track.stop();
    stream.current = null;
    if (localVideo.current) localVideo.current.srcObject = null;
    if (previewVideo.current) previewVideo.current.srcObject = null;
    setHasCamera(false);
    setTestingDevices(false);
    setMicLevel(0);
    setCanSwitch(false);
    setSwitching(false);
    setMicOn(true);
    micOnRef.current = true;
    setCamOn(true);
    camOnRef.current = true;
    setFacing('user');
    setImmersive(false);
    setLiked(false);
    setHadPartner(false);
    setChat([]);
    setCanWiden(false);
    setWeak(false);
    // Nobody can answer a call or an invitation any more, and nobody is calling.
    setRing(null);
    showInvite(null);
    enterGroup(null);
  }, [enterGroup, setRing, setSwitching, showInvite]);

  // --- Block and report: the room mirrors what the server did at the press --------------------
  /** Presses waiting for their answer, by kind and reference. */
  const presses = useRef(new Map<string, Press>());
  /** Taken out of the call or group at the press, waiting for the answer about that reference. */
  const saving = useRef<{
    ref: string;
    wasPaused: boolean;
    group: boolean;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  /** Failed presses that can be sent again, each with its own reference. */
  /** The server names calls by reference: an answer without one is not about a press. */
  const serverRefs = useRef(false);
  /** A block or report is being written: the screen says so instead of "you stopped". */
  const [isSaving, setIsSaving] = useState(false);
  const [retries, setRetries] = useState<Press[]>([]);
  const retriesRef = useRef<Press[]>([]);
  const setRetryList = useCallback((list: Press[]) => {
    retriesRef.current = list;
    setRetries(list);
  }, []);
  /** What could not be confirmed (the connection or the room went): said, never silent. */
  const [unconfirmed, setUnconfirmed] = useState<Press[] | null>(null);
  const leaveSaving = useCallback(() => {
    if (saving.current) clearTimeout(saving.current.timer);
    saving.current = null;
    setIsSaving(false);
  }, []);
  const addRetry = useCallback(
    (item: Press) => {
      setRetryList([
        ...retriesRef.current.filter(
          (other) => !(other.kind === item.kind && other.ref === item.ref),
        ),
        item,
      ]);
      // The server keeps the reference for this long: after it, there is nothing to send again.
      setTimeout(
        () =>
          setRetryList(
            retriesRef.current.filter((other) => !(other.ref === item.ref && other.at === item.at)),
          ),
        RETRY_MS,
      );
    },
    [setRetryList],
  );
  /** The retries of a reference that is gone. */
  const dropRetries = useCallback(
    (ref: string) => setRetryList(retriesRef.current.filter((r) => r.ref !== ref)),
    [setRetryList],
  );
  /** The kinds of press that were answered for good. */
  const done = useCallback(
    (kinds: Array<'block' | 'report'>, ref: string) => {
      for (const kind of kinds) presses.current.delete(`${kind}:${ref}`);
      setRetryList(retriesRef.current.filter((r) => !(r.ref === ref && kinds.includes(r.kind))));
    },
    [setRetryList],
  );
  /** A press that failed: kept, with its reference, to be sent again. */
  const retryFor = useCallback(
    (kind: 'block' | 'report', ref: string) => {
      const key = `${kind}:${ref}`;
      const known = presses.current.get(key);
      presses.current.delete(key);
      // A report cannot be sent again without its reason: the notice says it was not saved.
      if (kind === 'report' && !known?.reason) return;
      addRetry(known ?? { kind, ref, group: false, at: Date.now() });
    },
    [addRetry],
  );
  const enterSaving = useCallback(
    (ref: string, group: boolean) => {
      leaveSaving();
      closePeer();
      setChat([]);
      if (group) enterGroup(null);
      setPhase('stopped');
      const timer = setTimeout(() => {
        if (saving.current?.ref !== ref) return;
        // No answer: what is not confirmed can be sent again (the server still knows the call).
        leaveSaving();
        paused.current = true;
        failReport('reportTimeout');
        for (const [key, press] of presses.current) {
          if (press.ref !== ref) continue;
          presses.current.delete(key);
          addRetry(press);
        }
        setPhase('stopped');
        setNotice({ key: 'saveUnconfirmed', tone: 'error' });
      }, SAVING_TIMEOUT_MS);
      saving.current = { ref, wasPaused: paused.current, group, timer };
      setIsSaving(true);
    },
    [addRetry, closePeer, enterGroup, failReport, leaveSaving],
  );
  /**
   * Sends a block or report. When it is about the call or group on screen, the person goes out of
   * it here at once (as the server does at the press) and waits for the answer apart. False when
   * the socket is closed: then nothing was sent and nothing changed.
   */
  const press = useCallback(
    (
      message: object,
      kind: 'block' | 'report',
      ref: string,
      current: boolean,
      group: boolean,
      payload?: { reason: string; details?: string },
    ) => {
      if (!send(message)) return false;
      presses.current.set(`${kind}:${ref}`, { kind, ref, group, at: Date.now(), ...payload });
      if (current) enterSaving(ref, group);
      return true;
    },
    [enterSaving, send],
  );

  /** The connection is over for good (replaced, suspended, a ticket refused, retries used up). */
  const shutdown = useCallback(
    (finalPhase: Phase) => {
      closingOnPurpose.current = true;
      // A report waiting for its answer is lost with the room: say so.
      const reportWasWaiting = reportPending.current && finalPhase === 'closed';
      if (reportWasWaiting) {
        reportPending.current = false;
        setReportBusy(false);
      }
      if (finalPhase === 'closed') {
        const open = [...presses.current.values()];
        presses.current.clear();
        leaveSaving();
        if (open.length || reportWasWaiting) setUnconfirmed(open);
      }
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      closePeer();
      socket.current?.close();
      socket.current = null;
      if (finalPhase === 'closed') releaseMedia();
      setPhase(finalPhase);
    },
    [closePeer, leaveSaving, releaseMedia],
  );

  const flushCandidates = useCallback(async (connection: RTCPeerConnection) => {
    const queued = pendingCandidates.current;
    pendingCandidates.current = [];
    for (const candidate of queued) {
      await connection.addIceCandidate(candidate).catch(() => undefined);
    }
  }, []);

  /** Leaves the current call (or the wait) and looks for someone else. */
  const next = useCallback(() => {
    paused.current = false;
    leaveSaving();
    closePeer();
    setChat([]);
    setPhase('searching');
    send(withRef({ type: 'next' }, callRef.current));
  }, [closePeer, leaveSaving, send]);

  /** Media that failed while nothing could be negotiated: only the one who made the offer retries. */
  const retryIceIfPending = useCallback(() => {
    if (!iceRestartPending.current) return;
    // Nobody can be reached yet (our socket is down, or the partner is still away): the restart
    // stays pending until `resumed` without `partnerAway`, or `partner-back`.
    if (kept.current || partnerAwayRef.current) return;
    iceRestartPending.current = false;
    // Only the initiator offers. The other side waits for that offer, with its own limit, so a
    // call that nobody restarts still ends instead of hanging.
    if (peerInitiator.current) restartIceNow.current?.();
    else armIceGiveUp.current?.();
  }, []);

  const startPeer = useCallback(
    async (initiator: boolean) => {
      closePeer();
      // The newest credentials, only for a NEW connection: a live one is never reconfigured.
      const connection = new RTCPeerConnection(rtcConfiguration(iceConfig.current));
      peer.current = connection;
      peerInitiator.current = initiator;
      iceRestarts.current = 0;
      for (const track of stream.current?.getTracks() ?? []) {
        connection.addTrack(track, stream.current as MediaStream);
      }
      connection.ontrack = (event) => {
        if (remoteVideo.current && event.streams[0]) {
          remoteVideo.current.srcObject = event.streams[0];
          setRemoteStream(event.streams[0]);
        }
      };
      connection.onicecandidate = (event) => {
        if (event.candidate)
          send({ type: 'signal', data: { candidate: event.candidate.toJSON() } });
      };
      // No direct path and no relay, or nothing after a while: on to the next person.
      const giveUp = () => {
        if (peer.current !== connection) return;
        // No signaling to renegotiate over (our socket is down, or the partner's): the call is
        // kept, and the initiator tries ICE again as soon as the call is back (`resumed` or
        // `partner-back`). If it never is, the server's 30 seconds end it.
        if (kept.current || partnerAwayRef.current) {
          iceRestartPending.current = true;
          return;
        }
        setNotice({ key: 'callFailed', tone: 'info' });
        next();
      };
      const attemptIceRestart = async () => {
        if (peer.current !== connection) return;
        // Never two restart offers: only the initiator makes one.
        if (!initiator) return;
        if (kept.current || partnerAwayRef.current) {
          iceRestartPending.current = true;
          return;
        }
        iceRestarts.current += 1;
        setWeak(true);
        if (callTimer.current) clearTimeout(callTimer.current);
        callTimer.current = setTimeout(giveUp, ICE_RESTART_TIMEOUT_MS);
        try {
          if (typeof connection.restartIce === 'function') connection.restartIce();
          // From `have-local-offer` too (the first offer was lost with the signaling): a new
          // restart offer replaces it. Never over an offer of the other side.
          if (connection.signalingState === 'have-remote-offer') return;
          const offer = await connection.createOffer({ iceRestart: true });
          if (peer.current !== connection) return;
          await connection.setLocalDescription(offer);
          if (peer.current !== connection || !connection.localDescription) return;
          void applySenderCaps(connection, callCaps());
          send({
            type: 'signal',
            data: { sdp: { type: 'offer', sdp: connection.localDescription.sdp ?? '' } },
          });
        } catch {
          giveUp();
        }
      };
      callTimer.current = setTimeout(giveUp, CALL_TIMEOUT_MS);
      restartIceNow.current = () => void attemptIceRestart();
      armIceGiveUp.current = () => {
        if (peer.current !== connection) return;
        if (callTimer.current) clearTimeout(callTimer.current);
        callTimer.current = setTimeout(giveUp, ICE_RESTART_TIMEOUT_MS + ICE_RESTART_WAIT_MARGIN_MS);
      };
      connection.onconnectionstatechange = () => {
        if (peer.current !== connection) return;
        const action = decideIceRecovery(
          connection.connectionState,
          iceRestarts.current,
          initiator,
        );
        if (action.kind === 'connected') {
          if (callTimer.current) clearTimeout(callTimer.current);
          callTimer.current = null;
          if (iceTimer.current) clearTimeout(iceTimer.current);
          iceTimer.current = null;
          setWeak(false);
          setPhase('connected');
        } else if (action.kind === 'restart') {
          if (iceTimer.current) clearTimeout(iceTimer.current);
          if (action.delayMs === 0) {
            void attemptIceRestart();
          } else {
            iceTimer.current = setTimeout(() => {
              iceTimer.current = null;
              if (peer.current === connection && connection.connectionState !== 'connected') {
                void attemptIceRestart();
              }
            }, action.delayMs);
          }
        } else if (action.kind === 'wait') {
          if (iceTimer.current) clearTimeout(iceTimer.current);
          iceTimer.current = setTimeout(() => {
            iceTimer.current = null;
            if (peer.current === connection && connection.connectionState !== 'connected') {
              giveUp();
            }
          }, action.delayMs);
        } else if (action.kind === 'give-up') {
          giveUp();
        }
      };
      if (initiator) {
        const offer = await connection.createOffer();
        await connection.setLocalDescription(offer);
        void applySenderCaps(connection, callCaps());
        send({ type: 'signal', data: { sdp: { type: 'offer', sdp: offer.sdp ?? '' } } });
      }
    },
    [closePeer, next, send],
  );

  const onSignal = useCallback(
    async (data: SignalData) => {
      const connection = peer.current;
      if (!connection) return;
      if ('sdp' in data) {
        if (data.sdp.type === 'offer' && connection.signalingState !== 'stable') {
          if (peerInitiator.current) return;
          await connection.setLocalDescription({ type: 'rollback' }).catch(() => undefined);
        }
        await connection.setRemoteDescription(data.sdp);
        // Firefox reports no encodings before the answer: the caps go on again now.
        if (data.sdp.type === 'answer') void applySenderCaps(connection, callCaps());
        if (data.sdp.type === 'offer') {
          const answer = await connection.createAnswer();
          await connection.setLocalDescription(answer);
          void applySenderCaps(connection, callCaps());
          send({ type: 'signal', data: { sdp: { type: 'answer', sdp: answer.sdp ?? '' } } });
        }
        await flushCandidates(connection);
      } else if (connection.remoteDescription) {
        await connection.addIceCandidate(data.candidate).catch(() => undefined);
      } else {
        pendingCandidates.current.push(data.candidate);
      }
    },
    [flushCandidates, send],
  );

  const searchAgain = useCallback(() => {
    closePeer();
    setChat([]);
    setPhase('searching');
    send({ type: 'join' });
  }, [closePeer, send]);

  /**
   * The one place where the room starts a search by itself (after an answer, a partner leaving, a
   * reconnection). It does so only when nothing else is going on: no ring, no invitation shown,
   * no call, no group, and the person has not stopped. Otherwise it stays as it is, and what is
   * ringing stays alive on both sides. `callOver`: the call in the peer is the one that ended.
   */
  const searchWhenIdle = useCallback(
    (callOver = false) => {
      const busy =
        ringingRef.current !== null ||
        groupInviteRef.current !== null ||
        groupRef.current !== null ||
        paused.current ||
        (!callOver && peer.current !== null);
      if (busy) {
        if (callOver) {
          closePeer();
          setChat([]);
          if (!ringingRef.current) setPhase('stopped');
        }
        return false;
      }
      searchAgain();
      return true;
    },
    [closePeer, searchAgain],
  );

  const onMessage = useCallback(
    (message: ServerMessage) => {
      switch (message.type) {
        case 'ready':
          serverRefs.current = message.refs === true;
          restart.current.reset();
          reconnectAttempt.current = 0;
          // A call kept through the loss: the new socket takes it back before anything else.
          if (kept.current && resumeToken.current) {
            setNotice({ key: 'reconnecting', tone: 'info' });
            resuming.current = true;
            send({ type: 'resume', token: resumeToken.current });
            return;
          }
          if (abandoned.current) {
            abandoned.current = false;
            // Stopped (or moved on) while the socket was down: the old call is ended on the server.
            if (paused.current) send({ type: 'leave' });
          }
          // A new connection knows no earlier call.
          callRef.current = undefined;
          // The open report keeps its reference: the new connection answers it "gone", it never
          // falls to whoever is met next. One without a reference cannot be sent after this.
          setReportElsewhere(true);
          failReport('reportConnection');
          reconnectAttempt.current = 0;
          setNotice(null);
          {
            // What was waiting for an answer when the connection went cannot be confirmed, and
            // the new connection knows none of its references: stopped, said, nothing to retry.
            const lost = [...presses.current.values(), ...retriesRef.current];
            const waiting = saving.current !== null;
            presses.current.clear();
            setRetryList([]);
            leaveSaving();
            if (lost.length || waiting) {
              paused.current = true;
              setUnconfirmed(lost);
            }
          }
          if (pendingGroup.current) {
            send({ type: 'group-invite', contactId: pendingGroup.current });
            pendingGroup.current = undefined;
            window.history.replaceState(null, '', window.location.pathname);
            paused.current = true;
            setPhase('stopped');
            return;
          }
          if (pendingCall.current) {
            send({ type: 'call', contactId: pendingCall.current });
            pendingCall.current = undefined;
            window.history.replaceState(null, '', window.location.pathname);
            setPhase('calling');
            return;
          }
          if (!searchWhenIdle()) setPhase('stopped');
          return;
        case 'waiting':
          setPhase('searching');
          setOthersWaiting(message.others);
          setFilters({ filtered: message.filtered, widened: message.widened });
          return;
        case 'matched':
          leaveSaving();
          callRef.current = message.ref;
          if (message.ref) {
            seenRefs.current.add(message.ref);
            if (seenRefs.current.size > 20)
              seenRefs.current.delete(seenRefs.current.values().next().value as string);
          }
          setReportElsewhere(true);
          buzz(120);
          setWeak(false);
          setRing(null);
          setLiked(false);
          setOthersWaiting(0);
          setCanWiden(false);
          // One system line opens each conversation, as the partner's profile arrives with the
          // match. `resumed` never comes here, so a dropped socket adds no second line.
          lineId.current += 1;
          setChat([
            {
              id: lineId.current,
              from: 'system',
              text: '',
              connected: {
                nickname: message.partner?.nickname ?? null,
                country: message.partner?.connectedCountry ?? null,
              },
            },
          ]);
          setNotice(null);
          setHadPartner(true);
          setPhase('connecting');
          void startPeer(message.initiator).then(() => setPartner(message.partner ?? null));
          // After `startPeer` (which closes any earlier call, and forgets its token).
          resumeToken.current = message.resume ?? null;
          chime();
          flashTitle(t('matchedTitle'));
          return;
        case 'signal':
          void onSignal(message.data).catch(() => undefined);
          return;
        case 'chat': {
          lineId.current += 1;
          const id = lineId.current;
          setChat((lines) => [...lines, { id, from: 'them', text: message.text }]);
          if (translationRef.current.on) {
            void translationRef.current.translate(message.text).then((translated) => {
              if (translated)
                setChat((lines) =>
                  lines.map((line) => (line.id === id ? { ...line, translated } : line)),
                );
            });
          }
          if (partnerTypingTimer.current) clearTimeout(partnerTypingTimer.current);
          setPartnerTyping(false);
          notify(t('messageTitle'));
          return;
        }
        case 'typing':
          if (partnerTypingTimer.current) clearTimeout(partnerTypingTimer.current);
          setPartnerTyping(message.on);
          if (message.on) {
            partnerTypingTimer.current = setTimeout(() => setPartnerTyping(false), TYPING_SHOWN_MS);
          }
          return;
        case 'react':
          lineId.current += 1;
          setChat((lines) => [
            ...lines,
            { id: lineId.current, from: 'them', text: message.emoji, reaction: true },
          ]);
          float(message.emoji, false);
          notify(t('messageTitle'));
          return;
        case 'resume-token':
          if (peer.current || groupRef.current) resumeToken.current = message.token;
          return;
        case 'ice':
          // Only a NEW connection uses these; a call in progress is never reconfigured.
          iceConfig.current = normalizeIce(message.iceServers, message.iceTransportPolicy);
          return;
        case 'resumed':
          resuming.current = false;
          hold(false);
          resumeToken.current = message.resume;
          if (message.ref) {
            callRef.current = message.ref;
            seenRefs.current.add(message.ref);
          }
          setNotice(null);
          if (message.partnerAway) {
            // Taken back, but the partner is still away: nothing is restarted and a pending
            // restart waits for `partner-back`.
            setPartnerAway(true);
            setNotice({ key: 'partnerReconnecting', tone: 'info' });
            return;
          }
          // The server pairs us again: whoever we waited for is back.
          setPartnerAway(false);
          retryIceIfPending();
          return;
        case 'resume-gone':
          // Nothing to take back: the call is over, as if the partner had left.
          resuming.current = false;
          abandoned.current = false;
          if (groupRef.current) {
            hold(false);
            enterGroup(null);
            paused.current = true;
            setPhase('stopped');
            setNotice({ key: 'groupLeft', tone: 'info' });
            return;
          }
          closePeer();
          setNotice({ key: 'partnerLeft', tone: 'info' });
          searchWhenIdle(true);
          return;
        case 'partner-reconnecting':
          setNotice({ key: 'partnerReconnecting', tone: 'info' });
          setPartnerAway(true);
          return;
        case 'partner-back':
          setNotice((current) => (current?.key === 'partnerReconnecting' ? null : current));
          setPartnerAway(false);
          retryIceIfPending();
          return;
        case 'group-reconnecting':
        case 'group-back':
          for (const listener of groupListeners.current) listener(message);
          return;
        case 'partner-left':
          // Taken out at the press already: the answer decides whether to search, not this.
          if (saving.current) return;
          setNotice({ key: 'partnerLeft', tone: 'info' });
          searchWhenIdle(true);
          return;
        case 'reported':
        case 'blocked': {
          if (message.type === 'reported' && answersReport(message.ref)) closeReport();
          // A server that names presses names the one it answers; one that does not is read as before.
          const ref = message.ref ?? (serverRefs.current ? undefined : saving.current?.ref);
          if (ref) {
            done(message.type === 'reported' ? ['report', 'block'] : ['block'], ref);
            const waiting = saving.current;
            // Not the press the room is waiting on (it moved on, or it is another one): said only.
            if (waiting?.ref !== ref) {
              setNotice({ key: message.type, tone: 'info' });
              return;
            }
            leaveSaving();
            if (waiting.group) {
              paused.current = true;
              setPhase('stopped');
              setNotice({
                key: message.type === 'reported' ? 'groupReported' : 'groupBlocked',
                tone: 'info',
              });
              return;
            }
            setNotice({ key: message.type, tone: 'info' });
            if (!waiting.wasPaused) searchWhenIdle();
            return;
          }
          if (serverRefs.current && saving.current) {
            // Not the answer to the press in wait (that one names it): said, nothing else.
            setNotice({ key: message.type, tone: 'info' });
            return;
          }
          // No reference: an older server, or the server itself took the person out (a block made
          // in another app, or an earlier press that ended the group they are in).
          if (groupRef.current) {
            // Reported or blocked from a group: out of it, and stopped.
            enterGroup(null);
            paused.current = true;
            setPhase('stopped');
            setNotice({
              key: message.type === 'reported' ? 'groupReported' : 'groupBlocked',
              tone: 'info',
            });
            return;
          }
          setNotice({ key: message.type, tone: 'info' });
          // Someone who pressed Stop (or whose call is over) stays stopped.
          searchWhenIdle(true);
          return;
        }
        case 'online':
          setOnlineCount(message.count);
          return;
        case 'group':
          leaveSaving();
          closePeer();
          setChat([]);
          setRing(null);
          showInvite(null);
          paused.current = true;
          setNotice(null);
          setGroupMedia({ stream: stream.current });
          enterGroup({ groupId: message.groupId, self: message.self, members: message.members });
          resumeToken.current = message.resume ?? null;
          setPhase('group');
          return;
        case 'group-joined':
          chime();
          for (const listener of groupListeners.current) listener(message);
          return;
        case 'group-chat':
          notify(t('messageTitle'));
          for (const listener of groupListeners.current) listener(message);
          return;
        case 'group-left':
        case 'group-signal':
        case 'group-contacts':
          for (const listener of groupListeners.current) listener(message);
          return;
        case 'group-invited':
          buzz([200, 100, 200]);
          showInvite({ groupId: message.groupId, from: message.from, size: message.size });
          chime();
          flashTitle(t('groupInvitedTitle'));
          return;
        case 'group-invite-ended': {
          if (groupInviteRef.current?.groupId === message.groupId) {
            // An invitation to me that went away (declining was my own doing).
            showInvite(null);
            if (message.reason === 'timeout' || message.reason === 'gone')
              setNotice({ key: 'groupInviteMissed', tone: 'info' });
            return;
          }
          setNotice({
            key: `groupInvite_${message.reason}`,
            tone: 'info',
            values: { name: message.nickname ?? t('stranger') },
          });
          return;
        }
        case 'liked':
          if (isEarlier(message.ref)) return;
          setLiked(true);
          setNotice({ key: 'liked', tone: 'info' });
          return;
        case 'mutual':
          setNotice(
            message.nickname
              ? { key: 'mutual', tone: 'info', values: { name: message.nickname } }
              : { key: 'mutualAnonymous', tone: 'info' },
          );
          chime();
          return;
        case 'calling':
          leaveSaving();
          setRing({ callId: message.callId, partner: message.partner, direction: 'out' });
          setPhase('calling');
          return;
        case 'incoming':
          buzz([200, 100, 200]);
          setRing({ callId: message.callId, partner: message.partner, direction: 'in' });
          chime();
          flashTitle(t('incomingRing'));
          return;
        case 'call-ended': {
          const ring = ringingRef.current;
          setRing(null);
          if (ring?.direction === 'in') {
            // Missed (they hung up or it rang out); declining was our own doing.
            if (message.reason !== 'declined') setNotice({ key: 'callMissed', tone: 'info' });
            return;
          }
          // Nothing was ringing here: an ending that is not about a ring is not ours to show.
          if (message.reason === 'cancelled' && !ring) return;
          // The contact moved on (searching, calling someone): this call is over for the caller too.
          setNotice({
            key:
              message.reason === 'cancelled' ? 'callUnavailable' : CALL_END_NOTICE[message.reason],
            tone: 'info',
          });
          paused.current = true;
          setPhase('stopped');
          return;
        }
        case 'suspended':
          setNotice({ key: 'suspended', tone: 'error' });
          shutdown('closed');
          return;
        case 'error': {
          const code = message.code;
          const failed =
            code === 'block-failed' || code === 'report-failed' || code === 'report-block-failed';
          const ref = message.ref ?? (failed ? saving.current?.ref : undefined);
          // An answer that names no press (a chat, a like) is nobody's here when the server
          // names the presses; an older server names none, and then it is read as before.
          const forPress = message.ref ? message.ref === saving.current?.ref : !serverRefs.current;
          const forDialog = message.ref ? message.ref === reportRef.current : !serverRefs.current;
          const dialogWaiting = reportPending.current && forDialog;
          if (dialogWaiting) {
            // Answers that name a call are for the report of that call; the others, for the wait.
            if (code === 'report-block-failed' || code === 'report-failed') {
              if (answersReport(message.ref)) closeReport();
            } else if (code === 'rate-limited') failReport('rateLimited');
            else if (code === 'target-gone') failReport('targetGone');
            else if (code === 'no-partner' || code === 'not-in-group') failReport('noPartner');
          }
          if (failed && ref) {
            // It could not be saved: kept with its own reference to be sent again.
            if (code === 'block-failed') retryFor('block', ref);
            else if (code === 'report-failed') retryFor('report', ref);
            else {
              done(['report'], ref);
              retryFor('block', ref);
            }
            if (saving.current?.ref === ref) {
              leaveSaving();
              paused.current = true;
              setPhase('stopped');
            }
            setNotice({
              key:
                code === 'block-failed'
                  ? 'blockFailed'
                  : code === 'report-failed'
                    ? 'reportFailed'
                    : 'reportBlockFailed',
              tone: 'error',
            });
            return;
          }
          const notProcessed =
            code === 'rate-limited' ||
            code === 'target-gone' ||
            code === 'no-partner' ||
            code === 'not-in-group';
          if (notProcessed && message.ref) {
            // The answer names a press: it is over whatever the room was doing meanwhile. A limit
            // can be tried again; a call that is gone cannot, and it is said.
            for (const [key, other] of presses.current) {
              if (other.ref !== message.ref) continue;
              presses.current.delete(key);
              if (code === 'rate-limited' && !(other.kind === 'report' && dialogWaiting)) {
                addRetry(other);
              }
            }
            if (code === 'target-gone') dropRetries(message.ref);
          }
          if (saving.current && forPress && notProcessed) {
            // The press was not processed, so the server still holds the person where they were:
            // say it plainly and keep the room and the server agreeing.
            const waiting = saving.current;
            leaveSaving();
            paused.current = true;
            setPhase('stopped');
            send({ type: waiting.group ? 'group-leave' : 'leave' });
            // An older server names no press: what was pressed is kept for a retry if it was a limit.
            if (!message.ref) {
              for (const [key, other] of presses.current) {
                if (other.ref !== waiting.ref) continue;
                presses.current.delete(key);
                if (code === 'rate-limited' && !(other.kind === 'report' && dialogWaiting)) {
                  addRetry(other);
                }
              }
            }
          }
          if (code === 'replaced') {
            setNotice({ key: 'replaced', tone: 'error' });
            shutdown('closed');
          } else if (code === 'rate-limited') {
            setNotice({ key: 'rateLimited', tone: 'error' });
          } else if (failed) {
            // No reference (an older server): the call and the group end here, as they always did.
            send({ type: groupRef.current ? 'group-leave' : 'leave' });
            enterGroup(null);
            setRing(null);
            closePeer();
            setChat([]);
            setHadPartner(true);
            paused.current = true;
            setPhase('stopped');
            setNotice({
              key:
                code === 'block-failed'
                  ? 'blockFailed'
                  : code === 'report-failed'
                    ? 'reportFailed'
                    : 'reportBlockFailed',
              tone: 'error',
            });
          } else if (message.code === 'target-gone') {
            setNotice({ key: 'targetGone', tone: 'info' });
          } else if (message.code === 'no-partner') {
            setNotice({ key: 'noPartner', tone: 'info' });
          } else if (message.code === 'not-contact') {
            setRing(null);
            setNotice({ key: 'notContact', tone: 'info' });
            paused.current = true;
            setPhase('stopped');
          } else if (message.code === 'invalid-ticket') {
            setNotice({ key: 'ticketError', tone: 'error' });
            shutdown('closed');
          }
          return;
        }
      }
    },
    [
      addRetry,
      dropRetries,
      searchWhenIdle,
      setRetryList,
      answersReport,
      closePeer,
      closeReport,
      done,
      isEarlier,
      enterGroup,
      failReport,
      leaveSaving,
      retryFor,
      float,
      hold,
      notify,
      onSignal,
      send,
      setRing,
      showInvite,
      shutdown,
      startPeer,
      retryIceIfPending,
      setPartnerAway,
      t,
    ],
  );

  const connect = useCallback(async () => {
    // A call that is kept stays on screen while the socket comes back.
    if (!kept.current) setPhase('starting');
    // Lost (network change, server restart): back by itself, waiting longer each time.
    const retryLater = () => {
      let delay: number | null | undefined;
      if (restart.current.active) {
        // A deploy: its own schedule for 3 minutes, not counted against the limit below.
        delay = restart.current.next();
        if (delay === null) {
          setNotice({ key: 'connectionLost', tone: 'error' });
          shutdown('closed');
          return;
        }
      } else {
        if (reconnectAttempt.current >= RECONNECT_ATTEMPTS) {
          setNotice({ key: 'connectionLost', tone: 'error' });
          shutdown('closed');
          return;
        }
        delay =
          RECONNECT_DELAYS_MS[Math.min(reconnectAttempt.current, RECONNECT_DELAYS_MS.length - 1)];
        reconnectAttempt.current += 1;
      }
      setNotice({ key: 'reconnecting', tone: 'info' });
      // A call that is kept stays on screen: only a call that ended goes back to the start panel.
      if (!kept.current) setPhase('starting');
      reconnectTimer.current = setTimeout(() => void connectRef.current(), delay);
    };

    // Offline, the action itself can fail: that is a ticket error like any other (retried).
    const result = await getTicketAction().catch(() => ({
      ok: false as const,
      reason: 'error' as const,
    }));
    // Left the room, or the camera was released meanwhile (closed): no socket for nobody.
    if (!mounted.current || !stream.current) return;
    if (!result.ok) {
      if (result.reason === 'error' && (reconnectAttempt.current > 0 || restart.current.active)) {
        retryLater();
        return;
      }
      setNotice({
        key:
          result.reason === 'suspended'
            ? 'suspended'
            : result.reason === 'unavailable'
              ? 'unavailable'
              : 'ticketError',
        tone: 'error',
      });
      shutdown('closed');
      if (result.reason === 'signed-out' || result.reason === 'suspended') {
        // The page shows the sign-in, or the suspension and the appeal form.
        window.location.reload();
      }
      return;
    }
    if (reconnectAttempt.current === 0 && !restart.current.active && !kept.current) setNotice(null);
    iceConfig.current = normalizeIce(result.ticket.iceServers, result.ticket.iceTransportPolicy);
    closingOnPurpose.current = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      retryLater();
      return;
    }
    socket.current = ws;
    const handshake = { ready: false };
    const lost = (code?: number) => {
      if (socket.current !== ws) return;
      socket.current = null;
      clearTimeout(readyTimer);
      failReport('reportConnection');
      if (isServiceRestart(code)) restart.current.begin();
      // A call or a group that the server keeps for 30 seconds stays on screen with its media: the
      // new socket takes it back (`resume`). Anything else ends with the socket, as it always did.
      const keep =
        !closingOnPurpose.current &&
        resumeToken.current !== null &&
        (peer.current !== null || groupRef.current !== null) &&
        keepsCallOnClose(code);
      if (keep) {
        hold(true);
        resuming.current = false;
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingSent.current = false;
      } else {
        closePeer();
        // A group call ends with the socket: back stopped after reconnecting.
        if (groupRef.current) {
          enterGroup(null);
          paused.current = true;
        }
      }
      showInvite(null);
      // A ring cannot be answered after the connection that had it: the new one knows nothing of it.
      // Who was calling stays stopped, as when the call ends: the reconnection searches for nobody.
      if (ringingRef.current?.direction === 'out') paused.current = true;
      setRing(null);
      if (!closingOnPurpose.current) retryLater();
    };
    // A socket the browser blocks (a policy, a proxy) may never open nor close: give it 10 s.
    const readyTimer = setTimeout(() => {
      if (handshake.ready) return;
      ws.close();
      lost();
    }, 10_000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', ticket: result.ticket.ticket }));
    ws.onmessage = (event) => {
      try {
        // A socket that was replaced or dropped can still talk: only the current one counts.
        if (socket.current !== ws) return;
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.type === 'ready') {
          handshake.ready = true;
          clearTimeout(readyTimer);
        }
        onMessage(message);
      } catch {
        // Ignore anything that isn't one of our messages.
      }
    };
    ws.onclose = (event?: CloseEvent) => lost(event?.code);
  }, [
    closePeer,
    enterGroup,
    failReport,
    hold,
    getTicketAction,
    onMessage,
    setRing,
    shutdown,
    showInvite,
    wsUrl,
  ]);

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  const refreshDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (!mounted.current) return;
      const cams = devices.filter((device) => device.kind === 'videoinput');
      const mics = devices.filter((device) => device.kind === 'audioinput');
      setVideoDevices(cams);
      setAudioDevices(mics);
      setCanSwitch(cams.length > 1);
      const activeCam = stream.current?.getVideoTracks()[0]?.getSettings?.().deviceId ?? '';
      const activeMic = stream.current?.getAudioTracks()[0]?.getSettings?.().deviceId ?? '';
      if (activeCam) setSelectedVideoId(activeCam);
      if (activeMic) setSelectedAudioId(activeMic);
    } catch {
      setCanSwitch(false);
    }
  }, []);

  const startDeviceTest = useCallback(async () => {
    if (starting.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setNotice({ key: 'unsupported', tone: 'error' });
      return;
    }
    starting.current = true;
    setBooting(true);
    try {
      let media = stream.current;
      if (!media) {
        media = await navigator.mediaDevices.getUserMedia({
          video: selectedVideoId
            ? { ...VIDEO_CONSTRAINTS, deviceId: { ideal: selectedVideoId } }
            : VIDEO_CONSTRAINTS,
          audio: selectedAudioId ? { deviceId: { ideal: selectedAudioId } } : true,
        });
        if (!mounted.current) {
          for (const track of media.getTracks()) track.stop();
          return;
        }
        stream.current = media;
      }
      setNotice(null);
      setTestingDevices(true);
      await refreshDevices();
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      setNotice({
        key:
          name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'cameraMissing'
            : 'cameraDenied',
        tone: 'error',
      });
    } finally {
      starting.current = false;
      if (mounted.current) setBooting(false);
    }
  }, [refreshDevices, selectedAudioId, selectedVideoId]);

  const closeDeviceTest = useCallback(() => {
    setTestingDevices(false);
    setMicLevel(0);
    if (!hasCamera && stream.current) {
      for (const track of stream.current.getTracks()) track.stop();
      stream.current = null;
      if (previewVideo.current) previewVideo.current.srcObject = null;
    }
  }, [hasCamera]);

  const begin = useCallback(async () => {
    reconnectAttempt.current = 0;
    try {
      let media = stream.current;
      if (!media) {
        media = await navigator.mediaDevices.getUserMedia({
          video: selectedVideoId
            ? { ...VIDEO_CONSTRAINTS, deviceId: { ideal: selectedVideoId } }
            : VIDEO_CONSTRAINTS,
          audio: selectedAudioId ? { deviceId: { ideal: selectedAudioId } } : true,
        });
        // The room was left while the browser asked: nothing may keep the camera.
        if (!mounted.current) {
          for (const track of media.getTracks()) track.stop();
          return;
        }
        stream.current = media;
      }
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      setNotice({
        key:
          name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'cameraMissing'
            : 'cameraDenied',
        tone: 'error',
      });
      return;
    }
    setTestingDevices(false);
    setMicLevel(0);
    if (localVideo.current) localVideo.current.srcObject = stream.current;
    setHasCamera(true);
    // The start panel goes now, not after the device list: one click starts it.
    setPhase('starting');
    await refreshDevices();
    if (!mounted.current || !stream.current) return;
    await connect();
  }, [connect, refreshDevices, selectedAudioId, selectedVideoId]);

  const start = useCallback(async () => {
    if (starting.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      setNotice({ key: 'unsupported', tone: 'error' });
      return;
    }
    starting.current = true;
    setBooting(true);
    try {
      await begin();
    } finally {
      starting.current = false;
      if (mounted.current) setBooting(false);
    }
  }, [begin]);

  // Keep camera and microphone pickers fresh when devices are plugged in or unplugged.
  useEffect(() => {
    if (!hasCamera && !testingDevices) return;
    const devices = navigator.mediaDevices;
    if (!devices?.addEventListener) return;
    const onChange = () => void refreshDevices();
    devices.addEventListener('devicechange', onChange);
    return () => devices.removeEventListener('devicechange', onChange);
  }, [hasCamera, refreshDevices, testingDevices]);

  // Pre-call preview video and microphone level meter.
  useEffect(() => {
    if (!testingDevices || !stream.current) return;
    const current = stream.current;
    if (previewVideo.current) previewVideo.current.srcObject = current;
    const audioTracks = current.getAudioTracks();
    if (audioTracks.length === 0 || typeof AudioContext === 'undefined') return;
    let audio: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    try {
      audio = new AudioContext();
      const source = audio.createMediaStreamSource(new MediaStream(audioTracks));
      const analyser = audio.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      timer = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) {
          const delta = (value - 128) / 128;
          sum += delta * delta;
        }
        const rms = Math.sqrt(sum / samples.length);
        setMicLevel(Math.min(100, Math.round(rms * 260)));
      }, 120);
    } catch {
      // Browser blocked AudioContext or audio analysis: keep video preview working.
    }
    return () => {
      if (timer) clearInterval(timer);
      void audio?.close().catch(() => undefined);
      setMicLevel(0);
    };
  }, [selectedAudioId, testingDevices]);

  // Leaving the page hangs up and turns the camera off.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      closingOnPurpose.current = true;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      if (callTimer.current) clearTimeout(callTimer.current);
      if (iceTimer.current) clearTimeout(iceTimer.current);
      peer.current?.close();
      socket.current?.close();
      for (const track of stream.current?.getTracks() ?? []) track.stop();
    };
  }, []);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [chat, partnerTyping]);

  // Back from a group call: the own video element is a new one.
  useEffect(() => {
    if (phase !== 'group' && localVideo.current && stream.current) {
      if (localVideo.current.srcObject !== stream.current)
        localVideo.current.srcObject = stream.current;
    }
  }, [phase]);

  // Esc is "next" (unless the report dialog is open: there it closes the dialog).
  const online =
    phase === 'connecting' || phase === 'connected' || phase === 'searching' || phase === 'calling';
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || reportDialog.current?.open) return;
      // In the in-page full screen, Esc leaves it (the browser's own full screen does that itself).
      if (immersive) {
        setImmersive(false);
        return;
      }
      if (!online) return;
      setNotice(null);
      next();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [immersive, next, online]);

  // Leaving the browser's full screen (its own gesture or Esc) leaves ours too.
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setImmersive(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // The screen stays on during a call (Wake Lock, where supported).
  const inCallNow = phase === 'connecting' || phase === 'connected';
  useEffect(() => {
    if (!inCallNow || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock
        .request('screen')
        .then((sentinel) => {
          if (cancelled) void sentinel.release();
          else lock = sentinel;
        })
        .catch(() => undefined);
    };
    acquire();
    // The lock goes when the tab is hidden: take it again on coming back.
    document.addEventListener('visibilitychange', acquire);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => undefined);
    };
  }, [inCallNow]);

  // Connection quality during a call: two bad samples in a row show the badge, two good hide it.
  useEffect(() => {
    // The badge only shows while connected; each new call starts without it (see 'matched').
    if (phase !== 'connected') return;
    let previous: { lost: number; received: number } | null = null;
    let bad = 0;
    let good = 0;
    const timer = setInterval(() => {
      const connection = peer.current;
      if (!connection) return;
      void connection
        .getStats()
        .then((report) => {
          let rtt: number | undefined;
          let lost = 0;
          let received = 0;
          let fps: number | undefined;
          report.forEach((entry: RTCStats & Record<string, unknown>) => {
            if (entry.type === 'candidate-pair' && entry.state === 'succeeded' && entry.nominated) {
              rtt = entry.currentRoundTripTime as number | undefined;
            } else if (entry.type === 'inbound-rtp' && entry.kind === 'video') {
              lost = (entry.packetsLost as number | undefined) ?? 0;
              received = (entry.packetsReceived as number | undefined) ?? 0;
              fps = entry.framesPerSecond as number | undefined;
            }
          });
          const deltaLost = previous ? lost - previous.lost : 0;
          const deltaReceived = previous ? received - previous.received : 0;
          previous = { lost, received };
          const total = deltaLost + deltaReceived;
          const loss = total > 0 ? deltaLost / total : 0;
          const isBad =
            (rtt !== undefined && rtt > WEAK_RTT_S) ||
            loss > WEAK_LOSS ||
            (fps !== undefined && fps < WEAK_FPS);
          if (isBad) {
            bad += 1;
            good = 0;
            if (bad >= 2) setWeak(true);
          } else {
            good += 1;
            bad = 0;
            if (good >= 2) setWeak(false);
          }
        })
        .catch(() => undefined);
    }, QUALITY_EVERY_MS);
    return () => clearInterval(timer);
  }, [phase]);

  /** Front ↔ back camera; the call keeps going (the new track replaces the old one). */
  const switchCamera = async () => {
    const current = stream.current;
    if (!current || switching) return;
    const next = facing === 'user' ? 'environment' : 'user';
    const old = current.getVideoTracks()[0];
    setSwitching(true);
    // Many phones open one camera at a time: free the current one first.
    old?.stop();
    const open = (mode: 'user' | 'environment') =>
      navigator.mediaDevices
        .getUserMedia({ video: { ...VIDEO_CONSTRAINTS, facingMode: { ideal: mode } } })
        .then((fresh) => fresh.getVideoTracks()[0]);
    let track: MediaStreamTrack | undefined;
    let mode: 'user' | 'environment' = next;
    try {
      track = await open(next);
    } catch {
      mode = facing;
      track = await open(facing).catch(() => undefined);
    }
    // Released or left while the browser opened the camera: the new track has no owner.
    if (!mounted.current || stream.current !== current) {
      track?.stop();
      return;
    }
    if (old) current.removeTrack(old);
    if (track) {
      track.enabled = camOnRef.current;
      current.addTrack(track);
      const sender = peer.current?.getSenders().find((item) => item.track?.kind === 'video');
      await sender?.replaceTrack(track).catch(() => undefined);
      setFacing(mode);
    }
    if (localVideo.current) localVideo.current.srcObject = current;
    setSwitching(false);
    void refreshDevices();
  };

  /** Switches camera or microphone by deviceId (during pre-call preview or live call). */
  const selectDevice = async (
    kind: 'video' | 'audio',
    deviceId: string,
    options: { reopen?: boolean } = {},
  ) => {
    const current = stream.current;
    if (!current || (!deviceId && !options.reopen) || switching) return;
    setSwitching(true);
    const previousId = kind === 'video' ? selectedVideoId : selectedAudioId;
    const heldTracks = () =>
      kind === 'video' ? current.getVideoTracks() : current.getAudioTracks();
    const open = async (id: string) => {
      const constraint = id
        ? { ...(kind === 'video' ? VIDEO_CONSTRAINTS : {}), deviceId: { exact: id } }
        : kind === 'video'
          ? VIDEO_CONSTRAINTS
          : true;
      const fresh = await navigator.mediaDevices.getUserMedia(
        kind === 'video'
          ? { video: constraint, audio: false }
          : { audio: constraint, video: false },
      );
      const opened = kind === 'video' ? fresh.getVideoTracks()[0] : fresh.getAudioTracks()[0];
      if (!opened) {
        for (const item of fresh.getTracks()) item.stop();
        throw new Error('The device gave no track');
      }
      return opened;
    };
    try {
      // Phones that open one device at a time cannot start the new one while the old runs.
      const result = await switchTrack({
        open: () => open(deviceId),
        release: () => {
          for (const old of heldTracks()) old.stop();
        },
        restore: () => open(previousId),
      });
      if (!mounted.current || stream.current !== current) {
        result.track?.stop();
        return;
      }
      if (!result.track) {
        // The old device was stopped to free it and none came back: show it as off, so its button
        // opens it again, instead of a dead camera or microphone shown as on.
        if (result.released) setDeviceOn(kind, false);
        setNotice({ key: 'deviceSwitchFailed', tone: 'error' });
        return;
      }
      const track = result.track;
      track.enabled = kind === 'video' ? camOnRef.current : micOnRef.current;
      const sender = peer.current?.getSenders().find((item) => item.track?.kind === kind);
      await sender?.replaceTrack(track).catch(() => undefined);
      if (!mounted.current || stream.current !== current) {
        track.stop();
        return;
      }
      for (const old of heldTracks()) {
        current.removeTrack(old);
        old.stop();
      }
      current.addTrack(track);
      if (kind === 'video') {
        if (!result.restored) setSelectedVideoId(deviceId);
        if (localVideo.current) localVideo.current.srcObject = current;
        if (previewVideo.current) previewVideo.current.srcObject = current;
      } else if (!result.restored) {
        setSelectedAudioId(deviceId);
      }
      if (result.restored) setNotice({ key: 'deviceSwitchFailed', tone: 'error' });
    } finally {
      if (mounted.current) setSwitching(false);
    }
  };

  const toggleImmersive = () => {
    if (immersive) {
      setImmersive(false);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      return;
    }
    setImmersive(true);
    // The browser's full screen where there is one (not on iPhone): the page layout does the rest.
    void roomRef.current?.requestFullscreen?.().catch(() => undefined);
  };

  /** Block: about the call on screen when there is one, else about the last one (nobody moves). */
  const blockPressed = () => {
    const ref = callRef.current;
    if (!ref) {
      // A server that names calls cannot be asked to block "somebody".
      if (serverRefs.current) setNotice({ key: 'noPartner', tone: 'info' });
      else send({ type: 'block' });
      return;
    }
    const current = phase === 'connecting' || phase === 'connected';
    if (!press({ type: 'block', ref }, 'block', ref, current, false)) {
      setNotice({ key: 'blockNotSent', tone: 'error' });
    }
  };

  const likePressed = () => {
    if (!callRef.current && serverRefs.current) {
      setNotice({ key: 'noPartner', tone: 'info' });
      return;
    }
    send(withRef({ type: 'like' }, callRef.current));
  };

  /** Sends a failed block or report again, with the reference it had. */
  const retryPress = (item: Press) => {
    const message =
      item.kind === 'block'
        ? { type: 'block', ref: item.ref }
        : {
            type: 'report',
            ref: item.ref,
            reason: item.reason,
            ...(item.details ? { details: item.details } : {}),
          };
    if (!send(message)) {
      setNotice({ key: 'blockNotSent', tone: 'error' });
      return;
    }
    // It stays on screen until its answer comes: only a success or a gone call removes it.
    presses.current.set(`${item.kind}:${item.ref}`, { ...item, at: Date.now() });
  };

  /** A block or report from the group screen: out of the group at once, answered apart. */
  const groupPressed = (pressed: {
    kind: 'block' | 'report';
    memberId: string;
    reason?: string;
    details?: string;
  }) => {
    const report = pressed.kind === 'report';
    const sent = press(
      {
        type: report ? 'group-report' : 'group-block',
        memberId: pressed.memberId,
        ref: pressed.memberId,
        ...(report ? { reason: pressed.reason, details: pressed.details } : {}),
      },
      pressed.kind,
      pressed.memberId,
      true,
      true,
      report ? { reason: pressed.reason ?? 'OTHER', details: pressed.details } : undefined,
    );
    if (!sent && !report) setNotice({ key: 'blockNotSent', tone: 'error' });
    return sent;
  };

  const answer = (accept: boolean) => {
    if (!ringing) return;
    if (accept) leaveSaving();
    send({ type: 'answer', callId: ringing.callId, accept });
    setRing(null);
    if (accept) {
      paused.current = false;
      closePeer();
      setChat([]);
      setPhase('connecting');
    }
  };

  const answerGroup = (accept: boolean) => {
    if (!groupInvite) return;
    if (accept) leaveSaving();
    send({ type: 'group-answer', groupId: groupInvite.groupId, accept });
    showInvite(null);
  };

  const leaveGroup = () => {
    leaveSaving();
    send({ type: 'group-leave' });
    enterGroup(null);
    paused.current = true;
    setPhase('stopped');
    setNotice({ key: 'groupLeft', tone: 'info' });
  };

  const stop = () => {
    leaveSaving();
    paused.current = true;
    setRing(null);
    closePeer();
    setChat([]);
    setPhase('stopped');
    send({ type: 'leave' });
  };

  const resume = () => {
    leaveSaving();
    paused.current = false;
    setNotice(null);
    setPhase('searching');
    send({ type: 'join' });
  };

  const setDeviceOn = (kind: 'video' | 'audio', enabled: boolean) => {
    const tracks =
      kind === 'video' ? stream.current?.getVideoTracks() : stream.current?.getAudioTracks();
    for (const track of tracks ?? []) track.enabled = enabled;
    if (kind === 'video') {
      camOnRef.current = enabled;
      setCamOn(enabled);
    } else {
      micOnRef.current = enabled;
      setMicOn(enabled);
    }
  };

  /** Turning a device on: if a failed switch left it stopped, open it again first. */
  const turnDeviceOn = (kind: 'video' | 'audio') => {
    const tracks =
      kind === 'video' ? stream.current?.getVideoTracks() : stream.current?.getAudioTracks();
    const held = tracks ?? [];
    const dead = held.every((track) => track.readyState === 'ended');
    setDeviceOn(kind, true);
    if (dead) {
      void selectDevice(kind, kind === 'video' ? selectedVideoId : selectedAudioId, {
        reopen: true,
      });
    }
  };

  const toggleMic = () => {
    if (micOn) setDeviceOn('audio', false);
    else turnDeviceOn('audio');
  };

  const toggleCam = () => {
    if (camOn) setDeviceOn('video', false);
    else turnDeviceOn('video');
  };

  const sendChat = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim().slice(0, CHAT_MAX);
    if (!text || phase !== 'connected' || held || partnerAway) return;
    stopTyping();
    send({ type: 'chat', text });
    lineId.current += 1;
    setChat((lines) => [...lines, { id: lineId.current, from: 'me', text }]);
    setDraft('');
  };

  /** "Typing…" for the partner: on with the first key, off after a pause or an empty box. */
  const onDraft = (value: string) => {
    setDraft(value);
    if (phase !== 'connected' || held || partnerAway) return;
    if (!value.trim()) {
      stopTyping();
      return;
    }
    if (!typingSent.current) {
      typingSent.current = true;
      send({ type: 'typing', on: true });
    }
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  };

  const sendReaction = (emoji: string) => {
    if (phase !== 'connected') return;
    send({ type: 'react', emoji });
    lineId.current += 1;
    setChat((lines) => [...lines, { id: lineId.current, from: 'me', text: emoji, reaction: true }]);
    float(emoji, true);
  };

  const sendReport = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!reportRef.current && serverRefs.current) {
      setReportError('noPartner');
      return;
    }
    // Without a reference nobody can say who it was about once the person has changed: not sent.
    if (!reportRef.current && reportElsewhere) {
      setReportError('reportCannotSend');
      return;
    }
    const form = new FormData(event.currentTarget);
    const details = String(form.get('details') ?? '').trim();
    const reason = String(form.get('reason'));
    const text = details ? details.slice(0, 1000) : undefined;
    const message = withRef(
      { type: 'report', reason, ...(text ? { details: text } : {}) },
      reportRef.current,
    );
    const ref = reportRef.current;
    const current =
      !!ref && ref === callRef.current && (phase === 'connecting' || phase === 'connected');
    const sent = ref
      ? press(message, 'report', ref, current, false, { reason, details: text })
      : send(message);
    if (!sent) {
      setReportError('reportNotSent');
      return;
    }
    // The dialog stays, with the reason, until the server says it was stored or why not.
    reportPending.current = true;
    setReportBusy(true);
    setReportError(null);
  };

  const inRoom = online || phase === 'stopped';
  /**
   * Chat and Like wait while our socket or the partner's is down and the call is kept. Block and
   * Report wait only for our own socket: the server handles them against the kept call, so a
   * partner who drops and returns never keeps the other from reporting.
   */
  const waitingOnCall = held || partnerAway;
  const { live } = roomView(phase, hasCamera);
  // The controls and the chat appear with the camera: focus goes to the stage, so the next Tab
  // reaches them (the start button it came from is gone).
  const wasLive = useRef(false);
  useEffect(() => {
    if (live && !wasLive.current) stageRef.current?.focus({ preventScroll: true });
    // The controls went (the connection is over): the way back is the start panel's button.
    if (!live && wasLive.current) startButton.current?.focus({ preventScroll: true });
    wasLive.current = live;
  }, [live]);
  // Full screen has no way out without the controls: back to the start panel leaves it.
  useEffect(() => {
    if (!live && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, [live]);
  const offerWiden = phase === 'searching' && filters.filtered && !filters.widened;
  useEffect(() => {
    if (!offerWiden) return;
    const timer = setTimeout(() => setCanWiden(true), WIDEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [offerWiden]);

  const sharedInterests = new Set(
    (partner?.interests ?? []).filter((interest) => myInterests.includes(interest)),
  );

  const callingName = ringing?.partner.nickname;
  const statusText: Partial<Record<Phase, string>> = {
    starting: t('starting'),
    searching: filters.widened ? t('widened') : t('searching'),
    calling: callingName ? t('calling', { name: callingName }) : t('callingAnonymous'),
    connecting: t('connecting'),
    connected: t('connected'),
    stopped: t('stopped'),
  };
  const status = statusText[phase] ?? null;

  const liveRetries = retries;
  const noticeBox =
    notice || liveRetries.length || unconfirmed || mediaLost ? (
      <div className={styles.noticeBox}>
        {mediaLost ? (
          <div className={`${styles.noticeError} ${styles.noticeLost}`} role="alert">
            <p>{t(mediaLost === 'video' ? 'trackLostVideo' : 'trackLostAudio')}</p>
            <Button variant="secondary" onClick={retryMedia}>
              {t('trackRetry')}
            </Button>
          </div>
        ) : null}
        {notice ? (
          <p
            className={notice.tone === 'error' ? styles.noticeError : styles.notice}
            role={notice.tone === 'error' ? 'alert' : 'status'}
          >
            {t(notice.key, notice.values)}
          </p>
        ) : null}
        {liveRetries.length ? (
          <div className={styles.dialogActions}>
            {liveRetries.map((item) =>
              item.kind === 'block' || item.reason ? (
                <Button
                  key={`${item.kind}:${item.ref}`}
                  variant="danger"
                  onClick={() => retryPress(item)}
                >
                  {t(item.kind === 'block' ? 'retryBlock' : 'retryReport')}
                </Button>
              ) : null,
            )}
            <Button variant="secondary" onClick={() => setRetryList([])}>
              {t('retryDismiss')}
            </Button>
          </div>
        ) : null}
        {unconfirmed ? (
          <div className={styles.noticeError} role="alert">
            <p>{t('saveUnconfirmed')}</p>
            {unconfirmed
              .filter((item) => item.kind === 'report' && item.reason)
              .map((item) => (
                <p key={item.ref}>
                  {t(`reasons.${item.reason as 'MINOR'}`)}
                  {item.details ? `: ${item.details}` : ''}
                </p>
              ))}
            <Button variant="secondary" onClick={() => setUnconfirmed(null)}>
              {t('retryDismiss')}
            </Button>
          </div>
        ) : null}
      </div>
    ) : null;

  if (phase === 'group' && group) {
    return (
      <div ref={roomRef} className={styles.room}>
        <GroupCall
          key={group.groupId}
          group={group}
          send={send}
          subscribe={subscribeGroup}
          stream={groupMedia.stream}
          ice={getIce}
          translation={translation}
          micOn={micOn}
          camOn={camOn}
          onToggleMic={toggleMic}
          onToggleCam={toggleCam}
          onLeave={leaveGroup}
          onPress={groupPressed}
          mirror={facing === 'user'}
          reconnecting={held}
        />
        {noticeBox}
      </div>
    );
  }

  return (
    <div
      ref={roomRef}
      className={[
        styles.room,
        immersive && live ? styles.immersive : '',
        live ? '' : styles.roomStart,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {noticeBox}

      <div
        ref={stageRef}
        className={styles.stage}
        tabIndex={live ? -1 : undefined}
        role={live ? 'group' : undefined}
        aria-label={live ? t('stage') : undefined}
      >
        <div className={live ? styles.remote : `${styles.remote} ${styles.remoteStart}`}>
          {live ? (
            // oxlint-disable-next-line jsx-a11y/media-has-caption -- a live call: no captions exist
            <video ref={remoteVideo} autoPlay playsInline className={styles.video} />
          ) : null}
          {live && remotePaused ? (
            <output className={styles.paused}>{t('videoPaused')}</output>
          ) : null}
          <div className={styles.floats} aria-hidden="true">
            {floats.map((item) => (
              <span key={item.id} className={item.mine ? styles.floatMine : styles.float}>
                {item.emoji}
              </span>
            ))}
          </div>
          {weak && phase === 'connected' ? (
            <output className={styles.weak}>{t('weakConnection')}</output>
          ) : null}
          {phase !== 'connected' ? (
            <div className={live ? `${styles.overlay} ${styles.overlayLive}` : styles.overlay}>
              {ringing?.direction === 'in' ? (
                <div
                  className={styles.incoming}
                  role="alertdialog"
                  aria-labelledby="videochat-incoming"
                >
                  <p id="videochat-incoming" className={styles.incomingTitle}>
                    {ringing.partner.nickname
                      ? t('incomingTitle', { name: ringing.partner.nickname })
                      : t('incomingAnonymous')}
                  </p>
                  <div className={styles.incomingActions}>
                    <Button onClick={() => answer(true)}>{t('accept')}</Button>
                    <Button variant="secondary" onClick={() => answer(false)}>
                      {t('decline')}
                    </Button>
                  </div>
                </div>
              ) : phase === 'idle' || phase === 'closed' ? (
                <div className={styles.startBox}>
                  <h1 className={styles.startTitle}>{t('startTitle')}</h1>
                  <p>{t('startLead')}</p>
                  {testingDevices ? (
                    <div className={styles.deviceTest}>
                      <div className={styles.previewWrap}>
                        <video
                          ref={previewVideo}
                          autoPlay
                          playsInline
                          muted
                          className={`${styles.video} ${styles.mirror}`}
                        />
                      </div>
                      <div className={styles.deviceFields}>
                        {videoDevices.length > 0 ? (
                          <div className={styles.deviceField}>
                            <label htmlFor="videochat-pre-camera">{t('cameraSelect')}</label>
                            <select
                              id="videochat-pre-camera"
                              className={styles.select}
                              value={selectedVideoId}
                              onChange={(event) => void selectDevice('video', event.target.value)}
                              disabled={switching}
                            >
                              {videoDevices.map((device, index) => (
                                <option key={device.deviceId || index} value={device.deviceId}>
                                  {device.label || t('cameraOption', { number: index + 1 })}
                                </option>
                              ))}
                            </select>
                          </div>
                        ) : null}
                        {audioDevices.length > 0 ? (
                          <div className={styles.deviceField}>
                            <label htmlFor="videochat-pre-mic">{t('micSelect')}</label>
                            <select
                              id="videochat-pre-mic"
                              className={styles.select}
                              value={selectedAudioId}
                              onChange={(event) => void selectDevice('audio', event.target.value)}
                              disabled={switching}
                            >
                              {audioDevices.map((device, index) => (
                                <option key={device.deviceId || index} value={device.deviceId}>
                                  {device.label || t('micOption', { number: index + 1 })}
                                </option>
                              ))}
                            </select>
                          </div>
                        ) : null}
                        <div className={styles.deviceField}>
                          <label htmlFor="videochat-mic-meter">{t('micLevel')}</label>
                          <meter
                            id="videochat-mic-meter"
                            className={styles.meter}
                            min={0}
                            max={100}
                            value={micLevel}
                          />
                        </div>
                      </div>
                    </div>
                  ) : null}
                  <div className={styles.startActions}>
                    <Button
                      ref={startButton}
                      onClick={() => void start()}
                      // Not `disabled`: that would drop keyboard focus while the browser asks for the camera.
                      aria-disabled={booting}
                      aria-busy={booting}
                    >
                      {phase === 'closed' ? t('retry') : t('start')}
                    </Button>
                    {testingDevices ? (
                      <Button variant="secondary" onClick={closeDeviceTest} disabled={booting}>
                        {t('closeTest')}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        onClick={() => void startDeviceTest()}
                        disabled={booting}
                      >
                        {t('testDevices')}
                      </Button>
                    )}
                  </div>
                  <Link href="/videochat/me/search" className={styles.startLink}>
                    {t('checkFilters')}
                  </Link>
                </div>
              ) : (
                <p className={styles.status} aria-live="polite">
                  {phase === 'searching' ||
                  phase === 'connecting' ||
                  phase === 'starting' ||
                  phase === 'calling' ? (
                    <span className={styles.spinner} aria-hidden="true" />
                  ) : null}
                  {isSaving && phase === 'stopped' ? t('saving') : status}
                </p>
              )}
              {phase === 'calling' ? (
                <Button variant="secondary" onClick={stop}>
                  {t('cancelCall')}
                </Button>
              ) : null}
              {onlineCount !== null && phase !== 'connecting' ? (
                <p className={styles.online}>{t('online', { count: onlineCount })}</p>
              ) : null}
              {phase === 'searching' && othersWaiting > 0 ? (
                <p className={styles.statusHint}>
                  {t('othersWaiting', { count: othersWaiting })}{' '}
                  <Link href="/videochat/me/search">{t('checkFilters')}</Link>
                </p>
              ) : null}
              {offerWiden && canWiden ? (
                <div className={styles.widen}>
                  <p className={styles.statusHint}>{t('widenHint')}</p>
                  <Button variant="secondary" onClick={() => send({ type: 'widen' })}>
                    {t('widen')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {live ? (
            <span className={styles.tag}>
              {partner?.nickname ?? t('stranger')}
              {partner?.verified ? <VerifiedBadge label={tv('verified')} /> : null}
              {partner?.gender ? ` · ${tg(partner.gender)}` : ''}
              {partner?.connectedCountry
                ? ` · ${countryFlag(partner.connectedCountry)} ${countryName(partner.connectedCountry, locale)}`
                : ''}
              {partner?.language ? ` · ${languageName(partner.language, locale)}` : ''}
            </span>
          ) : null}
          {live && partner?.interests?.length ? (
            <ul className={styles.interests} aria-label={t('partnerInterests')}>
              {partner.interests.map((interest) => (
                <li
                  key={interest}
                  className={sharedInterests.has(interest) ? styles.sharedInterest : undefined}
                  title={sharedInterests.has(interest) ? t('shared') : undefined}
                >
                  {sharedInterests.has(interest) ? (
                    <>
                      <Icon name="starFilled" size="sm" />{' '}
                    </>
                  ) : null}
                  {isInterest(interest) ? ti(interest) : interest}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {/* Always mounted (it holds the camera stream), shown once the room is in use. */}
        <div className={styles.local} hidden={!live}>
          <video
            ref={localVideo}
            autoPlay
            playsInline
            muted
            className={facing === 'user' ? `${styles.video} ${styles.mirror}` : styles.video}
          />
          <span className={styles.tag}>{t('you')}</span>
        </div>
      </div>

      {groupInvite ? (
        <div
          className={styles.groupInvite}
          role="alertdialog"
          aria-labelledby="videochat-group-invite"
        >
          <p id="videochat-group-invite">
            {t('groupInvited', {
              name: `${groupInvite.from.nickname ?? t('stranger')}${
                groupInvite.from.connectedCountry
                  ? ` (${countryFlag(groupInvite.from.connectedCountry)} ${countryName(groupInvite.from.connectedCountry, locale)})`
                  : ''
              }`,
              count: groupInvite.size,
            })}
          </p>
          <div className={styles.incomingActions}>
            <Button onClick={() => answerGroup(true)}>{t('groupJoin')}</Button>
            <Button variant="secondary" onClick={() => answerGroup(false)}>
              {t('decline')}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Controls, reactions and chat come with the camera: before it, only the start panel. */}
      {live ? (
        <>
          <div className={styles.controls}>
            {phase === 'stopped' ? (
              <Button size="sm" onDark={immersive} onClick={resume}>
                {t('resume')}
              </Button>
            ) : (
              <Button
                size="sm"
                onDark={immersive}
                onClick={() => {
                  setNotice(null);
                  next();
                }}
                disabled={!inRoom}
                aria-keyshortcuts="Escape"
              >
                {t('next')} <kbd className={styles.kbd}>Esc</kbd>
              </Button>
            )}
            <Button
              size="sm"
              onDark={immersive}
              variant="danger"
              onClick={stop}
              disabled={!inRoom || phase === 'stopped'}
            >
              {t('stop')}
            </Button>
            <Button
              variant="secondary"
              iconOnly
              onDark={immersive}
              onClick={toggleMic}
              disabled={!hasCamera}
              aria-pressed={!micOn}
              aria-label={t('mute')}
              title={micOn ? t('mute') : t('unmute')}
            >
              <Icon name={micOn ? 'mic' : 'micOff'} size="lg" />
            </Button>
            <Button
              variant="secondary"
              iconOnly
              onDark={immersive}
              onClick={toggleCam}
              disabled={!hasCamera}
              aria-pressed={!camOn}
              aria-label={t('cameraOff')}
              title={camOn ? t('cameraOff') : t('cameraOn')}
            >
              <Icon name={camOn ? 'video' : 'videoOff'} size="lg" />
            </Button>
            {canSwitch ? (
              <Button
                variant="secondary"
                iconOnly
                onDark={immersive}
                onClick={() => void switchCamera()}
                disabled={!hasCamera || switching}
                aria-label={t('switchCamera')}
                title={t('switchCamera')}
              >
                <Icon name="flip" size="lg" />
              </Button>
            ) : null}
            <Button
              variant="secondary"
              iconOnly
              onDark={immersive}
              className={styles.fullToggle}
              onClick={toggleImmersive}
              disabled={!hasCamera}
              aria-pressed={immersive}
              aria-label={t('fullScreen')}
              title={immersive ? t('exitFullScreen') : t('fullScreen')}
            >
              <Icon name={immersive ? 'shrink' : 'expand'} size="lg" />
            </Button>
            <span className={styles.rowBreak} />
            <Button
              size="sm"
              onDark={immersive}
              variant="secondary"
              onClick={likePressed}
              disabled={!hadPartner || !inRoom || liked || waitingOnCall}
              aria-pressed={liked}
            >
              <Icon name="heartFilled" size="sm" /> {t('like')}
            </Button>
            <Button
              size="sm"
              onDark={immersive}
              variant="ghost"
              onClick={() => {
                reportRef.current = callRef.current;
                setReportElsewhere(false);
                setReportError(null);
                setReportBusy(false);
                reportPending.current = false;
                reportDialog.current?.showModal();
              }}
              disabled={!hadPartner || !inRoom || held}
            >
              {t('report')}
            </Button>
            <Button
              size="sm"
              onDark={immersive}
              variant="danger"
              onClick={blockPressed}
              disabled={!hadPartner || !inRoom || held}
            >
              {t('block')}
            </Button>
          </div>

          {videoDevices.length > 1 || audioDevices.length > 1 ? (
            <div className={styles.deviceBar}>
              {videoDevices.length > 1 ? (
                <div className={styles.deviceField}>
                  <label htmlFor="videochat-live-camera">{t('cameraSelect')}</label>
                  <select
                    id="videochat-live-camera"
                    className={styles.select}
                    value={selectedVideoId}
                    onChange={(event) => void selectDevice('video', event.target.value)}
                    disabled={!hasCamera || switching}
                  >
                    {videoDevices.map((device, index) => (
                      <option key={device.deviceId || index} value={device.deviceId}>
                        {device.label || t('cameraOption', { number: index + 1 })}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              {audioDevices.length > 1 ? (
                <div className={styles.deviceField}>
                  <label htmlFor="videochat-live-mic">{t('micSelect')}</label>
                  <select
                    id="videochat-live-mic"
                    className={styles.select}
                    value={selectedAudioId}
                    onChange={(event) => void selectDevice('audio', event.target.value)}
                    disabled={!hasCamera || switching}
                  >
                    {audioDevices.map((device, index) => (
                      <option key={device.deviceId || index} value={device.deviceId}>
                        {device.label || t('micOption', { number: index + 1 })}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Ads only while no partner is on screen: never over or beside a call. */}
          {phase === 'searching' ? <AdZone zone="waiting" className={styles.ad} /> : null}
          {phase === 'stopped' ? <AdZone zone="between" className={styles.ad} /> : null}

          <section className={styles.chat} aria-label={t('chatLabel')}>
            <div className={styles.chatLog} aria-live="polite">
              {chat.every((line) => line.from === 'system') ? (
                <p className={styles.chatEmpty}>{t('chatEmpty')}</p>
              ) : null}
              {chat.map((line) =>
                line.from === 'system' && line.connected ? (
                  <p key={line.id} className={styles.lineSystem}>
                    {line.connected.country
                      ? t('connectedWith', {
                          nickname: line.connected.nickname ?? t('stranger'),
                          flag: countryFlag(line.connected.country),
                          country: countryName(line.connected.country, locale),
                        })
                      : t('connectedWithoutCountry', {
                          nickname: line.connected.nickname ?? t('stranger'),
                        })}
                  </p>
                ) : (
                  <p
                    key={line.id}
                    className={`${line.from === 'me' ? styles.lineMe : styles.lineThem}${
                      line.reaction ? ` ${styles.lineReaction}` : ''
                    }`}
                  >
                    <span className={styles.lineWho}>
                      {line.from === 'me' ? t('chatMe') : t('chatThem')}
                    </span>
                    {line.reaction ? (
                      line.text
                    ) : (
                      <TranslatedText text={line.text} translated={line.translated} />
                    )}
                  </p>
                ),
              )}
              {partnerTyping && phase === 'connected' ? (
                <p className={styles.typing}>{t('typing')}</p>
              ) : null}
              <div ref={chatEnd} />
            </div>
            <fieldset className={styles.reactions}>
              <legend className="visually-hidden">{t('reactions')}</legend>
              {REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className={styles.reaction}
                  onClick={() => sendReaction(emoji)}
                  disabled={phase !== 'connected' || waitingOnCall}
                  aria-label={t('reactWith', { emoji })}
                >
                  {emoji}
                </button>
              ))}
              <label className={styles.sounds}>
                <input
                  type="checkbox"
                  checked={sounds}
                  onChange={(event) => setSounds(event.target.checked)}
                />
                {t('sounds')}
              </label>
              {translation.supported ? (
                <label className={styles.sounds}>
                  <input
                    type="checkbox"
                    checked={translation.on}
                    onChange={(event) => translation.setOn(event.target.checked)}
                  />
                  {t('translate')}
                </label>
              ) : null}
            </fieldset>
            <form className={styles.chatForm} onSubmit={sendChat}>
              <label className="visually-hidden" htmlFor="videochat-message">
                {t('chatPlaceholder')}
              </label>
              <input
                id="videochat-message"
                className={styles.chatInput}
                value={draft}
                onChange={(event) => onDraft(event.target.value)}
                maxLength={CHAT_MAX}
                placeholder={t('chatPlaceholder')}
                disabled={phase !== 'connected' || waitingOnCall}
                autoComplete="off"
              />
              <Button
                type="submit"
                variant="secondary"
                disabled={phase !== 'connected' || waitingOnCall || !draft.trim()}
              >
                {t('chatSend')}
              </Button>
            </form>
          </section>

          <dialog
            ref={reportDialog}
            className={styles.dialog}
            aria-labelledby="videochat-report-title"
          >
            <form ref={reportForm} onSubmit={sendReport} className={styles.dialogForm}>
              <h2 id="videochat-report-title" className={styles.dialogTitle}>
                {t('reportTitle')}
              </h2>
              <p>{t('reportLead')}</p>
              {reportElsewhere ? (
                <p className={styles.notice} role="note">
                  {t('reportAboutPrevious')}
                </p>
              ) : null}
              {reportError ? (
                <p className={styles.noticeError} role="alert">
                  {reportError === 'rateLimited'
                    ? `${t('reportNotSent')} ${t(reportError)}`
                    : t(reportError)}
                </p>
              ) : null}
              <label className={styles.label} htmlFor="videochat-report-reason">
                {t('reportReason')}
              </label>
              <select id="videochat-report-reason" name="reason" className={styles.select} required>
                {REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {t(`reasons.${reason}`)}
                  </option>
                ))}
              </select>
              <label className={styles.label} htmlFor="videochat-report-details">
                {t('reportDetails')}
              </label>
              <textarea
                id="videochat-report-details"
                name="details"
                maxLength={1000}
                rows={3}
                className={styles.select}
              />
              <div className={styles.dialogActions}>
                <Button variant="secondary" onClick={closeReport}>
                  {t('reportCancel')}
                </Button>
                <Button type="submit" variant="danger" disabled={reportBusy}>
                  {t('reportSend')}
                </Button>
              </div>
            </form>
          </dialog>
        </>
      ) : null}
    </div>
  );
}

/** Flashes the tab title until the tab is looked at again (only while it is hidden). */
function flashTitle(message: string): void {
  if (typeof document === 'undefined' || !document.hidden) return;
  const original = document.title;
  let on = false;
  const timer = setInterval(() => {
    on = !on;
    document.title = on ? message : original;
  }, 1_000);
  const restore = () => {
    if (document.hidden) return;
    clearInterval(timer);
    document.title = original;
    document.removeEventListener('visibilitychange', restore);
  };
  document.addEventListener('visibilitychange', restore);
}
