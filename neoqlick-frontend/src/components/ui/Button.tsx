import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Link } from '@/i18n/navigation';
import { buttonClassName, type ButtonSize, type ButtonVariant } from './buttonStyles';

export type { ButtonSize, ButtonVariant };

type CommonProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A row of a menu or drawer: full width. */
  menuRow?: boolean;
  /** On a dark surface. */
  onDark?: boolean;
  className?: string;
  children: ReactNode;
};

/**
 * A round button with only an icon: it has no text, so it must have an accessible name. Without
 * `iconOnly` the label is the text (and an `aria-label` is still allowed).
 */
type IconOnly = { iconOnly: true; 'aria-label': string } | { iconOnly?: false };

type ButtonAsButton = CommonProps &
  IconOnly &
  Omit<ComponentPropsWithRef<'button'>, keyof CommonProps | 'aria-label'> & {
    'aria-label'?: string;
    href?: undefined;
  };

type ButtonAsLink = CommonProps &
  IconOnly &
  Omit<ComponentPropsWithRef<'a'>, keyof CommonProps | 'href' | 'aria-label'> & {
    'aria-label'?: string;
    href: string;
    /** Passed to the locale-aware link: false for a page that is not to be fetched ahead. */
    prefetch?: boolean;
    /** Treat href as an external/absolute URL (mailto:, https:) and skip locale-aware routing. */
    external?: boolean;
  };

export type ButtonProps = ButtonAsButton | ButtonAsLink;

export function isExternalHref(href: string): boolean {
  return /^(https?:|mailto:|tel:)/.test(href);
}

/**
 * Brand button. With `href` it renders a locale-aware `<Link>` (internal paths such as `/contact`)
 * or a plain `<a>` for external URLs; otherwise a `<button>` (type defaults to "button").
 */
export function Button(props: ButtonProps) {
  if (props.href !== undefined) {
    const {
      variant,
      size,
      menuRow,
      onDark,
      iconOnly,
      className,
      children,
      href,
      external,
      prefetch,
      ...rest
    } = props;
    const classes = buttonClassName({ variant, size, menuRow, onDark, iconOnly, className });
    if (external || isExternalHref(href)) {
      return (
        <a href={href} className={classes} {...rest}>
          {children}
        </a>
      );
    }
    return (
      <Link href={href} prefetch={prefetch} className={classes} {...rest}>
        {children}
      </Link>
    );
  }

  const {
    variant,
    size,
    menuRow,
    onDark,
    iconOnly,
    className,
    children,
    type = 'button',
    ...rest
  } = props;
  return (
    <button
      type={type}
      className={buttonClassName({ variant, size, menuRow, onDark, iconOnly, className })}
      {...rest}
    >
      {children}
    </button>
  );
}
