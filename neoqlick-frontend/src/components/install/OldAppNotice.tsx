'use client';

import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { isInstalled } from '@/components/videochat/pwa';
import styles from './Install.module.css';

/** Closed until the app is opened again: the person still has to move to the new one. */
const KEY = 'neoqlick.old-app';

function shown(): boolean {
  try {
    return isInstalled() && sessionStorage.getItem(KEY) !== 'closed';
  } catch {
    return isInstalled();
  }
}

const noSubscribe = () => () => {};

/**
 * In an installed older app (Cruising, Swipe, Videochat or the portal's): Neoqlick is one app now,
 * with a link to it. In a browser tab it renders nothing.
 */
export function OldAppNotice({
  href,
  texts,
}: {
  /** The app host. */
  href: string;
  texts: { notice: string; open: string; close: string };
}) {
  const installed = useSyncExternalStore(noSubscribe, shown, () => false);
  const [closed, setClosed] = useState(false);

  function close() {
    setClosed(true);
    try {
      sessionStorage.setItem(KEY, 'closed');
    } catch {
      // A browser that keeps nothing: closed for this page.
    }
  }

  if (!installed || closed) return null;
  return (
    <section className={styles.strip} aria-label={texts.open} data-print="hide">
      <div className={styles.words}>
        <p>{texts.notice}</p>
      </div>
      <Button href={href} external size="sm">
        {texts.open}
      </Button>
      <button type="button" className={styles.close} aria-label={texts.close} onClick={close}>
        <Icon name="close" />
      </button>
    </section>
  );
}
