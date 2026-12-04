'use client';

import { useState } from 'react';
import { initialOf } from '@/lib/swipe-highlights';
import styles from './Highlights.module.css';

/**
 * The cover of a Destacado, round. The cover comes through the website's own route with the
 * Destacado's access: when the viewer may not see it (or it has none) the route answers 404 and the
 * circle draws the name's initial instead, so a circle never shows what the viewer may not see.
 */
export function HighlightCover({
  src,
  title,
  size = '4.5rem',
}: {
  src: string | null;
  title: string;
  size?: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={styles.cover} style={{ width: size, height: size }} aria-hidden="true">
      {src && !failed ? (
        // A private image through the BFF route: next/image cannot optimise it.
        // oxlint-disable-next-line nextjs/no-img-element
        <img
          src={src}
          alt=""
          className={styles.coverImage}
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className={styles.coverInitial}>{initialOf(title)}</span>
      )}
    </span>
  );
}
