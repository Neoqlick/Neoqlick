import type { HTMLAttributes } from 'react';
import styles from './Page.module.css';

/** The page widths, as the `--page-*` tokens ("Page layout" in the architecture). */
export type PageWidth = 'card' | 'narrow' | 'default' | 'wide';

type PageProps = HTMLAttributes<HTMLElement> & {
  /** `card`: one centred card; `narrow`: one column; `default`: the usual page; `wide`: room. */
  width: PageWidth;
  as?: 'div' | 'section' | 'article';
  /** A `default` page that is a single `narrow` column below 64rem (a list beside a chat). */
  narrowFirst?: boolean;
};

/**
 * Every page's container. It is as wide as its token; a `card`, a `narrow` column and a `default`
 * page are centred in the frame, and a `wide` page starts on the header's edge, so no page picks a
 * width or a position of its own. `data-page` names the width for the layout checks.
 */
export function Page({ width, as: Tag = 'div', narrowFirst, className, ...rest }: PageProps) {
  const classes = [
    styles.page,
    styles[width],
    narrowFirst && width === 'default' ? styles.narrowFirst : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Tag
      {...rest}
      className={classes}
      data-page={width}
      data-narrow-first={narrowFirst && width === 'default' ? '' : undefined}
    />
  );
}
