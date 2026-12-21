'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { Switch } from '@/components/ui/Switch';
import { Link } from '@/i18n/navigation';
import type { FlashAudience, FlashMode, PublishRefusal } from '@/lib/swipe-flash';
import { ALT_TEXT_MAX } from '@/lib/flash-composer/limits';
import { codePoints } from '@/lib/flash-composer/upload';
import styles from './Composer.module.css';
import { ComposerSheet } from './ComposerSheet';

/** Where the publishing is: ready, sending, waiting to know, or told something. */
export type SendState =
  | { phase: 'idle' }
  | { phase: 'sending'; fraction: number; sent: boolean }
  | { phase: 'checking' }
  | {
      phase: 'error';
      /** `Swipe.flash.errors.<key>`, or the composer's own words for a Flash that was not found. */
      key:
        | Exclude<PublishRefusal, 'accountIncomplete'>
        | 'sessionEnded'
        | 'uploadFailed'
        | 'notPublished';
      link: 'rules' | 'signIn' | null;
      /** When the Try again button comes back, or null (it is there). */
      waitSeconds: number | null;
      retry: boolean;
      field: 'alt' | null;
    };

type ShareStepProps = {
  /** The finished Flash; what it is given is drawn over the picture. */
  preview: (over: ReactNode) => ReactNode;
  /** Whom the last press was for: Try again repeats it. */
  audience: FlashAudience;
  mode: FlashMode;
  alt: string;
  onMode: (value: FlashMode) => void;
  onAlt: (value: string) => void;
  state: SendState;
  /** Publishes at once to this audience. */
  onShare: (audience: FlashAudience) => void;
  onCancel: () => void;
  onBack: () => void;
  /** Something the person must hear (a live region). */
  announce: (text: string) => void;
};

/**
 * The last step: the finished Flash with two buttons that publish it with one tap, each to its own
 * audience, what the person must know before that, and the options in a sheet.
 */
