import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox, FormInput } from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { Checkbox } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AppLocale } from '@/i18n/routing';
import type { NotificationPreferences, PushDevice } from '@/lib/api/notifications';
import {
  appPushOffAction,
  notificationKindsAction,
  notificationSettingsAction,
  removeDeviceAction,
} from '@/app/[locale]/account/actions';
import { formatDateTime } from '@/lib/format';
import { isKnownKind, kindPushes, webApp, type ApiApp } from '@/lib/notifications';
import { webappUrl } from '@/lib/webapp-seo';
import { TimeZoneField } from './TimeZoneField';
import { localeFor } from '@/lib/locales';

/** An app's own page for turning push on for a device, on its host. */
function appSettingsUrl(app: ApiApp, locale: AppLocale): string {
  const name = webApp(app);
  return webappUrl(name, localeFor(name, locale), '/me/notifications');
}

/**
 * The account host's notification settings, below the emails: per app its push switch (it can
 * only be turned off here; turning it on is done in the app, whose service worker makes the
 * device) and the centre and push switch of each kind (a mandatory kind's centre switch is shown
 * on and disabled, with its reason), then quiet hours (off until turned on), the daily limit and
 * the list of devices with "Remove". Every form is a Server Action that parses its input with Zod.
 */
export async function CentreSettings({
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
  const { settings } = preferences;

  if (apps.length === 0) return null;
  return (
    <>
      {apps.map((app) => {
        const kinds = preferences.kinds.filter(
          (kind) => kind.app === app && isKnownKind(app, kind.kind),
        );
        const pushOn = preferences.apps[app].pushOn;
        return (
          <section key={app} className={styles.panel} aria-labelledby={`centre-${app}`}>
            <h2 id={`centre-${app}`} className={styles.panelTitle}>
              {t('appTitle', { app: appName(app) })}
            </h2>
            <p>{pushOn ? t('pushOn') : t('pushOff')}</p>
            {pushOn ? (
              <ActionForm action={appPushOffAction.bind(null, locale, app)}>
                <SubmitButton variant="secondary" size="sm" pendingLabel={tc('saving')}>
                  {t('pushTurnOff', { app: appName(app) })}
                </SubmitButton>
              </ActionForm>
            ) : (
              <p className={styles.muted}>
                <a href={appSettingsUrl(app, locale)}>{t('pushTurnOnIn', { app: appName(app) })}</a>
              </p>
            )}
            <ActionForm
              action={notificationKindsAction.bind(null, locale, app)}
              className={`${styles.form} ${styles.formNarrow}`}
            >
              {kinds.map((kind) => {
                const name = t(`kindNames.${app}.${kind.kind}` as never);
                return (
                  <fieldset key={kind.kind} className={styles.fieldset}>
                    <legend>{name}</legend>
                    {kind.mandatory ? (
                      <Checkbox
                        id={`centre-${app}-${kind.kind}`}
                        label={t('centre')}
                        hint={t('mandatory')}
                        defaultChecked
                        disabled
                      />
                    ) : (
                      <FormCheckbox
                        id={`centre-${app}-${kind.kind}`}
                        name={`centre:${kind.kind}`}
                        label={t('centre')}
                        defaultChecked={kind.centre}
                      />
                    )}
                    {kindPushes(app, kind.kind) ? (
                      <FormCheckbox
                        id={`push-${app}-${kind.kind}`}
                        name={`push:${kind.kind}`}
                        label={t('push')}
                        defaultChecked={kind.push}
                      />
                    ) : null}
                  </fieldset>
                );
              })}
              <div className={styles.actions}>
                <SubmitButton pendingLabel={tc('saving')}>{tc('save')}</SubmitButton>
              </div>
            </ActionForm>
          </section>
        );
      })}

      <section className={styles.panel} aria-labelledby="centre-quiet">
        <h2 id="centre-quiet" className={styles.panelTitle}>
          {t('quietTitle')}
        </h2>
        <p className={styles.muted}>{t('quietLead')}</p>
        <ActionForm
          action={notificationSettingsAction.bind(null, locale)}
          className={`${styles.form} ${styles.formNarrow}`}
        >
          <TimeZoneField stored={settings.timeZone} />
          <FormCheckbox
            name="quietEnabled"
            label={t('quietEnabled')}
            defaultChecked={settings.quietEnabled}
          />
          <div className={styles.row}>
            <FormInput
              name="quietFrom"
              type="time"
              label={t('quietFrom')}
              defaultValue={settings.quietFrom}
              required
            />
            <FormInput
              name="quietTo"
              type="time"
              label={t('quietTo')}
              defaultValue={settings.quietTo}
              required
            />
          </div>
          <FormInput
            name="dailyLimit"
            type="number"
            inputMode="numeric"
            min={5}
            max={100}
            label={t('limit')}
            hint={t('limitHint')}
            defaultValue={String(settings.dailyLimit)}
            required
          />
          <div className={styles.actions}>
            <SubmitButton pendingLabel={tc('saving')}>{tc('save')}</SubmitButton>
          </div>
        </ActionForm>
      </section>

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
                      app: appName(device.originApp),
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
