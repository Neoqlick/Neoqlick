import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@/components/ui/EmptyState';
import { verificationAction } from '@/app/[locale]/admin/adult/actions';
import { ActionForm, FormInput } from '@/components/app/ActionForm';
import appStyles from '@/components/app/app.module.css';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import { ADULT_APP_NAMES } from '@/lib/adult';
import { listAdultVerifications, type AdultPublicPhotoRef } from '@/lib/api/adult';
import { formatDate, formatDateTime } from '@/lib/format';
import styles from './AdultAdmin.module.css';

/** Where the team sees a public photo of the person: Swipe's photo or a Cruising media file. */
export function publicPhotoSrc(locale: string, photo: AdultPublicPhotoRef): string {
  return photo.kind === 'photo'
    ? `/${locale}/admin/swipe/img/photo/${photo.id}`
    : `/${locale}/admin/cruising/media/file/${photo.id}`;
}

/**
 * The one verification queue of the three 18+ apps: the same rows show in the
 * verification tab of each admin, and deciding in one decides for all. Each photo is opened
 * through the logged route, with up to six of the person's public photos beside it.
 */
export async function AdultVerificationQueue({ locale }: { locale: AppLocale }) {
  const t = await getTranslations({ locale, namespace: 'AdminAdult.queue' });
  const nothing = (await getTranslations({ locale, namespace: 'Admin' }))('nothingHere');
  const items = await listAdultVerifications();

  return (
    <section className={appStyles.panel} aria-labelledby="adult-queue">
      <h2 id="adult-queue" className={appStyles.panelTitle}>
        {t('title')}
      </h2>
      <p className={appStyles.muted}>{t('lead')}</p>
      {items.length === 0 ? (
        <EmptyState compact headingLevel={3} title={nothing} body={t('empty')} />
      ) : null}
      {items.map((item) => {
        const names = [item.names.cruising, item.names.username].filter(
          (name): name is string => !!name,
        );
        const paper = item.method === 'PAPER';
        return (
          <article key={item.userId} className={styles.item} data-method={item.method ?? ''}>
            <div className={styles.photos}>
              {/* oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route, never cached */}
              <img
                src={`/${locale}/admin/adult/verification/${item.userId}`}
                alt={t('alt')}
                className={styles.image}
              />
              {item.publicPhotos.length > 0 ? (
                <ul className={styles.thumbs} aria-label={t('publicTitle')}>
                  {item.publicPhotos.map((photo, index) => (
                    <li key={`${photo.kind}-${photo.id}`}>
                      {/* oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route */}
                      <img
                        src={publicPhotoSrc(locale, photo)}
                        alt={t('publicAlt', { n: index + 1 })}
                        className={styles.thumb}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={appStyles.muted}>{t('noPublic')}</p>
              )}
            </div>
            <div className={styles.body}>
              <p>
                <Link href={`/admin/adult/users/${item.userId}`}>
                  <strong>{item.name}</strong>
                </Link>{' '}
                · {item.email}
              </p>
              <p className={appStyles.muted}>
                {item.sourceApp ? t('sentFrom', { app: ADULT_APP_NAMES[item.sourceApp] }) : ''}
                {item.sentAt ? ` ${formatDateTime(item.sentAt, locale)}` : ''}
                {` ${t('memberSince', { date: formatDate(item.memberSince, locale) })}`}
              </p>
              {names.length > 0 ? (
                <p className={appStyles.muted}>{t('names', { names: names.join(' · ') })}</p>
              ) : null}
              <p className={appStyles.muted}>
                {paper
                  ? t('paperCheck', { name: item.verifiedName ?? names[0] ?? '—' })
                  : t('review')}
              </p>
              <ActionForm
                action={verificationAction.bind(null, locale, item.userId)}
                className={appStyles.form}
              >
                <FormInput
                  id={`adult-verification-note-${item.userId}`}
                  name="note"
                  label={t('note')}
                  maxLength={300}
                />
                <div className={appStyles.actions}>
                  <SubmitButton size="sm" name="decision" value="approve">
                    {t('approve')}
                  </SubmitButton>
                  <SubmitButton size="sm" variant="secondary" name="decision" value="reject">
                    {t('reject')}
                  </SubmitButton>
                  <SubmitButton
                    size="sm"
                    variant="danger"
                    name="decision"
                    value="minor"
                    confirm={t('minorConfirm')}
                  >
                    {t('minor')}
                  </SubmitButton>
                </div>
              </ActionForm>
            </div>
          </article>
        );
      })}
    </section>
  );
}
