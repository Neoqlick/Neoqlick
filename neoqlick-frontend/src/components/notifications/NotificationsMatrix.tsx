import { getTranslations } from 'next-intl/server';
import {
  ActionForm,
  FormCheckbox,
  FormInput,
  FormMessage,
  FormSwitch,
} from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { Switch } from '@/components/ui/Switch';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AppLocale } from '@/i18n/routing';
import { accountNotificationsAction } from '@/app/[locale]/account/actions';
import type { NotificationPreferences } from '@/lib/api/notifications';
import { isKnownKind, kindPushes, webApp, type ApiApp } from '@/lib/notifications';
import { TimeZoneField } from './TimeZoneField';
import matrix from './NotificationsMatrix.module.css';

/** What the person has of each app that has its own emails (Cruising's and Swipe's). */
export type AppEmails = {
  /** `showVisits` is null when the API did not answer: the switch is then not shown nor sent. */
  cruising: { emailAlerts: boolean; favoriteEmails: boolean; showVisits: boolean | null } | null;
  swipe: { emailAlerts: boolean } | null;
};

/**
 * The account's notification settings as one form with one save: per app its emails, then a table
 * with a row per event and two columns, "Centre" and "Push" (a switch each), then the quiet hours
 * and the daily limit. A switch that cannot change says why under itself: a mandatory event's
 * centre is "Required", and an app whose push is off has its push switches locked (they keep what
 * was saved: a hidden field sends it back, so a save never turns them off). The action splits the
 * form back into the parts the API has always had.
 */
