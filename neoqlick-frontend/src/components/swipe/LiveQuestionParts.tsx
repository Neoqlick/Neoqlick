import { useTranslations } from 'next-intl';
import { type FormEvent, type RefObject } from 'react';
import { Button } from '@/components/ui/Button';
import { VerifiedBadge } from '@/components/ui/VerifiedBadge';
import type { OpenQuestions, ViewerRow } from '@/lib/live-room';
import { LIVE_COMMENT_MAX } from '@/lib/swipe-live';
import room from './LiveRoom.module.css';

/** What a refusal of a question says, by its code (the keys of `Swipe.live`). */
export function questionRefusalKey(
  code: string,
):
  | 'ask.commentsOff'
  | 'errors.rateLimit'
  | 'errors.contactBlocked'
  | 'ask.unavailable'
  | 'errors.generic' {
  switch (code) {
    case 'COMMENTS_OFF':
      return 'ask.commentsOff';
    case 'RATE_LIMIT':
      return 'errors.rateLimit';
    case 'CONTACT_BLOCKED':
      return 'errors.contactBlocked';
    case 'UNAVAILABLE':
      return 'ask.unavailable';
    default:
      return 'errors.generic';
  }
}

/**
 * What goes inside the question sheet: one field and "Send". The draft belongs to the page, so a
 * refusal (or closing the sheet) never takes it away; while the question waits for a refusal the
 * field and the button rest, and the sheet says nothing yet.
 */
export function LiveQuestionSheet({
  draft,
  onDraft,
  onSend,
  sending,
  error,
  fieldRef,
}: {
  draft: string;
  onDraft: (text: string) => void;
  onSend: () => void;
  sending: boolean;
  error: string | null;
  fieldRef: RefObject<HTMLInputElement | null>;
}) {
  const t = useTranslations('Swipe.live');
  function submit(event: FormEvent) {
    event.preventDefault();
    onSend();
  }
  return (
    <form className={room.askForm} onSubmit={submit}>
      <input
        ref={fieldRef}
        className={room.input}
        value={draft}
        onChange={(event) => onDraft(event.target.value)}
        maxLength={LIVE_COMMENT_MAX}
        placeholder={t('ask.placeholder')}
        aria-label={t('ask.title')}
        aria-describedby={error ? 'live-ask-error' : undefined}
        readOnly={sending}
        enterKeyHint="send"
        autoComplete="off"
      />
      {error ? (
        <p id="live-ask-error" className={room.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={room.askActions}>
        <Button type="submit" disabled={sending || !draft.trim()} aria-busy={sending}>
          {t('send')}
        </Button>
      </div>
    </form>
  );
}

/**
 * The host's "Questions", at the top of the viewers sheet: the oldest that are open, each with
 * "Show" and "Done", and how many more there are. The one on screen is marked.
 */
export function LiveQuestionList({
  questions,
  shownId,
  onShow,
  onDone,
}: {
  questions: OpenQuestions;
  shownId: string | null;
  onShow: (id: string) => void;
  onDone: (id: string) => void;
}) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  if (questions.items.length === 0) return null;
  return (
    <section className={room.part} aria-labelledby="live-questions-title">
      <h3 id="live-questions-title" className={room.partTitle}>
        {t('questions.title')}
      </h3>
      <ul className={room.questionList}>
        {questions.items.map((question) => {
          const on = question.id === shownId;
          return (
            <li
              key={question.id}
              className={room.questionRow}
              aria-current={on ? 'true' : undefined}
            >
              <p className={room.questionBody}>
                <strong>{question.nickname}</strong>
                {question.verified ? <VerifiedBadge label={tv('verified')} /> : null}:{' '}
                {question.text}
              </p>
              <div className={room.sheetActions}>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={on}
                  aria-label={t('questions.showNamed', { name: question.nickname })}
                  onClick={() => onShow(question.id)}
                >
                  {t('questions.show')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={t('questions.doneNamed', { name: question.nickname })}
                  onClick={() => onDone(question.id)}
                >
                  {t('questions.done')}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {questions.more > 0 ? (
        <p className={room.hint}>{t('questions.more', { count: questions.more })}</p>
      ) : null}
    </section>
  );
}

/**
 * What a moderator sees of who is watching: the nicknames the API left them, and "Remove" on each
 * plain viewer (not the moderators, not a guest on camera: the API would refuse those).
 */
export function LiveModeratorList({
  people,
  onRemove,
}: {
  people: ViewerRow[];
  onRemove: (viewerId: string) => void;
}) {
  const t = useTranslations('Swipe.live');
  const tv = useTranslations('Swipe');
  if (people.length === 0) return <p className={room.sheetText}>{t('studio.viewersEmpty')}</p>;
  return (
    <ul className={room.viewerList}>
      {people.map((person) => (
        <li key={person.viewerId} className={room.viewerRow}>
          <span className={room.viewerName}>
            {person.nickname}
            {person.verified ? <VerifiedBadge label={tv('verified')} /> : null}
            {person.moderator ? <span className={room.tag}>{t('moderator.label')}</span> : null}
          </span>
          {person.moderator || person.onCamera ? null : (
            <Button
              variant="secondary"
              size="sm"
              aria-label={t('moderator.removeNamed', { name: person.nickname })}
              onClick={() => onRemove(person.viewerId)}
            >
              {t('studio.kick')}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
