'use client';

import { useEffect, useRef, useState } from 'react';
import { selectionText } from '@/lib/osm-admin';
import admin from '../cruising-admin.module.css';

/**
 * How many rows of the queue are ticked, said beside the buttons, and a warning past the limit of one
 * bulk action. The page refuses more than the limit again when the form is sent (and so does the
 * API): this only says it sooner, so without JavaScript nothing is lost.
 */
export function SelectionCount({
  max,
  template,
  overTemplate,
}: {
  max: number;
  /** "{count} of {max} selected" */
  template: string;
  /** "{count} selected: untick {extra}, the most is {max}" */
  overTemplate: string;
}) {
  const marker = useRef<HTMLOutputElement>(null);
  const [count, setCount] = useState(0);

  useEffect(() => {
    const form = marker.current?.closest('form');
    if (!form) return;
    const read = () => setCount(form.querySelectorAll('input[name="ids"]:checked').length);
    form.addEventListener('change', read);
    read();
    return () => form.removeEventListener('change', read);
  }, []);

  return (
    <output ref={marker} className={count > max ? admin.over : admin.count} aria-live="polite">
      {selectionText(count, max, template, overTemplate)}
    </output>
  );
}