export function ShareStep({
  preview,
  audience,
  mode,
  alt,
  onMode,
  onAlt,
  state,
  onShare,
  onCancel,
  onBack,
  announce,
}: ShareStepProps) {
  const t = useTranslations('FlashComposer');
  const tf = useTranslations('Swipe.flash.form');
  const te = useTranslations('Swipe.flash.errors');
  const tu = useTranslations('Swipe.upload');
  const id = useId();
  const [sheet, setSheet] = useState<'none' | 'options' | 'alt' | 'how'>('none');
  const section = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const altField = useRef<HTMLTextAreaElement>(null);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const howButton = useRef<HTMLButtonElement>(null);
  const publishButtons = useRef<Partial<Record<FlashAudience, HTMLButtonElement | null>>>({});
  const modeAtOpen = useRef(mode);

  const once = mode === 'ONCE';
  const busy = state.phase === 'sending' || state.phase === 'checking';
  const sent = state.phase === 'sending' && state.sent;
  const refusal = state.phase === 'error' ? state : null;
  // Over the limit nothing is cut for the person: they are told, and publishing waits.
  const altTooLong = codePoints(alt) > ALT_TEXT_MAX;
  const waiting = (refusal?.waitSeconds ?? 0) > 0;
  const blocked =
    busy || altTooLong || waiting || (refusal !== null && !refusal.retry && refusal.field === null);

  // The focus arrives on the step's title, never on a button that publishes: the key held on Next
  // would press it.
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  // A refusal about the description opens it, with the reason and the focus on the field.
  const [answered, setAnswered] = useState<SendState | null>(null);
  if (state !== answered) {
    setAnswered(state);
    if (state.phase === 'error' && state.field === 'alt') setSheet('alt');
  }

  // Cancel and Try again go away when they are used: the focus goes to the button they were about.
  useEffect(() => {
    const at = document.activeElement;
    const lost =
      !at || at === document.body || (at !== section.current && at.contains(section.current));
    if (lost) publishButtons.current[audience]?.focus({ preventScroll: true });
  }, [state.phase, sent, audience]);

  function openOptions(at: 'options' | 'alt') {
    if (busy) return;
    modeAtOpen.current = mode;
    setSheet(at);
  }

  function closeOptions() {
    setSheet('none');
    if (mode !== modeAtOpen.current) announce(t(once ? 'share.onceOn' : 'share.onceOff'));
    modeAtOpen.current = mode;
  }

  function press(to: FlashAudience) {
    if (altTooLong && !busy) return openOptions('alt');
    if (!blocked) onShare(to);
  }

  const inOptions = sheet === 'options' || sheet === 'alt';
  const reason = !refusal
    ? null
    : refusal.key === 'notPublished'
      ? t('share.notPublished')
      : te(refusal.key);
  // Said once: in the sheet while the sheet with the field is open, over the photo otherwise.
  const over = altTooLong
    ? t('share.altTooLong', { max: ALT_TEXT_MAX })
    : inOptions && refusal?.field === 'alt'
      ? null
      : reason;

  const publish = (to: FlashAudience) => (
    <Button
      ref={(button) => {
        publishButtons.current[to] = button;
      }}
      variant={to === 'DECK' ? 'publish' : 'secondary'}
      size="sm"
      onDark
      aria-describedby={`${id}-to-${to}${once ? ` ${id}-once` : ''} ${id}-notice`}
      // Not `disabled`: the button keeps the focus and its place while the Flash goes out, so a
      // second tap lands on it and does nothing.
      aria-disabled={blocked || undefined}
      aria-busy={busy || undefined}
      onClick={() => press(to)}
    >
      {t(to === 'DECK' ? 'share.submit' : 'share.matches')}
    </Button>
  );

  return (
    <section ref={section} className={styles.share} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} ref={title} tabIndex={-1} className="visually-hidden">
        {t('share.title')}
      </h2>
      <div className={styles.bar}>
        <Button
          variant="secondary"
          size="sm"
          onDark
          onClick={() => {
            if (!busy) onBack();
          }}
          aria-disabled={busy || undefined}
        >
          {t('share.back')}
        </Button>
      </div>

      {preview(
        once ? (
          <p id={`${id}-once`} className={styles.onceMark}>
            <Icon name="eye" size="sm" />
            {t('share.once')}
          </p>
        ) : null,
      )}

      <div className={styles.shareDock}>
        {over ? (
          <div className={styles.refusal}>
            <p role="alert">
              {over}
              {refusal?.link === 'rules' ? (
                <>
                  {' '}
                  <Link href="/swipe/deck" target="_blank">
                    {t('share.acceptRules')}
                  </Link>
                </>
              ) : null}
              {refusal?.link === 'signIn' ? (
                <>
                  {' '}
                  <Link href="/login" target="_blank">
                    {t('share.signIn')}
                  </Link>
                </>
              ) : null}
            </p>
            {/* Outside the alert, so its countdown is not read out every second. */}
            {refusal?.retry && !altTooLong ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={waiting}
                onClick={() => press(audience)}
              >
                {waiting
                  ? t('share.retryIn', { seconds: refusal.waitSeconds ?? 0 })
                  : t(audience === 'DECK' ? 'share.retry' : 'share.retryMatches')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {state.phase === 'sending' && !state.sent ? (
          <div className={styles.progress}>
            <p aria-hidden="true">
              {t('share.uploading', { percent: Math.round(state.fraction * 100) })}
            </p>
            <Button variant="secondary" size="sm" onDark onClick={onCancel}>
              {t('share.cancel')}
            </Button>
            <progress
              max={100}
              value={Math.round(state.fraction * 100)}
              aria-label={t('share.uploading', { percent: Math.round(state.fraction * 100) })}
            />
          </div>
        ) : null}
        {sent ? <output className={styles.sendNote}>{t('share.processing')}</output> : null}
        {state.phase === 'checking' ? (
          <output className={styles.sendNote}>{t('share.checking')}</output>
        ) : null}

        <div className={styles.shareRow}>
          {publish('DECK')}
          {publish('MATCHES')}
          <span className={styles.spacer} />
          <Button
            ref={optionsButton}
            variant="secondary"
            onDark
            iconOnly
            aria-label={t('share.options')}
            aria-haspopup="dialog"
            aria-disabled={busy || undefined}
            title={t('share.options')}
            onClick={() => openOptions('options')}
          >
            <Icon name="adjust" />
          </Button>
        </div>
        <span id={`${id}-to-DECK`} hidden>
          {tf('audience.DECK.hint')}
        </span>
        <span id={`${id}-to-MATCHES`} hidden>
          {tf('audience.MATCHES.hint')}
        </span>

        <div className={styles.notice}>
          <p id={`${id}-notice`}>
            {t.rich('share.notice', {
              link: (chunks) => (
                <Link href="/swipe/terms-of-use" target="_blank">
                  {chunks}
                </Link>
              ),
            })}
          </p>
          <Button
            ref={howButton}
            variant="link"
            size="sm"
            onDark
            aria-haspopup="dialog"
            onClick={() => setSheet('how')}
          >
            {t('share.facts')}
          </Button>
        </div>
      </div>

      {inOptions ? (
        <ComposerSheet
          title={t('share.options')}
          onClose={closeOptions}
          focusRef={sheet === 'alt' ? altField : undefined}
          returnRef={optionsButton}
        >
          <div>
            <Switch
              row
              role="switch"
              id={`${id}-once-switch`}
              label={t('share.once')}
              describedBy={`${id}-once-hint`}
              checked={once}
              aria-checked={once}
              onChange={(event) => onMode(event.target.checked ? 'ONCE' : 'WINDOW')}
            />
            <p id={`${id}-once-hint`} className={styles.sheetHint}>
              {tf('mode.ONCE.hint')}
            </p>
          </div>
          <Textarea
            ref={altField}
            id={`${id}-alt`}
            rows={3}
            label={t('share.altLabel')}
            hint={
              <>
                {t('share.altHint', { max: ALT_TEXT_MAX })}{' '}
                <span aria-hidden="true">
                  {t('share.altCount', { count: codePoints(alt), max: ALT_TEXT_MAX })}
                </span>
              </>
            }
            error={
              altTooLong
                ? t('share.altTooLong', { max: ALT_TEXT_MAX })
                : refusal?.field === 'alt' && reason
                  ? reason
                  : undefined
            }
            errorRole="alert"
            value={alt}
            onChange={(event) => onAlt(event.target.value)}
          />
        </ComposerSheet>
      ) : null}

      {sheet === 'how' ? (
        <ComposerSheet
          title={t('share.facts')}
          onClose={() => setSheet('none')}
          returnRef={howButton}
        >
          <dl className={styles.howList}>
            <dt>{t('share.submit')}</dt>
            <dd>{tf('audience.DECK.hint')}</dd>
            <dt>{t('share.matches')}</dt>
            <dd>{tf('audience.MATCHES.hint')}</dd>
            <dt>{t('share.once')}</dt>
            <dd>{tf('mode.ONCE.hint')}</dd>
          </dl>
          <ul className={styles.howFacts}>
            {(['ends', 'audience', 'unseen', 'capture', 'names'] as const).map((key) => (
              <li key={key}>{tf(`facts.${key}`)}</li>
            ))}
          </ul>
          <p>{tf('teamNote')}</p>
          <p>{tf('archiveNote')}</p>
          <p>
            {tu.rich('declaration', {
              link: (chunks) => (
                <Link href="/swipe/terms-of-use" target="_blank">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </ComposerSheet>
      ) : null}
    </section>
  );
}
