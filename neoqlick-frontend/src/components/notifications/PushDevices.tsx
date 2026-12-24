import { Button } from '@/components/ui/Button';
import { getTranslations } from 'next-intl/server';
import { ActionForm } from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AppLocale } from '@/i18n/routing';
import type { NotificationPreferences, PushDevice } from '@/lib/api/notifications';
import { appPushOffAction, removeDeviceAction } from '@/app/[locale]/account/actions';
import { BRAND } from '@/lib/brand';
import { formatDateTime } from '@/lib/format';
import { webApp, type ApiApp } from '@/lib/notifications';
import { webappUrl } from '@/lib/webapp-seo';
import { localeFor } from '@/lib/locales';
import matrix from './NotificationsMatrix.module.css';

/** An app's own page for turning push on for a device, on its host. */
function appSettingsUrl(app: ApiApp, locale: AppLocale): string {
  const name = webApp(app);
  return webappUrl(name, localeFor(name, locale), '/me/notifications');
}

/**
 * Below the matrix: per app whether its push is on (it can only be turned off here, with its own
 * button; turning it on is done in the app, whose service worker makes the device) and the list of
 * devices with "Remove". Each button is a Server Action that parses its input with Zod.
 */
export async function PushDevices({
  locale,
  preferences,
  apps,
  devices,
}: {
  locale: AppLocale;
  preferences: NotificationPreferences;
  apps: readonly ApiApp[];
  devices: PushDevice[] | null;
}) {
  const t = await getTranslations({ locale, namespace: 'Notifications.settings' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const appName = (app: ApiApp) => tapps(`apps.${webApp(app)}.name` as never);

  return (
    <>
      {apps.length > 0 ? (
        <section className={styles.panel} aria-labelledby="centre-push-apps">
          <h2 id="centre-push-apps" className={styles.panelTitle}>
            {t('pushAppsTitle')}
          </h2>
          <ul className={matrix.pushApps}>
            {apps.map((app) => {
              const pushOn = preferences.apps[app].pushOn;
              return (
                <li key={app} className={matrix.pushApp}>
                  <p>
                    <strong>{appName(app)}</strong>: {pushOn ? t('pushOn') : t('pushOff')}
                  </p>
                  {pushOn ? (
                    <ActionForm action={appPushOffAction.bind(null, locale, app)}>
                      <SubmitButton variant="secondary" size="sm" pendingLabel={tc('saving')}>
                        {t('pushTurnOff', { app: appName(app) })}
                      </SubmitButton>
                    </ActionForm>
                  ) : (
                    <Button href={appSettingsUrl(app, locale)} variant="link">
                      {t('pushTurnOnIn', { app: appName(app) })}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className={styles.panel} aria-labelledby="centre-devices">
        <h2 id="centre-devices" className={styles.panelTitle}>
          {t('devicesTitle')}
        </h2>
        <p className={styles.muted}>{t('devicesLead')}</p>
        {devices === null ? (
          <p>{t('devicesError')}</p>
        ) : devices.length === 0 ? (
          <p>{t('devicesNone')}</p>
        ) : (
          <ul>
            {devices.map((device) => (
              <li key={device.id}>
                <ActionForm action={removeDeviceAction.bind(null, locale, device.id)}>
                  <span>
                    {t('device', {
                      app: device.appHost ? BRAND.name : appName(device.originApp),
                      date: formatDateTime(device.createdAt, locale),
                    })}
                  </span>{' '}
                  <SubmitButton variant="secondary" size="sm" pendingLabel={tc('saving')}>
                    {t('remove')}
                  </SubmitButton>
                </ActionForm>
              </li>
            ))}
          </ul>
        )}
        <p className={styles.muted}>{t('deviceShows')}</p>
      </section>
    </>
  );
}