export async function NotificationsMatrix({
  locale,
  preferences,
  apps,
  emails,
}: {
  locale: AppLocale;
  /** Null when the centre's settings could not be loaded: the emails are still offered. */
  preferences: NotificationPreferences | null;
  apps: readonly ApiApp[];
  emails: AppEmails;
}) {
  const t = await getTranslations({ locale, namespace: 'Notifications.settings' });
  const ta = await getTranslations({ locale, namespace: 'AccountSite.notifications' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  const appName = (app: ApiApp) => tapps(`apps.${webApp(app)}.name` as never);
  const settings = preferences?.settings ?? null;
  // Cruising and Swipe have their own emails even when the centre has no kind of theirs yet.
  const shown = (['CRUISING', 'SWIPE', 'VIDEOCHAT'] as const).filter(
    (app) =>
      apps.includes(app) ||
      (app === 'CRUISING' && emails.cruising) ||
      (app === 'SWIPE' && emails.swipe),
  );
  const parts = [
    ...(preferences ? ['settings'] : []),
    ...(preferences ? shown.filter((app) => apps.includes(app)).map((app) => `kinds:${app}`) : []),
    ...(emails.cruising ? ['cruising'] : []),
    ...(emails.swipe ? ['swipe'] : []),
  ];

  return (
    <ActionForm
      action={accountNotificationsAction.bind(null, locale)}
      className={styles.stack}
      hideMessage
    >
      {parts.map((part) => (
        <input key={part} type="hidden" name="part" value={part} />
      ))}

      {preferences ? null : <p className={styles.muted}>{t('loadError')}</p>}

      {shown.map((app) => {
        const kinds = (preferences?.kinds ?? []).filter(
          (kind) => kind.app === app && isKnownKind(app, kind.kind),
        );
        const pushOn = preferences?.apps[app].pushOn ?? false;
        const title = `centre-${app}`;
        const anyMandatory = kinds.some((kind) => kind.mandatory);
        return (
          <section
            key={app}
            className={`${styles.panel} ${matrix.app} ${settings ? '' : app === shown[shown.length - 1] ? matrix.hasSaveBar : ''}`}
            aria-labelledby={title}
          >
            <h2 id={title} className={styles.panelTitle}>
              {t('appTitle', { app: appName(app) })}
            </h2>

            {app === 'CRUISING' && emails.cruising ? (
              <fieldset className={matrix.emails}>
                <legend>{t('emailsTitle')}</legend>
                <FormCheckbox
                  name="cruising/emailAlerts"
                  label={ta('cruisingEmailAlerts')}
                  defaultChecked={emails.cruising.emailAlerts}
                />
                <FormCheckbox
                  name="cruising/favoriteEmails"
                  label={ta('cruisingFavoriteEmails')}
                  defaultChecked={emails.cruising.favoriteEmails}
                />
                {emails.cruising.showVisits !== null ? (
                  <>
                    <input type="hidden" name="cruising/showVisitsShown" value="on" />
                    <FormCheckbox
                      name="cruising/showVisits"
                      label={ta('cruisingShowVisits')}
                      defaultChecked={emails.cruising.showVisits}
                    />
                  </>
                ) : null}
              </fieldset>
            ) : null}
            {app === 'SWIPE' && emails.swipe ? (
              <fieldset className={matrix.emails}>
                <legend>{t('emailsTitle')}</legend>
                <FormCheckbox
                  name="swipe/emailAlerts"
                  label={ta('swipeEmailAlerts')}
                  defaultChecked={emails.swipe.emailAlerts}
                />
              </fieldset>
            ) : null}

            {kinds.length > 0 ? (
              <>
                <table className={matrix.table}>
                  <caption className="visually-hidden">
                    {t('appTitle', { app: appName(app) })}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('eventColumn')}</th>
                      <th scope="col">{t('centreColumn')}</th>
                      <th scope="col">{t('pushColumn')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kinds.map((kind) => {
                      const event = t(`kindNames.${app}.${kind.kind}` as never);
                      const label = (column: string) => t('rowLabel', { event, column });
                      const id = `${app}-${kind.kind}`;
                      return (
                        <tr key={kind.kind}>
                          <th scope="row" className={matrix.event}>
                            {event}
                          </th>
                          <td>
                            {kind.mandatory ? (
                              <Switch
                                id={`centre-${id}`}
                                label={label(t('centreColumn'))}
                                caption={t('reasonRequired')}
                                describedBy={`required-${app}`}
                                defaultChecked
                                disabled
                              />
                            ) : (
                              <FormSwitch
                                id={`centre-${id}`}
                                name={`kinds:${app}/centre:${kind.kind}`}
                                label={label(t('centreColumn'))}
                                defaultChecked={kind.centre}
                              />
                            )}
                          </td>
                          <td>
                            {!kindPushes(app, kind.kind) ? (
                              <span className={matrix.none}>
                                <span aria-hidden="true">–</span>
                                <span className="visually-hidden">{t('reasonNoPush')}</span>
                              </span>
                            ) : pushOn ? (
                              <FormSwitch
                                id={`push-${id}`}
                                name={`kinds:${app}/push:${kind.kind}`}
                                label={label(t('pushColumn'))}
                                defaultChecked={kind.push}
                              />
                            ) : (
                              <>
                                <Switch
                                  id={`push-${id}`}
                                  label={label(t('pushColumn'))}
                                  caption={t('reasonPushOff')}
                                  describedBy={`push-off-${app}`}
                                  defaultChecked={kind.push}
                                  disabled
                                />
                                {kind.push ? (
                                  <input
                                    type="hidden"
                                    name={`kinds:${app}/push:${kind.kind}`}
                                    value="on"
                                  />
                                ) : null}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {anyMandatory ? (
                  <p id={`required-${app}`} className={matrix.note}>
                    {t('mandatory')}
                  </p>
                ) : null}
                {!pushOn ? (
                  <p id={`push-off-${app}`} className={matrix.note}>
                    {t('pushOffNote', { app: appName(app) })}
                  </p>
                ) : null}
              </>
            ) : null}
          </section>
        );
      })}

      {settings ? (
        <section
          className={`${styles.panel} ${matrix.quiet} ${matrix.hasSaveBar}`}
          aria-labelledby="centre-quiet"
        >
          <h2 id="centre-quiet" className={styles.panelTitle}>
            {t('quietTitle')}
          </h2>
          <p className={styles.muted}>{t('quietLead')}</p>
          <TimeZoneField name="settings/timeZone" stored={settings.timeZone} />
          <FormCheckbox
            name="settings/quietEnabled"
            label={t('quietEnabled')}
            defaultChecked={settings.quietEnabled}
          />
          <div className={matrix.times}>
            <FormInput
              name="settings/quietFrom"
              type="time"
              label={t('quietFrom')}
              defaultValue={settings.quietFrom}
              required
            />
            <FormInput
              name="settings/quietTo"
              type="time"
              label={t('quietTo')}
              defaultValue={settings.quietTo}
              required
            />
          </div>
          <FormInput
            name="settings/dailyLimit"
            type="number"
            inputMode="numeric"
            min={5}
            max={100}
            label={t('limit')}
            hint={t('limitHint')}
            defaultValue={String(settings.dailyLimit)}
            required
          />
        </section>
      ) : null}

      <div className={matrix.saveSlot}>
        <div className={matrix.saveBar}>
          <div className={matrix.answer}>
            <FormMessage />
          </div>
          <SubmitButton pendingLabel={tc('saving')}>{tc('save')}</SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}
