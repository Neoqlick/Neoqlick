import { getTranslations } from 'next-intl/server';
import type { CSSProperties, ReactNode } from 'react';
import { Card } from './Card';
import styles from './Skeleton.module.css';

/**
 * A loading page's frame: one polite "Loading" for screen readers (the shapes are hidden from
 * them) over the skeleton, which shows after 200 ms. Used by every `loading.tsx`.
 */
export async function LoadingRegion({ children }: { children: ReactNode }) {
  const t = await getTranslations('Common');
  return (
    <div className={styles.region} aria-busy="true">
      <output className="visually-hidden">{t('loading')}</output>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

type SkeletonProps = {
  width?: CSSProperties['width'];
  height?: CSSProperties['height'];
  shape?: 'lg' | 'pill' | 'round';
  style?: CSSProperties;
};

/** One grey shape: a line of text (1em tall by default), an image, an avatar. */
export function Skeleton({ width = '100%', height = '1em', shape, style }: SkeletonProps) {
  const classes = [styles.block, shape ? styles[shape] : ''].filter(Boolean).join(' ');
  return <span className={classes} style={{ width, height, ...style }} />;
}

/** The page title and a lead under it, as `PageHeader` and `adult.pageTitle` space them. */
export function SkeletonTitle() {
  return (
    <div className={styles.title}>
      <Skeleton width="min(20rem, 70%)" height="calc(var(--text-h1) * 1.15)" />
      <Skeleton width="min(32rem, 90%)" height="1.4em" />
    </div>
  );
}

/**
 * A list of cards, as the empty-able lists of the signed-in screens draw them (a conversation, a
 * notification, a favourite): the same `Card` as the real rows, with a title line and short lines
 * under it, so the page does not move when the list arrives.
 */
export function SkeletonCards({ count = 4, lines = 1 }: { count?: number; lines?: number }) {
  return (
    <ul className={styles.cards}>
      {Array.from({ length: count }, (_, row) => (
        <Card as="li" compact bordered key={row}>
          <Skeleton width="min(14rem, 60%)" height="1.3rem" />
          {Array.from({ length: lines }, (_, line) => (
            <Skeleton
              key={line}
              width={line === 0 ? 'min(24rem, 90%)' : 'min(16rem, 70%)'}
              height="1rem"
            />
          ))}
        </Card>
      ))}
    </ul>
  );
}
