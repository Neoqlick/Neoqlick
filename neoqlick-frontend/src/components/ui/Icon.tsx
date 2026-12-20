import { ICONS, type IconName } from './icons';
import styles from './Icon.module.css';

export type { IconName };

type IconProps = {
  name: IconName;
  /** `sm` 16 px, `md` 20 px, `lg` 24 px, `xl` 32 px. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /**
   * What the icon says when no text beside it does (an icon-only button names itself by its own
   * label, not here). Without it the icon is decoration and hidden from screen readers.
   */
  label?: string;
  className?: string;
};

/** One of the icons of `icons.ts`: a 24 px box, a 2 px round stroke, the colour of the text. */
export function Icon({ name, size = 'md', label, className }: IconProps) {
  return (
    <svg
      className={[styles.icon, styles[size], className].filter(Boolean).join(' ')}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}
