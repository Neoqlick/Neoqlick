import { getTranslations } from 'next-intl/server';
import type { CSSProperties, ReactNode } from 'react';
import styles from './Skeleton.module.css';

/**
 * A loading page's frame: one polite "Loading" for screen readers (the shapes are hidden from
 * them) over the skeleton, which shows after 200 ms. Used by every `loading.tsx`.
 */
export async function LoadingRegion({ children }: { children: ReactNode }) {
  const t = await getTranslations('Common');
  return (
    <div className={styles.region}>
      <output className="visually-hidden">{t('loading')}</output>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

type SkeletonProps = {
  width?: CSSProperties['width'];
  height?: CSSProperties['height'];
  shape?: 'sm' | 'md' | 'lg' | 'pill' | 'round';
  className?: string;
  style?: CSSProperties;
};

/** One grey shape: a line of text (1em tall by default), an image, an avatar. */
export function Skeleton({
  width = '100%',
  height = '1em',
  shape,
  className,
  style,
}: SkeletonProps) {
  const classes = [styles.block, shape && shape !== 'sm' ? styles[shape] : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return <span className={classes} style={{ width, height, ...style }} />;
}

/** The page title and a lead under it, as `PageHeader` and `adult.pageTitle` space them. */
export function SkeletonTitle({ lead = true }: { lead?: boolean }) {
  return (
    <div className={styles.title}>
      <Skeleton width="min(20rem, 70%)" height="calc(var(--text-h1) * 1.15)" />
      {lead ? <Skeleton width="min(32rem, 90%)" height="1.4em" /> : null}
    </div>
  );
}
