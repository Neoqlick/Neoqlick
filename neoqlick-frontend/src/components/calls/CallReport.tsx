'use client';

import { useTranslations } from 'next-intl';
import { useId, useState, type RefObject } from 'react';
import { Button } from '@/components/ui/Button';
import { ChoiceRow } from '@/components/ui/ChoiceRow';
import room from '@/components/videochat/VideochatRoom.module.css';
import styles from './Call.module.css';

type Reason = 'MINOR' | 'NON_CONSENSUAL' | 'ILLEGAL' | 'DANGER' | 'HARASSMENT' | 'SPAM' | 'OTHER';

type ReportProps = {
  dialog: RefObject<HTMLDialogElement | null>;
  name: string;
  /** The reasons this app has for a person. */
  reasons: readonly string[];
  onSend: (input: { reason: string; details: string; block: boolean }) => Promise<boolean>;
  /** After the report is sent the call may go on, or be hung up from here. */
  onHangUp: () => void;
};

/**
 * Report from a call: the app's reasons, a few words and "Also block". Once the report is sent it
 * says so and offers "Hang up"; the media keeps no copy of what was seen, so the report holds the
 * call's facts and the chat, nothing else.
 */
export function CallReport({ dialog, name, reasons, onSend, onHangUp }: ReportProps) {
  const t = useTranslations('Calls.report');
  const uid = useId();
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [block, setBlock] = useState(false);
  const [state, setState] = useState<'form' | 'sending' | 'sent' | 'error'>('form');

  function close() {
    dialog.current?.close();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!reason || state === 'sending') return;
    setState('sending');
    const sent = await onSend({ reason, details: details.trim(), block });
    setState(sent ? 'sent' : 'error');
  }

  return (
    <dialog
      ref={dialog}
      className={room.dialog}
      aria-labelledby={`${uid}-title`}
      onClose={() => {
        // A report that was sent is done with; one that was not keeps what was typed.
        if (state === 'sent') {
          setState('form');
          setReason('');
          setDetails('');
          setBlock(false);
        }
      }}
    >
      {state === 'sent' ? (
        <div className={room.dialogForm}>
          <h2 id={`${uid}-title`} className={room.dialogTitle}>
            {t('title')}
          </h2>
          <output>{t('sent')}</output>
          <div className={room.dialogActions}>
            <Button variant="secondary" onClick={close}>
              {t('close')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                close();
                onHangUp();
              }}
            >
              {t('hangUp')}
            </Button>
          </div>
        </div>
      ) : (
        <form className={room.dialogForm} onSubmit={(event) => void submit(event)}>
          <h2 id={`${uid}-title`} className={room.dialogTitle}>
            {t('title')}
          </h2>
          <fieldset className={styles.reasons}>
            <legend className={room.label}>{t('reason')}</legend>
            {reasons.map((value) => (
              <ChoiceRow
                key={value}
                kind="radio"
                name="reason"
                id={`${uid}-reason-${value}`}
                value={value}
                checked={reason === value}
                onChange={() => setReason(value)}
                label={t(`reasons.${value as Reason}`)}
              />
            ))}
          </fieldset>
          <label className={room.label} htmlFor={`${uid}-details`}>
            {t('details')}
          </label>
          <textarea
            id={`${uid}-details`}
            value={details}
            onChange={(event) => setDetails(event.target.value)}
            maxLength={1000}
            rows={3}
            className={room.select}
          />
          <ChoiceRow
            id={`${uid}-block`}
            name="block"
            checked={block}
            onChange={(event) => setBlock(event.target.checked)}
            label={t('alsoBlock', { name })}
          />
          {state === 'error' ? <p role="alert">{t('error')}</p> : null}
          <div className={room.dialogActions}>
            <Button variant="ghost" onClick={close}>
              {t('cancel')}
            </Button>
            <Button type="submit" variant="danger" disabled={!reason || state === 'sending'}>
              {state === 'sending' ? t('sending') : t('send')}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}

type BlockProps = {
  dialog: RefObject<HTMLDialogElement | null>;
  name: string;
  onBlock: () => Promise<boolean>;
};

/** Block the person from the call: one question, then the call ends by its own event. */
export function CallBlock({ dialog, name, onBlock }: BlockProps) {
  const t = useTranslations('Calls.block');
  const uid = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const done = await onBlock();
    setBusy(false);
    if (done) dialog.current?.close();
    else setFailed(true);
  }

  return (
    <dialog ref={dialog} className={room.dialog} aria-labelledby={`${uid}-title`}>
      <div className={room.dialogForm}>
        <h2 id={`${uid}-title`} className={room.dialogTitle}>
          {t('title', { name })}
        </h2>
        <p>{t('body')}</p>
        {failed ? <p role="alert">{t('error')}</p> : null}
        <div className={room.dialogActions}>
          <Button variant="ghost" onClick={() => dialog.current?.close()}>
            {t('cancel')}
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void confirm()}>
            {t('confirm')}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
