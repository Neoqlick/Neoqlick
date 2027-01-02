import { ANSWER_MAX } from './flash-composer/limits';

/**
 * The interactive stickers of a Flash as the viewer has them: what the API sends with the view, and
 * the small state machine of one sticker while its viewer answers. Pure: no network, no DOM. The
 * website never computes a result; it shows what the API says, when the API says it.
 */

/** A poll's or a slider's result once the viewer has answered and enough people have. */
export type StickerResults = { percent: [number, number] } | { average: number } | null;

/** What a viewer answered: a poll option (0 or 1), a slider value (0 to 100) or a question's text. */
export type StickerAnswer = { choice: number } | { text: string } | null;

type Placed = { id: string; x: number; y: number; scale: number; rotation: number };

/** A sticker of the view. A mention is there only for the person mentioned, with their chat. */
export type ViewSticker =
  | (Placed & {
      type: 'POLL';
      prompt: string;
      options: [string, string];
      myAnswer: StickerAnswer;
      results: StickerResults;
    })
  | (Placed & { type: 'QUESTION'; prompt: string; myAnswer: StickerAnswer })
  | (Placed & {
      type: 'SLIDER';
      prompt: string;
      emoji: string;
      myAnswer: StickerAnswer;
      results: StickerResults;
    })
  | (Placed & { type: 'MENTION'; matchId: string });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const fraction = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;

function answerOf(value: unknown): StickerAnswer {
  if (!isRecord(value)) return null;
  if (typeof value.choice === 'number' && Number.isInteger(value.choice)) {
    return { choice: value.choice };
  }
  if (typeof value.text === 'string') return { text: value.text };
  return null;
}

function resultsOf(value: unknown): StickerResults {
  if (!isRecord(value)) return null;
  const { percent, average } = value;
  if (
    Array.isArray(percent) &&
    percent.length === 2 &&
    percent.every((one) => typeof one === 'number' && Number.isFinite(one))
  ) {
    return { percent: [percent[0] as number, percent[1] as number] };
  }
  if (typeof average === 'number' && Number.isFinite(average)) return { average };
  return null;
}

/**
 * The stickers of a view, read defensively: an entry of a type this page does not know, or with
 * fields that do not fit, is left out (never drawn). A mention with no `matchId` is left out too:
 * only the mentioned person is sent one, and nobody else gets an empty place.
 */
export function parseViewStickers(value: unknown): ViewSticker[] {
  if (!Array.isArray(value)) return [];
  const out: ViewSticker[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !isText(entry.id)) continue;
    const placed: Placed = {
      id: entry.id,
      x: fraction(entry.x, 0.5),
      y: fraction(entry.y, 0.5),
      scale:
        typeof entry.scale === 'number' && Number.isFinite(entry.scale)
          ? Math.min(4, Math.max(0.25, entry.scale))
          : 1,
      rotation: fraction(entry.rotation, 0),
    };
    if (entry.type === 'POLL') {
      const options = entry.options;
      if (
        !isText(entry.prompt) ||
        !Array.isArray(options) ||
        options.length !== 2 ||
        !isText(options[0]) ||
        !isText(options[1])
      ) {
        continue;
      }
      out.push({
        ...placed,
        type: 'POLL',
        prompt: entry.prompt,
        options: [options[0], options[1]],
        myAnswer: answerOf(entry.myAnswer),
        results: resultsOf(entry.results),
      });
    } else if (entry.type === 'QUESTION') {
      if (!isText(entry.prompt)) continue;
      out.push({
        ...placed,
        type: 'QUESTION',
        prompt: entry.prompt,
        myAnswer: answerOf(entry.myAnswer),
      });
    } else if (entry.type === 'SLIDER') {
      if (!isText(entry.prompt) || !isText(entry.emoji)) continue;
      out.push({
        ...placed,
        type: 'SLIDER',
        prompt: entry.prompt,
        emoji: entry.emoji,
        myAnswer: answerOf(entry.myAnswer),
        results: resultsOf(entry.results),
      });
    } else if (entry.type === 'MENTION') {
      if (!isText(entry.matchId)) continue;
      out.push({ ...placed, type: 'MENTION', matchId: entry.matchId });
    }
  }
  return out;
}

/** A line of an answer as it is kept while typing: no control character or override, at most 200. */
export function cleanAnswerText(raw: string): string {
  // oxlint-disable-next-line no-control-regex
  const flat = raw.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ');
  return Array.from(flat).slice(0, ANSWER_MAX).join('');
}

/** What the API refuses an answer for, in words of the page (the text is `Swipe.flash.stickers`). */
export type AnswerFailure = 'answered' | 'gone' | 'tooMany' | 'contact' | 'failed';

