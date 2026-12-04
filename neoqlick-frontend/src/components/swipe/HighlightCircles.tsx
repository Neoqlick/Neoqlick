'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import type { SiteLocale } from '@/i18n/routing';
import type { HighlightCircle } from '@/lib/swipe-highlights';
import { HighlightCover } from './HighlightCover';
import { HighlightEditor } from './HighlightEditor';
import styles from './Highlights.module.css';

type HighlightCirclesProps = {
  locale: SiteLocale;
  /** The person's Destacados this viewer may see (`flashHighlights`), in the author's order. */
  circles: HighlightCircle[];
  /** The viewer's own page: a "New" circle and a "…" on each circle to edit it. */
  mine: boolean;
  /** `/<locale>` on the Swipe host, `/<locale>/swipe` elsewhere: where `highlight/<id>` lives. */
  base: string;
};

/**
 * The row of Destacado circles above the photos (6.2.1.20 item 8): the cover and the name of each.
 * A circle is a plain `<a>` to `highlight/<id>`: the viewer is always a full page load, like the
 * Flash viewer, never a client navigation carrying a page's scripts. On one's own page there is a
 * "New" circle (it opens the Archive screen to choose Flashes) and each circle has a "…" for its editor.
 */
export function HighlightCircles({ locale, circles, mine, base }: HighlightCirclesProps) {
  const t = useTranslations('Swipe.highlights');
  const [editing, setEditing] = useState<HighlightCircle | null>(null);
  const menuRefs = useRef(new Map<string, HTMLButtonElement>());
  if (circles.length === 0 && !mine) return null;

  function closeEditor() {
    const id = editing?.id;
    setEditing(null);
    // The focus goes back to the "…" that opened it (the browser did, but the dialog is gone).
    if (id) requestAnimationFrame(() => menuRefs.current.get(id)?.focus());
  }

  return (
    <section className={styles.circles} aria-labelledby="swipe-highlights-title">
      <h2 id="swipe-highlights-title" className={styles.circlesTitle}>
        {t('title')}
      </h2>
      <ul className={styles.row}>
        {circles.map((circle) => (
          <li key={circle.id} className={styles.circleItem}>
            <a
              href={`${base}/highlight/${encodeURIComponent(circle.id)}`}
              className={styles.circleLink}
              aria-label={t('circleLabel', { title: circle.title, count: circle.count })}
            >
              <HighlightCover
                src={`${base}/highlight-cover/${encodeURIComponent(circle.id)}`}
                title={circle.title}
              />
              <span className={styles.circleTitle} aria-hidden="true">
                {circle.title}
              </span>
            </a>
            {mine ? (
              <button
                type="button"
                className={styles.circleMenu}
                aria-label={t('editLabel', { title: circle.title })}
                aria-haspopup="dialog"
                ref={(node) => {
                  if (node) menuRefs.current.set(circle.id, node);
                  else menuRefs.current.delete(circle.id);
                }}
                onClick={() => setEditing(circle)}
              >
                <span aria-hidden="true">…</span>
              </button>
            ) : null}
          </li>
        ))}
        {mine ? (
          <li className={styles.circleItem}>
            <a href={`${base}/archive?select=1`} className={styles.circleLink}>
              <span className={styles.newCircle} aria-hidden="true">
                +
              </span>
              <span className={styles.circleTitle}>{t('new')}</span>
            </a>
          </li>
        ) : null}
      </ul>
      {editing ? (
        <HighlightEditor locale={locale} highlight={editing} base={base} onClose={closeEditor} />
      ) : null}
    </section>
  );
}
