import { getTranslations } from 'next-intl/server';
import { removeDeviceAction } from '@/app/[locale]/account/actions';
import { ActionForm } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { AppLocale } from '@/i18n/routing';
import type { PushDevice } from '@/lib/api/notifications';
import { formatDateTime } from '@/lib/format';
import { webApp } from '@/lib/notifications';
import matrix from './NotificationsMatrix.module.css';

/**
 * On the app host, with push on: the devices the person has from the apps' own hosts, each with its
 * button that stops them. A page cannot tell which of them are this same browser, so the person chooses.
 */
export async function OlderDevices({
  locale,
  devices,
}: {
  locale: AppLocale;
  devices: readonly PushDevice[];
}) {
  if (devices.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Notifications' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tapps = await getTranslations({ locale, namespace: 'AppSwitcher' });
  return (
    <div className={matrix.older}>
      <p id="older-devices">{t('push.older')}</p>
      <ul className={matrix.pushApps} aria-labelledby="older-devices">
        {devices.map((device) => {
          const name = t('settings.device', {
            app: tapps(`apps.${webApp(device.originApp)}.name` as never),
            date: formatDateTime(device.createdAt, locale),
          });
          return (
            <li key={device.id} className={matrix.pushApp}>
              <p>{name}</p>
              <ActionForm action={removeDeviceAction.bind(null, locale, device.id)}>
                <SubmitButton variant="secondary" size="sm" pendingLabel={tc('saving')}>
                  {t('push.olderStop')}
                  <span className="visually-hidden"> {name}</span>
                </SubmitButton>
              </ActionForm>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
