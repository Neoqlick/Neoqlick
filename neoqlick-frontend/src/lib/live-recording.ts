/**
 * The recordings of Lives, as the pages draw them. No server-only code: the archive's pages, the
 * sentence by the start button and the tests share it.
 */

/** What the host's archive lists, as the API sends it. */
export type LiveRecording = {
  id: string;
  liveId: string;
  title: string;
  startedAt: string;
  durationS: number | null;
  sizeBytes: number | null;
  /** False while the file is being prepared. */
  ready: boolean;
  expiresAt: string | null;
};

/** A recording as the team lists it. */
export type AdminLiveRecording = {
  id: string;
  liveId: string;
  title: string;
  status: string;
  heldAt: string | null;
  deleted: boolean;
  durationS: number | null;
  sizeBytes: number | null;
  endedAt: string | null;
};

/** The host's choice is remembered in this browser only. */
export const LIVE_RECORD_STORAGE_KEY = 'nq-live-record';

/**
 * The choice of this page when the browser would not keep it (storage blocked or full): a choice that
 * could not be written is still the choice, for as long as the page lives.
 */
let memory: boolean | null = null;

/** The recording is on unless this browser's host turned it off. */
export function readRecordChoice(): boolean {
  if (memory !== null) return memory;
  try {
    return window.localStorage.getItem(LIVE_RECORD_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

const CHOICE_EVENT = 'nq-live-record-change';

export function writeRecordChoice(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(LIVE_RECORD_STORAGE_KEY);
    else window.localStorage.setItem(LIVE_RECORD_STORAGE_KEY, 'off');
    // Kept: from now on the storage speaks again (also for another tab's change).
    memory = null;
  } catch {
    memory = on;
  }
  window.dispatchEvent(new Event(CHOICE_EVENT));
}

/** Forgets the page's own memory of the choice (tests). */
export function forgetRecordChoice(): void {
  memory = null;
}

/** For `useSyncExternalStore`: this tab's own changes and another tab's. */
export function subscribeRecordChoice(onChange: () => void): () => void {
  window.addEventListener(CHOICE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHOICE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** What the sentence by the start button says. */
export type RecordSentence = 'recorded' | 'notChosen' | 'cannot';

/**
 * Which of the three sentences the page shows. An API that cannot record now wins over the choice:
 * the host is told it will not be, not that they chose it.
 */
export function recordSentence(chosen: boolean, canRecord: boolean): RecordSentence {
  if (!canRecord) return 'cannot';
  return chosen ? 'recorded' : 'notChosen';
}

/** Whether `record: true` goes with the start: only when the page was showing the sentence. */
export function recordSent(sentence: RecordSentence): boolean {
  return sentence === 'recorded';
}

/** A Live that asked to be recorded and has not heard `recording` this long on air is told so. */
export const LIVE_RECORDING_WAIT_MS = 20_000;

/** The whole days left before a recording is deleted (a started day counts), never below 0. */
export function daysLeft(expiresAt: string | null, now: number): number | null {
  if (!expiresAt) return null;
  const left = new Date(expiresAt).getTime() - now;
  if (Number.isNaN(left)) return null;
  return Math.max(0, Math.ceil(left / 86_400_000));
}

/** `1:02:03` or `12:05`: how long a recording lasts. */
export function recordingLength(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The recording's own route on the website, which forwards `Range` to the API. */
export function recordingFileHref(locale: string, id: string, download = false): string {
  return `/${locale}/swipe/recording/${id}${download ? '?download=1' : ''}`;
}
