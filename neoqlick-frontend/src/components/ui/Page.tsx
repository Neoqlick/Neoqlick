import type { HTMLAttributes } from 'react';
import styles from './Page.module.css';

/** The page widths, as the `--page-*` tokens ("Page layout" in the architecture). */
export type PageWidth = 'card' | 'narrow' | 'default' | 'wide';

type PageProps = HTMLAttributes<HTMLElement> & {
  /** `card`: one centred card; `narrow`: one column; `default`: the usual page; `wide`: room. */
  width: PageWidth;
  as?: 'div' | 'section' | 'article';
};

/**
 * Every page's container. It is as wide as its token and starts on the frame's left edge, the
 * same as the header and the title, so no page picks a width or a position of its own. Only a
 * `card` is centred. `data-page` names the width for the layout checks.
 */
export function Page({ width, as: Tag = 'div', className, ...rest }: PageProps) {
  const classes = [styles.page, styles[width], className ?? ''].filter(Boolean).join(' ');
  return <Tag {...rest} className={classes} data-page={width} />;
}
