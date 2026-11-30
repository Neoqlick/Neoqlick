import styles from './OnlineNow.module.css';

/** "N online now" under the landing's eyebrow: only above zero, so an empty room shows nothing. */
export function OnlineNow({ count, label }: { count: number | null; label: string }) {
  if (count === null || count <= 0) return null;
  return (
    <p className={styles.online} aria-live="polite">
      {label}
    </p>
  );
}
