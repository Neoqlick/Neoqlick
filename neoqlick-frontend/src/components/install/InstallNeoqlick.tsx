'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { isInstalled, isIosNotInstalled } from '@/components/videochat/pwa';
import styles from './Install.module.css';

/** Chrome's install prompt event (not in TypeScript's DOM types). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Closed once on this browser, it does not come back. Nothing of the person is in it. */
const KEY = 'neoqlick.install';

function wasClosed(): boolean {
  try {
    return localStorage.getItem(KEY) === 'closed';
  } catch {
    return false;
  }
}

const noSubscribe = () => () => {};

export type InstallTexts = { title: string; ios: string; button: string; close: string };

/**
 * The one invitation to install Neoqlick, on the app host: the browser's own prompt where it offers
 * one, the two steps on an iPhone, and nothing where it is installed, cannot be or was closed. The
 * texts come from the server, so the page carries no messages for it.
 */
export function InstallNeoqlick({ texts }: { texts: InstallTexts }) {
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [gone, setGone] = useState(false);
  // False on the server, so the first render matches.
  const closed = useSyncExternalStore(noSubscribe, wasClosed, () => true);
  const ios = useSyncExternalStore(noSubscribe, isIosNotInstalled, () => false);

  useEffect(() => {
    if (isInstalled()) return;
    const onPrompt = (event: Event) => {
      // Without this Chrome may show its own banner over the bar.
      event.preventDefault();
      setPrompt(event as InstallPromptEvent);
    };
    const onInstalled = () => setGone(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  function close() {
    setGone(true);
    try {
      localStorage.setItem(KEY, 'closed');
    } catch {
      // A browser that keeps nothing: closed for this page.
    }
  }

  async function install() {
    if (!prompt) return;
    // A prompt can be used once; said no to, the browser offers another later.
    setPrompt(null);
    try {
      await prompt.prompt();
      if ((await prompt.userChoice).outcome === 'accepted') setGone(true);
    } catch {
      // The browser withdrew it: nothing to install now.
    }
  }

  if (closed || gone || (!prompt && !ios)) return null;
  return (
    <section className={styles.strip} aria-label={texts.title} data-print="hide">
      <div className={styles.words}>
        <p className={styles.title}>{texts.title}</p>
        {prompt ? null : <p>{texts.ios}</p>}
      </div>
      {prompt ? (
        <Button type="button" size="sm" onClick={() => void install()}>
          {texts.button}
        </Button>
      ) : null}
      <button type="button" className={styles.close} aria-label={texts.close} onClick={close}>
        <Icon name="close" />
      </button>
    </section>
  );
}
