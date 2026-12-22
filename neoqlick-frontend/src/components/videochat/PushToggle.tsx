'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { Alert } from '@/components/ui/Alert';
import type { AppLocale } from '@/i18n/routing';
import { Button } from '@/components/ui/Button';
import {
  pushOffAction,
  pushStatusAction,
  pushSubscribeAction,
  pushUnsubscribeAction,
} from '@/app/[locale]/videochat/push-actions';
import { withPushLock } from '@/lib/push-lock';
import { isIosNotInstalled } from './pwa';

type Subscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale: AppLocale;
  /** The browser's IANA zone, for quiet hours and the daily limit (only ever the browser's). */
  timeZone?: string;
};

/**
 * `on`: push is on and this browser's own endpoint is stored for the account and the app.
 * `offHere`: push is on for the account but this endpoint is not stored (removed from the list, a
 * shared browser used by another account, gone at the push service, permission withdrawn): it is
 * added back only when the person presses the button. `off`: push is off for the account.
 */
type State = 'loading' | 'unsupported' | 'ios' | 'denied' | 'off' | 'offHere' | 'on';

/** The browser's own time zone name, or nothing when it does not say. */
function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** The app host's worker, which the three apps share. */
const SHARED_WORKER = '/app-sw.js';

/** VAPID keys come base64url-encoded; pushManager.subscribe wants the raw bytes. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4))
    .replaceAll('-', '+')
    .replaceAll('_', '/');
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function supported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/**
 * Notifications on this device (Web Push): registers the app's service worker, subscribes with
 * the server's key and stores the subscription. The video chat's by default ("someone is there");
 * Swipe and Cruising pass their own worker, actions and texts.
 *
 * It reconciles with the server on load and never subscribes by itself: with the app's push on and
 * this browser's endpoint not stored for the account (asked of the server with the endpoint) it says "off on this device" and waits for the button; with
 * the app's push off it drops this browser's subscription and shows off.
 *
 * On the app host (`shared`) the browser has one subscription for the three apps, so this switch is
 * the app's alone: off turns the app's push off and leaves the subscription, and nothing here drops
 * one that another app may be using.
 */
export function PushToggle({
  publicKey,
  locale,
  serviceWorker = '/videochat-sw.js',
  namespace = 'Videochat.push',
  subscribeAction = pushSubscribeAction,
  unsubscribeAction = pushUnsubscribeAction,
  statusAction = pushStatusAction,
  offAction = pushOffAction,
  pushOn,
  shared = false,
  older = null,
}: {
  publicKey: string;
  locale: AppLocale;
  /** The app's push switch for the account, from the server; null when it could not be read. */
  pushOn: boolean | null;
  serviceWorker?: string;
  namespace?: 'Videochat.push' | 'Swipe.push' | 'Cruising.push';
  /** `firstEnable` is true when the app's push was off: the app may then turn its own kind on. */
  subscribeAction?: (input: Subscription, firstEnable?: boolean) => Promise<{ ok: boolean }>;
  unsubscribeAction?: (endpoint: string) => Promise<{ ok: boolean }>;
  /** Whether this exact endpoint is stored for the account and the app (null: could not tell). */
  statusAction?: (endpoint: string) => Promise<{ stored: boolean | null }>;
  /** The page is on the app host, as the server says. */
  shared?: boolean;
  /** Turns the app's push off for the account: what off means on the app host. */
  offAction?: () => Promise<{ ok: boolean }>;
  /** Shown while push is on: the devices of the apps' own hosts, to remove. */
  older?: ReactNode;
}) {
  const t = useTranslations(namespace);
  const tn = useTranslations('Notifications.push');
  const [state, setState] = useState<State>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let next: State;
      if (!supported()) next = isIosNotInstalled() ? 'ios' : 'unsupported';
      else if (Notification.permission === 'denied') next = 'denied';
      else {
        const registration = await navigator.serviceWorker.getRegistration('/');
        const subscription = await registration?.pushManager.getSubscription();
        if (pushOn) {
          const stored = subscription
            ? (await statusAction(subscription.endpoint).catch(() => ({ stored: null }))).stored
            : false;
          // An answer that could not be had keeps the device as on: it is not "not stored".
          next = subscription && stored !== false ? 'on' : 'offHere';
        } else if (pushOn === null) {
          // The switch could not be read: show what the browser has and change nothing. A
          // subscription the server says is not stored is not offered as on.
          const stored = subscription
            ? (await statusAction(subscription.endpoint).catch(() => ({ stored: null }))).stored
            : false;
          next = subscription && stored !== false ? 'on' : 'off';
        } else {
          // Off for the account: this browser keeps no subscription of its own (the app host's is
          // the other apps' too).
          if (!shared) await subscription?.unsubscribe().catch(() => false);
          next = 'off';
        }
      }
      if (!cancelled) setState(next);
    })().catch(() => {
      if (!cancelled) setState('unsupported');
    });
    return () => {
      cancelled = true;
    };
  }, [pushOn, statusAction, shared]);

  async function enable() {
    setBusy(true);
    setError(false);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        if (permission === 'denied') setState('denied');
        return;
      }
      const registration = await navigator.serviceWorker.register(
        shared ? SHARED_WORKER : serviceWorker,
        { scope: '/' },
      );
      await navigator.serviceWorker.ready;
      const ok = await withPushLock(() => subscribe(registration));
      if (ok) setState('on');
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  /** Stores this browser's subscription, made now if there is none; false when it was refused. */
  async function subscribe(registration: ServiceWorkerRegistration): Promise<boolean> {
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      }));
    const json = subscription.toJSON();
    const result = await subscribeAction(
      {
        endpoint: json.endpoint ?? subscription.endpoint,
        keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
        locale,
        timeZone: browserTimeZone(),
      },
      pushOn === false,
    );
    // One that was there before may be another app's device on the app host.
    if (!result.ok && (!shared || !existing)) await subscription.unsubscribe();
    return result.ok;
  }

  async function disable() {
    setBusy(true);
    setError(false);
    try {
      if (shared) {
        if ((await offAction()).ok) setState('off');
        else setError(true);
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await unsubscribeAction(subscription.endpoint);
        await subscription.unsubscribe();
      }
      setState(pushOn ? 'offHere' : 'off');
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (state === 'loading') return null;
  return (
    <div>
      {state === 'on' ? <p>{t('on')}</p> : null}
      {state === 'offHere' ? <p>{tn('offHere')}</p> : null}
      {state === 'unsupported' ? <p>{t('unsupported')}</p> : null}
      {state === 'ios' ? <p>{shared ? tn('iosShared') : t('iosInstall')}</p> : null}
      {state === 'denied' ? <p>{t('denied')}</p> : null}
      {error ? <Alert tone="error">{t('error')}</Alert> : null}
      {state === 'off' || state === 'offHere' ? (
        <Button type="button" variant="primary" onClick={enable} disabled={busy}>
          {busy ? t('working') : state === 'offHere' ? tn('enableHere') : t('enable')}
        </Button>
      ) : null}
      {state === 'on' ? (
        <Button type="button" variant="secondary" onClick={disable} disabled={busy}>
          {busy ? t('working') : shared ? tn('turnOff') : t('disable')}
        </Button>
      ) : null}
      {state === 'on' ? older : null}
    </div>
  );
}
