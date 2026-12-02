'use client';

import { useTranslations } from 'next-intl';
import {
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from 'react';
import { Alert } from '@/components/ui/Alert';
import { Checkbox } from '@/components/ui/Field';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { initialFormState, type FormState } from '@/lib/forms';
import { FLASH_AUDIENCES, FLASH_MODES } from '@/lib/swipe-flash';
import { compressPhoto } from './compress';
import styles from './Flash.module.css';

type FlashFormProps = {
  /** The Server Action that publishes (bound to the language): it runs with or without JavaScript. */
  action: (previous: FormState, formData: FormData) => Promise<FormState>;
};

/**
 * The form of a new Flash: the photo (shrunk in the browser as Swipe's photos are), who may open
 * it, how, and the two ticks, alongside the plain explanation of how Flash works. It is a plain
 * `<form>` posting to a Server Action, so it also works without JavaScript (the photo is then sent
 * as it is, and the server refuses a big one; what the person chose comes back on a refusal); with
 * JavaScript the photo is shrunk first and the answer is read in place, with everything the person
 * chose and the photo kept after a refusal. The two ticks are asked again each time: nothing keeps them.
 */
export function FlashForm({ action }: FlashFormProps) {
  const t = useTranslations('Swipe.flash.form');
  const te = useTranslations('Swipe.flash.errors');
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [state, run, sending] = useActionState(action, initialFormState);
  const [, startTransition] = useTransition();
  const [preview, setPreview] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  const busy = preparing || sending;
  const errors = state.fieldErrors ?? {};
  const audience = FLASH_AUDIENCES.find((one) => one === state.values?.audience) ?? 'DECK';
  const viewMode = FLASH_MODES.find((one) => one === state.values?.viewMode) ?? 'WINDOW';

  // A published Flash empties the form, the chosen file name and the preview of its photo.
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.status === 'success') {
      setPreview(null);
      setFileName(null);
    }
  }
  useEffect(() => {
    if (state.status === 'success') form.current?.reset();
  }, [state]);
  // Every preview has its address freed when it is replaced or the form goes.
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  function pick(file: File | undefined) {
    setLocal(null);
    setFileName(file ? file.name : null);
    setPreview(file ? URL.createObjectURL(file) : null);
  }

  // With JavaScript the photo is shrunk first and the form is sent from here; without it the
  // browser posts the form to the action as it is.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    setLocal(null);
    if (file instanceof File && file.size > 0) {
      setPreparing(true);
      try {
        data.set('file', await compressPhoto(file));
      } catch (error) {
        setPreparing(false);
        setLocal(
          error instanceof Error && error.message === 'Too big' ? te('tooBig') : te('notImage'),
        );
        return;
      }
      setPreparing(false);
    }
    startTransition(() => run(data));
  }

  const note = local ?? (state.status === 'error' ? state.message : undefined);

  return (
    <div className={styles.createLayout}>
      <aside className={styles.explain} aria-labelledby={`${id}-explain`}>
        <h3 id={`${id}-explain`} className={styles.explainTitle}>
          {t('explainTitle')}
        </h3>
        <ul className={styles.facts}>
          {(['ends', 'audience', 'unseen', 'capture', 'names'] as const).map((key) => (
            <li key={key}>{t(`facts.${key}`)}</li>
          ))}
        </ul>
      </aside>

      <form
        ref={form}
        action={run}
        onSubmit={submit}
        className={styles.form}
        aria-busy={busy || undefined}
        noValidate
      >
        {state.status === 'success' && state.message ? (
          <Alert tone="success">{state.message}</Alert>
        ) : null}
        {note ? <Alert tone="error">{note}</Alert> : null}

        <div className={styles.field}>
          <span className={styles.label}>{t('pick')}</span>
          <div className={styles.fileRow}>
            <input
              id={`${id}-file`}
              name="file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className={`visually-hidden ${styles.fileInput}`}
              aria-invalid={errors.file ? true : undefined}
              aria-describedby={`${id}-file-hint${errors.file ? ` ${id}-file-error` : ''}`}
              onChange={(event) => pick(event.target.files?.[0])}
            />
            <label
              htmlFor={`${id}-file`}
              className={`${buttonClassName({ variant: 'outline' })} ${styles.fileButton}`}
            >
              {fileName ? t('changePhoto') : t('choosePhoto')}
            </label>
            {fileName ? <span className={styles.fileName}>{fileName}</span> : null}
          </div>
          <p id={`${id}-file-hint`} className={styles.hint}>
            {t('pickHint')}
          </p>
          {errors.file ? (
            <p id={`${id}-file-error`} role="alert" className={styles.error}>
              {errors.file}
            </p>
          ) : null}
          {preview ? (
            // A local preview (blob: URL): next/image can't optimise it.
            // oxlint-disable-next-line nextjs/no-img-element
            <img src={preview} alt={t('preview')} className={styles.preview} />
          ) : null}
        </div>

        <Choice
          id={`${id}-audience`}
          name="audience"
          legend={t('audience.legend')}
          options={FLASH_AUDIENCES.map((value) => ({
            value,
            label: t(`audience.${value}.label`),
            hint: t(`audience.${value}.hint`),
          }))}
          value={audience}
          error={errors.audience}
        />
        <Choice
          id={`${id}-mode`}
          name="viewMode"
          legend={t('mode.legend')}
          options={FLASH_MODES.map((value) => ({
            value,
            label: t(`mode.${value}.label`),
            hint: t(`mode.${value}.hint`),
          }))}
          value={viewMode}
          error={errors.viewMode}
        />

        <fieldset className={styles.ticks}>
          <legend>{t('ticks')}</legend>
          <Checkbox
            name="consent"
            id={`${id}-consent`}
            label={t('consent')}
            error={errors.consent}
          />
          <Checkbox
            name="ackScreenshots"
            id={`${id}-screenshots`}
            label={t('screenshots')}
            error={errors.ackScreenshots}
          />
        </fieldset>

        <p className={styles.hint}>{t('teamNote')}</p>

        <button
          type="submit"
          className={buttonClassName({ variant: 'primary', block: true })}
          disabled={busy}
          aria-disabled={busy}
        >
          {busy ? t('sending') : t('submit')}
        </button>
        <output className="visually-hidden" aria-live="polite">
          {preparing ? t('preparing') : sending ? t('sending') : ''}
        </output>
      </form>
    </div>
  );
}

/** Radio buttons with a plain explanation each; `value` is the one chosen to start with. */
function Choice({
  id,
  name,
  legend,
  options,
  value,
  error,
}: {
  id: string;
  name: string;
  legend: string;
  options: { value: string; label: string; hint: string }[];
  value: string;
  error?: string;
}) {
  return (
    <fieldset className={styles.choice} aria-describedby={error ? `${id}-error` : undefined}>
      <legend>{legend}</legend>
      <div className={styles.choiceGrid}>
        {options.map((option) => (
          <div key={option.value} className={styles.option}>
            <input
              type="radio"
              id={`${id}-${option.value}`}
              name={name}
              value={option.value}
              defaultChecked={value === option.value}
              className={styles.radio}
              aria-describedby={`${id}-${option.value}-hint`}
            />
            <label htmlFor={`${id}-${option.value}`} className={styles.optionLabel}>
              <span className={styles.optionName}>{option.label}</span>
              <span id={`${id}-${option.value}-hint`} className={styles.hint}>
                {option.hint}
              </span>
            </label>
          </div>
        ))}
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