export function answerFailure(status: number, code: string | undefined): AnswerFailure {
  if (status === 409 && code === 'ANSWERED') return 'answered';
  if (status === 404) return 'gone';
  if (status === 429) return 'tooMany';
  if (status === 400 && code === 'CONTACT_SHARING') return 'contact';
  return 'failed';
}

/**
 * What one sticker is doing while its viewer answers: the states of the table "The states of one
 * sticker" in the spec. `drafting` is "open" (and "failed" when it carries an error); a withdrawal
 * that did not go through is `answered` with `withdrawFailed`.
 */
export type StickerState =
  | { phase: 'idle'; error: AnswerFailure | null }
  /** A question's box is open, or a slider has been moved and not sent: the draft is the person's. */
  | { phase: 'drafting'; text: string; value: number; error: AnswerFailure | null }
  | { phase: 'sending'; text: string; value: number }
  | {
      phase: 'answered';
      answer: StickerAnswer;
      results: StickerResults;
      /** `already`: a stale page pressed and the API said it was answered; `withdrawn`: a tombstone. */
      note: 'already' | 'withdrawn' | null;
      /** The last withdrawal did not go through: the answer stays, with a line that says so. */
      withdrawFailed?: boolean;
    }
  /** A question's answer is being taken back. */
  | { phase: 'withdrawing'; answer: StickerAnswer };

export type StickerEvent =
  | { t: 'draft'; text?: string; value?: number }
  | { t: 'cancel' }
  | { t: 'send'; text: string; value: number }
  | { t: 'sent'; answer: StickerAnswer; results: StickerResults }
  /** `draft`: there is something written or moved to keep (a question, a slider), not a poll. */
  | { t: 'failed'; why: AnswerFailure; text: string; value: number; draft: boolean }
  | { t: 'withdrawStart' }
  | { t: 'withdrawFailed' }
  | { t: 'withdrawn' };

/** The state a sticker starts in, from the view: answered before, or waiting. */
export function initialStickerState(sticker: ViewSticker): StickerState {
  if (sticker.type === 'MENTION') return { phase: 'idle', error: null };
  const answer = sticker.myAnswer;
  if (answer) {
    return {
      phase: 'answered',
      answer,
      results: sticker.type === 'QUESTION' ? null : sticker.results,
      note: null,
    };
  }
  return { phase: 'idle', error: null };
}

export function reduceSticker(state: StickerState, event: StickerEvent): StickerState {
  switch (event.t) {
    case 'draft':
      if (state.phase === 'answered' || state.phase === 'sending') return state;
      return {
        phase: 'drafting',
        text: event.text ?? (state.phase === 'drafting' ? state.text : ''),
        value: event.value ?? (state.phase === 'drafting' ? state.value : 50),
        error: state.phase === 'drafting' ? state.error : null,
      };
    case 'cancel':
      // Nothing was sent: the sticker is as it was, and the draft goes.
      return state.phase === 'drafting' ? { phase: 'idle', error: null } : state;
    case 'send':
      if (state.phase === 'answered' || state.phase === 'sending') return state;
      return { phase: 'sending', text: event.text, value: event.value };
    case 'sent':
      return { phase: 'answered', answer: event.answer, results: event.results, note: null };
    case 'failed':
      if (event.why === 'answered') {
        // The API has it answered already: nothing is asked again.
        return { phase: 'answered', answer: null, results: null, note: 'already' };
      }
      if (!event.draft) return { phase: 'idle', error: event.why };
      // The draft stays with its error, so what was written is not lost.
      return { phase: 'drafting', text: event.text, value: event.value, error: event.why };
    case 'withdrawStart':
      return state.phase === 'answered' && state.note === null
        ? { phase: 'withdrawing', answer: state.answer }
        : state;
    case 'withdrawFailed':
      return state.phase === 'withdrawing'
        ? {
            phase: 'answered',
            answer: state.answer,
            results: null,
            note: null,
            withdrawFailed: true,
          }
        : state;
    case 'withdrawn':
      return { phase: 'answered', answer: null, results: null, note: 'withdrawn' };
  }
}

/**
 * Whether the viewer is held on this sticker, so the Flash waits: a question's box is open, a slider
 * has been moved and not sent, an answer is on its way, a pointer is down on it, or a keyboard
 * focus is inside it while there is still something to answer. An answered sticker never holds.
 */
export function holdsViewer(
  state: StickerState,
  touch: { pointerDown: boolean; focusInside: boolean },
): boolean {
  if (state.phase === 'answered') return false;
  if (state.phase === 'drafting' || state.phase === 'sending' || state.phase === 'withdrawing') {
    return true;
  }
  return touch.pointerDown || touch.focusInside;
}
