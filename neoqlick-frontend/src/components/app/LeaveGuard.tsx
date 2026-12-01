'use client';

import { useEffect, useRef } from 'react';
import { formSnapshot, isDirty, leavesPage } from '@/lib/form-dirty';
import { useFormState } from './ActionForm';

/** The guards on the page, so that one answer is the answer of all. */
const guards = new Set<() => void>();

/**
 * Put inside an `ActionForm`: asks before the person leaves with changes nobody saved (closing or
 * reloading the tab, following a link or sending a form marked `leavesPage`), and never when
 * nothing changed. A successful save is
 * the new "nothing changed"; a refusal keeps the changes, so it keeps the question too. A page with
 * several forms (Cruising's sections) has a guard in each: one click asks once, and leaving after
 * a yes is not asked again by the others, nor by the browser.
 */
export function LeaveGuard({ message }: { message: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const clean = useRef<string | null>(null);
  const state = useFormState();
  const saved = state.status === 'success';

  // The form is clean when it appears and again after each successful save (once the form has
  // taken the saved values, which is after this render).
  useEffect(() => {
    const form = marker.current?.closest('form');
    if (!form) return;
    const take = () => {
      clean.current = formSnapshot(form);
    };
    if (clean.current === null) {
      take();
      return;
    }
    if (saved) {
      const timer = window.setTimeout(take, 0);
      return () => window.clearTimeout(timer);
    }
  }, [saved, state]);

  useEffect(() => {
    const form = marker.current?.closest('form');
    if (!form) return;
    const dirty = () => clean.current !== null && isDirty(form, clean.current);
    const leave = () => {
      // They chose to leave: the page is left as it is, so the browser must not ask again.
      clean.current = formSnapshot(form);
    };
    guards.add(leave);
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!dirty()) return;
      event.preventDefault();
      // Some browsers still ask for a value.
      event.returnValue = '';
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      const anchor = target?.closest?.('a[href]');
      // A button that submits a form which takes the person elsewhere (`ActionForm leavesPage`).
      const leaving = target?.closest?.('button[type="submit"]')?.closest('form[data-leaves-page]');
      if ((!anchor && !leaving) || !dirty()) return;
      if (anchor && !leavesPage(anchor as HTMLAnchorElement, window.location)) return;
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        for (const guard of guards) guard();
      }
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      guards.delete(leave);
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [message]);

  return <span ref={marker} hidden />;
}
