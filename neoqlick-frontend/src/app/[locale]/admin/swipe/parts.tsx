import { useTranslations } from 'next-intl';
import { ActionForm, FormCheckbox, FormInput } from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { Badge } from '@/components/ui/Badge';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type { AdminPhoto, AdminPhotoCopy } from '@/lib/api/swipe';
import { canPublishPhoto } from '@/lib/swipe-admin';
import { photoAction } from './actions';
import swipe from './swipe-admin.module.css';

export const imageHref = (locale: string, kind: 'photo' | 'verification', id: string) =>
  `/${locale}/admin/swipe/img/${kind}/${id}`;

/** "Deleted by its owner, kept until decided" and "Hidden by the team". */
export function PhotoMarks({
  photo,
}: {
  photo: { deletedAt?: string | null; hiddenByTeam?: boolean };
}) {
  const t = useTranslations('AdminSwipe.marks');
  if (!photo.deletedAt && !photo.hiddenByTeam) return null;
  return (
    <p className={`${styles.muted} ${swipe.marks}`}>
      {photo.deletedAt ? <Badge tone="warning">{t('deleted')}</Badge> : null}{' '}
      {photo.hiddenByTeam ? <Badge tone="info">{t('team')}</Badge> : null}
    </p>
  );
}

/** The reported photo and, when the person has one, their verification photo beside it. */
export function CaseImages({
  locale,
  photo,
  ownerId,
  hasVerificationPhoto,
}: {
  locale: string;
  photo: { id: string; ref: string };
  ownerId: string;
  hasVerificationPhoto: boolean | undefined;
}) {
  const t = useTranslations('AdminSwipe');
  return (
    <div className={swipe.pair}>
      {/* oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route */}
      <img
        src={imageHref(locale, 'photo', photo.id)}
        alt={t('photos.alt', { ref: photo.ref })}
        className={swipe.image}
      />
      {hasVerificationPhoto ? (
        // oxlint-disable-next-line nextjs/no-img-element -- private image through the BFF route
        <img
          src={imageHref(locale, 'verification', ownerId)}
          alt={t('verifications.alt')}
          className={swipe.reference}
        />
      ) : null}
    </div>
  );
}

/** Other people's photos of the same image, for the team to look at. */
export function CaseCopies({
  locale,
  copies,
}: {
  locale: string;
  copies: AdminPhotoCopy[] | undefined;
}) {
  const t = useTranslations('AdminSwipe');
  if (!copies || copies.length === 0) return null;
  return (
    <div>
      <p className={styles.muted}>{t('copies.lead')}</p>
      <ul>
        {copies.map((copy) => (
          <li key={copy.id}>
            {/* A removed photo has no file any more: no link to a 404. */}
            {copy.status === 'REJECTED' ? (
              <code>{copy.ref}</code>
            ) : (
              <a href={imageHref(locale, 'photo', copy.id)}>
                <code>{copy.ref}</code>
              </a>
            )}{' '}
            ({t(`photoStatus.${copy.status}`)}) ·{' '}
            <Link href={`/admin/adult/users/${copy.owner.id}`}>
              <strong>{copy.owner.nickname ?? t('copies.noNickname')}</strong>
            </Link>
            <PhotoMarks photo={copy} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The decisions on a photo in the review queue or among the hidden ones. */
export function PhotoDecision({
  locale,
  photo,
  withReason,
}: {
  locale: AppLocale;
  photo: Pick<AdminPhoto, 'id' | 'status' | 'deletedAt'>;
  withReason: boolean;
}) {
  const t = useTranslations('AdminSwipe');
  const bound = photoAction.bind(null, locale, photo.id);
  return (
    <ActionForm action={bound} className={styles.form}>
      {withReason ? <FormInput name="reason" label={t('photos.reason')} maxLength={300} /> : null}
      <FormCheckbox name="block" label={t('photos.block')} />
      <div className={styles.actions}>
        {canPublishPhoto(photo) ? (
          <SubmitButton size="sm" name="decision" value="approve">
            {t('publish')}
          </SubmitButton>
        ) : null}
        <SubmitButton size="sm" variant="outline" name="decision" value="reject">
          {withReason ? t('reject') : t('removeForGood')}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
