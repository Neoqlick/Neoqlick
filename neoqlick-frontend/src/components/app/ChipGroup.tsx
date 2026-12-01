'use client';

import { useId, useState } from 'react';
import fieldStyles from '@/components/ui/Field.module.css';
import { useFormState } from './ActionForm';
import styles from './ChipGroup.module.css';

type Option = { value: string; label: string };

type ChipGroupProps = {
  name: string;
  legend: string;
  options: Option[];
  /** More choices under their own title, with the same name, limit and counter. */
  more?: { title: string; hint?: string; options: Option[] };
  defaultValues?: string[];
  /** At most this many can be chosen: the rest are disabled until one is unchosen. */
  max: number;
  /** One counter, announced politely as it changes: `{count}` and `{max}` are filled in. */
  counterText: string;
  /** A line under the counter (what the group is for). */
  hint?: string;
  className?: string;
};

/**
 * A group of choices drawn as chips, each one a real checkbox (keyboard, screen readers and forms
 * work as for any checkbox). After a refusal the chosen ones come back from the action's echoed
 * values. One counter says how many are chosen; it is a polite live region.
 */
export function ChipGroup({
  name,
  legend,
  options,
  more,
  defaultValues = [],
  max,
  counterText,
  hint,
  className,
}: ChipGroupProps) {
  const state = useFormState();
  const id = useId();
  // After a refusal the chosen ones are the echoed ones; otherwise the page's own. The boxes are
  // uncontrolled (the form's reset after an action puts back their defaults, as for any field), so
  // the state that disables the rest follows the same source.
  const echoed = state.values ? (state.values[name]?.split('\n').filter(Boolean) ?? []) : null;
  const initial = echoed ?? defaultValues;
  const source = initial.join('\n');
  const [chosen, setChosen] = useState<string[]>(initial);
  // A new answer (or new defaults from the page) starts the group over from that source.
  const [seen, setSeen] = useState({ source, state });
  if (seen.source !== source || seen.state !== state) {
    setSeen({ source, state });
    setChosen(initial);
  }
  const full = chosen.length >= max;
  const error = state.fieldErrors?.[name];

  const chips = (list: Option[]) => (
    <ul className={styles.chips}>
      {list.map((option) => {
        const checked = chosen.includes(option.value);
        return (
          <li key={option.value}>
            <label className={styles.chip}>
              <input
                type="checkbox"
                name={name}
                value={option.value}
                className={styles.input}
                defaultChecked={initial.includes(option.value)}
                disabled={!checked && full}
                onChange={(event) =>
                  setChosen((now) =>
                    event.target.checked
                      ? [...now, option.value]
                      : now.filter((value) => value !== option.value),
                  )
                }
              />
              <span className={styles.face}>{option.label}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );

  return (
    <fieldset
      className={className ?? fieldStyles.fieldset}
      aria-describedby={[hint ? `${id}-hint` : '', `${id}-count`, error ? `${id}-error` : '']
        .filter(Boolean)
        .join(' ')}
    >
      <legend>{legend}</legend>
      {hint ? (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {chips(options)}
      {more ? (
        <fieldset
          aria-describedby={more.hint ? `${id}-more-hint` : undefined}
          className={styles.more}
        >
          <legend className={styles.moreTitle}>{more.title}</legend>
          {more.hint ? (
            <p id={`${id}-more-hint`} className={styles.hint}>
              {more.hint}
            </p>
          ) : null}
          {chips(more.options)}
        </fieldset>
      ) : null}
      <p id={`${id}-count`} className={styles.counter} aria-live="polite">
        {counterText.replace('{count}', String(chosen.length)).replace('{max}', String(max))}
      </p>
      {error ? (
        <p id={`${id}-error`} role="alert" className={fieldStyles.error}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
