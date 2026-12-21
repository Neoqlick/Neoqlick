import { useLocale, useTranslations } from 'next-intl';
import { ActionForm, FormCheckbox } from '@/components/app/ActionForm';
import styles from '@/components/app/app.module.css';
import { Badge } from '@/components/ui/Badge';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Link } from '@/i18n/navigation';
import type { AppLocale } from '@/i18n/routing';
import type {
  AdminArchiveUsage,
  AdminHighlightRef,
  AdminPhoto,
  AdminPhotoCopy,
} from '@/lib/api/swipe';
import type { AdminPlace, AdminSticker } from '@/lib/api/swipe-social';
import { archiveLevel, archivePercent, canPublishPhoto } from '@/lib/swipe-admin';
import { highlightModAction, photoAction } from './actions';
import swipe from './swipe-admin.module.css';

export const imageHref = (locale: string, kind: 'photo' | 'verification', id: string) =>
  `/${locale}/admin/swipe/img/${kind}/${id}`;

/**
 * What a Flash says in its stickers, place and alt text, for the team: the texts the author wrote,
 * a mention's nickname, never an answer, a count, an account or a position. Nothing is drawn when
 * there is nothing to say. `mentions: false` is a held case, which keeps none.
 */
export function StickerMarks({
  stickers,
  place,
  altText,
  mentions = true,
}: {
  stickers: AdminSticker[] | undefined;
  place?: AdminPlace | null;
  altText?: string | null;
  mentions?: boolean;
}) {
  const t = useTranslations('AdminSwipe.stickers');
  const shown = (stickers ?? []).filter((sticker) => mentions || sticker.type !== 'MENTION');
  if (shown.length === 0 && !place && !altText) return null;
  return (
    <div className={swipe.stickers} data-testid="sticker-marks">
      <h4 className={swipe.stickersTitle}>{t('title')}</h4>
      <ul className={swipe.stickerList}>
        {shown.map((sticker) => {
          switch (sticker.type) {
            case 'POLL':
              return (
                <li key={sticker.id}>
                  <strong>{t('poll')}:</strong> {sticker.prompt}
                  <ol className={swipe.stickerOptions}>
                    {sticker.options.map((option, index) => (
                      <li key={index}>{option}</li>
                    ))}
                  </ol>
                </li>
              );
            case 'QUESTION':
              return (
                <li key={sticker.id}>
                  <strong>{t('question')}:</strong> {sticker.prompt}
                </li>
              );
            case 'SLIDER':
              return (
                <li key={sticker.id}>
                  <strong>{t('slider')}:</strong> {sticker.emoji} {sticker.prompt}
                </li>
              );
            case 'MENTION':
              return (
                <li key={sticker.id}>
                  <strong>{t('mention')}:</strong> {sticker.nickname ?? t('mentionNoNickname')}
                </li>
              );
            default:
              // A kind this panel does not know yet says nothing, so a new sticker never breaks it.
              return null;
          }
        })}
        {place ? (
          <li>
            <strong>{t('place')}:</strong> {place.name}
            {place.kind ? ` (${place.kind})` : ''}
          </li>
        ) : null}
        {altText ? (
          <li>
            <strong>{t('altText')}:</strong> {altText}
          </li>
        ) : null}
      </ul>
    </div>
  );
}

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

/**
 * "In a Destacado" with the names, and for each one Hide Destacado or Unhide.
 * Hiding is for a problem with the Destacado's name or cover: its author is told by the API.
 */
export function HighlightMarks({
  locale,
  highlights,
}: {
  locale: AppLocale;
  highlights: AdminHighlightRef[] | undefined;
}) {
  const t = useTranslations('AdminSwipe.highlights');
  if (!highlights || highlights.length === 0) return null;
  return (
    <div className={swipe.highlights} data-testid="highlight-marks">
      <p>
        <Badge tone="info">{t('mark', { count: highlights.length })}</Badge>
      </p>
      <ul className={swipe.highlightList}>
        {highlights.map((highlight) => (
          <li key={highlight.id}>
            <ActionForm
              action={highlightModAction.bind(null, locale, highlight.id)}
              className={`${styles.form} ${swipe.highlightForm}`}
            >
              <span>
                <strong>{highlight.title}</strong>
                {highlight.hiddenByTeam ? <> · {t('hiddenNow')}</> : null}
              </span>{' '}
              <SubmitButton
                size="sm"
                variant="secondary"
                name="decision"
                value={highlight.hiddenByTeam ? 'unhide' : 'hide'}
                confirm={
                  highlight.hiddenByTeam
                    ? t('confirmUnhide', { title: highlight.title })
                    : t('confirmHide', { title: highlight.title })
                }
              >
                {highlight.hiddenByTeam ? t('unhide') : t('hide')}
              </SubmitButton>
            </ActionForm>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the archive and the Destacados keep, against the cap: normal, near it, or saving paused. */
export function ArchiveBanner({ archive }: { archive: AdminArchiveUsage | undefined }) {
  const t = useTranslations('AdminSwipe.archive');
  const locale = useLocale();
  if (!archive) return null;
  const level = archiveLevel(archive);
  const percent = archivePercent(archive);
  const gb = new Intl.NumberFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    maximumFractionDigits: 1,
  });
  const GIB = 1024 ** 3;
  return (
    <div
      className={`${styles.panel} ${swipe.archive} ${swipe[`archive_${level}`] ?? ''}`}
      role={level === 'normal' ? 'note' : 'alert'}
      data-level={level}
    >
      <p>
        <strong>{t('title')}:</strong>{' '}
        {t('usage', {
          used: gb.format(archive.usedBytes / GIB),
          max: gb.format(archive.maxBytes / GIB),
        })}
      </p>
      <progress className={swipe.archiveBar} value={percent} max={100} aria-label={t('title')}>
        {percent}%
      </progress>
      {level === 'paused' ? <p>{t('paused')}</p> : null}
      {level === 'near' ? <p>{t('near')}</p> : null}
    </div>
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

/** The decisions on a hidden photo: publish it again or remove it for good. */
export function PhotoDecision({
  locale,
  photo,
}: {
  locale: AppLocale;
  photo: Pick<AdminPhoto, 'id' | 'status' | 'deletedAt'>;
}) {
  const t = useTranslations('AdminSwipe');
  const bound = photoAction.bind(null, locale, photo.id);
  return (
    <ActionForm action={bound} className={styles.form}>
      <FormCheckbox name="block" label={t('photos.block')} />
      <div className={styles.actions}>
        {canPublishPhoto(photo) ? (
          <SubmitButton size="sm" name="decision" value="approve">
            {t('publish')}
          </SubmitButton>
        ) : null}
        <SubmitButton
          size="sm"
          variant="secondary"
          name="decision"
          value="reject"
          confirm={t('confirm.removePhoto')}
        >
          {t('removeForGood')}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
