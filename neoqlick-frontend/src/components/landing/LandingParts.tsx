import type { ReactNode } from 'react';
import styles from './Landing.module.css';

/** The 18+ apps' landing: the hero (text, then illustration) and what follows, in one column. */
export function LandingPage({ children }: { children: ReactNode }) {
  return <div className={styles.page}>{children}</div>;
}

/**
 * The landing's hero: its text (the page header, with the notice before the first action) and,
 * beside it from 64rem and below it on phones, the app's illustration.
 */
export function LandingHero({ art, children }: { art: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.hero}>
      <div className={styles.copy}>{children}</div>
      <div className={styles.art} aria-hidden="true">
        {art}
      </div>
    </section>
  );
}

/**
 * The compact 18+ notice: one tinted box with the app's age mark. Always visible, never collapsed or
 * dismissed, and placed before the landing's first action.
 */
export function AdultNotice({
  badge,
  title,
  children,
}: {
  /** The app's own "18+" badge text (its `adultBadge` message). */
  badge: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.notice} role="note">
      <span className={styles.noticeIcon} aria-hidden="true">
        {badge}
      </span>
      <p className={styles.reset}>
        <strong>{title}.</strong> {children}
      </p>
    </div>
  );
}

type Step = { title: string; body: string };

/** "How it works": numbered cards. */
export function LandingSteps({ title, steps }: { title: string; steps: Step[] }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.title}>{title}</h2>
      {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role when list-style is none */}
      <ol className={`${styles.reset} ${styles.steps}`} role="list">
        {steps.map((step, index) => (
          <li key={step.title} className={styles.step}>
            <span className={styles.stepNumber} aria-hidden="true">
              {index + 1}
            </span>
            <h3 className={styles.stepTitle}>{step.title}</h3>
            <p>{step.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Safety and respect: a short list of ticked lines. */
export function LandingPoints({
  title,
  points,
  children,
}: {
  title: string;
  points: string[];
  children?: ReactNode;
}) {
  return (
    <section className={styles.section}>
      <h2 className={styles.title}>{title}</h2>
      {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role when list-style is none */}
      <ul className={`${styles.reset} ${styles.points}`} role="list">
        {points.map((point) => (
          <li key={point} className={styles.point}>
            <svg
              className={styles.pointIcon}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              <circle cx="12" cy="12" r="10" strokeOpacity="0.35" />
              <path d="M7.5 12.5l3 3 6-6.5" />
            </svg>
            <span>{point}</span>
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}

type Feature = { title: string; body: string };

/** What sets the app apart: three cards across on desktop, each marked with the brand's symbol. */
export function LandingFeatures({ title, features }: { title: string; features: Feature[] }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.title}>{title}</h2>
      {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role when list-style is none */}
      <ul className={`${styles.reset} ${styles.features}`} role="list">
        {features.map((feature) => (
          <li key={feature.title} className={styles.feature}>
            <svg
              className={styles.featureMark}
              viewBox="0 0 64 64"
              aria-hidden="true"
              focusable="false"
            >
              <circle cx="24" cy="32" r="18" fill="var(--color-brand)" />
              <circle cx="40" cy="32" r="18" fill="var(--color-accent)" />
              <path
                d="M32 16.1A18 18 0 0 1 32 47.9A18 18 0 0 1 32 16.1Z"
                fill="var(--color-grape)"
                stroke="var(--color-grape)"
                strokeWidth="0.6"
              />
            </svg>
            <h3 className={styles.featureTitle}>{feature.title}</h3>
            <p>{feature.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Question = { q: string; a: string };

/** The FAQ at the full measure of the page. */
export function LandingFaq({ title, questions }: { title: string; questions: Question[] }) {
  return (
    <section className={styles.section}>
      <h2 className={styles.title}>{title}</h2>
      <div className={styles.faq}>
        {questions.map(({ q, a }) => (
          <details key={q} className={styles.faqItem}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export { styles as landingStyles };
