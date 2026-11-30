import type { ReactNode } from 'react';
import type { CityText } from '@/content/cities';
import styles from './CityContent.module.css';

/** The two short paragraphs under a city's title. */
export function CityIntro({ paragraphs }: { paragraphs: CityText['intro'] }) {
  return (
    <div className={styles.intro}>
      {paragraphs.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </div>
  );
}

/** A titled block of the city's text; the title names it for assistive technology. */
export function CityBlock({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.block} aria-labelledby={id}>
      <h2 id={id} className={styles.blockTitle}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function CityNotes({ notes }: { notes: CityText['safety'] }) {
  return (
    <ul className={styles.notes}>
      {notes.map(({ title, text }) => (
        <li key={title} className={styles.note}>
          <h3 className={styles.noteTitle}>{title}</h3>
          <p>{text}</p>
        </li>
      ))}
    </ul>
  );
}

/** Questions as details/summary: what is rendered is what the FAQPage JSON-LD carries. */
export function CityFaq({ faq }: { faq: CityText['faq'] }) {
  return (
    <div className={styles.faq}>
      {faq.map(({ q, a }) => (
        <details key={q} className={styles.faqItem}>
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
    </div>
  );
}

/** A pill-shaped link list (types, nearby cities); each item is already a link. */
export function CityChips({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav aria-label={label}>
      <ul className={styles.types}>{children}</ul>
    </nav>
  );
}

export { styles as cityContentStyles };
