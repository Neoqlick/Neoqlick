import { BRAND } from '@/lib/brand';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ActionForm, FormInput, FormSelect, FormTextarea } from '@/components/app/ActionForm';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { resolveCruisingLocale } from '@/i18n/locale';
import { webappMetadata } from '@/lib/webapp-seo';
import { TAKEDOWN_REASONS } from '@/lib/api/swipe';
import { fitDescription, fitTitle } from '@/lib/seo-text';
import adult from '@/components/adult/adult.module.css';
import { takedownAction } from '../actions';
import { Page } from '@/components/ui/Page';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.takedown' });
  return webappMetadata({
    app: 'swipe',
    locale,
    path: '/takedown',
    title: fitTitle([t('title')], BRAND.name),
    description: fitDescription([t('lead')]),
  });
}

/** Removal requests from anyone, with or without an account (EU Digital Services Act). */
export default async function SwipeTakedownPage({ params }: PageProps) {
  const locale = resolveCruisingLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: 'Swipe.takedown' });
  const tr = await getTranslations({ locale, namespace: 'Swipe.report.reasons' });
  return (
    <Page as="section" width="narrow" className={adult.panel}>
      <h1 className={adult.pageTitle}>{t('title')}</h1>
      <p className={adult.muted}>{t('lead')}</p>
      <ActionForm action={takedownAction} className={adult.form}>
        <input type="hidden" name="locale" value={locale} />
        {/* Honeypot: hidden from people, filled in by bots. */}
        <div hidden aria-hidden="true">
          <label>
            Website <input name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        <FormInput name="email" type="email" label={t('email')} hint={t('emailHint')} required />
        <FormInput name="photoRef" label={t('photoRef')} hint={t('photoRefHint')} maxLength={40} />
        <FormSelect
          name="reason"
          label={t('reason')}
          placeholder={t('reasonPlaceholder')}
          options={TAKEDOWN_REASONS.map((value) => ({ value, label: tr(value) }))}
          required
        />
        <FormTextarea
          name="details"
          label={t('details')}
          hint={t('detailsHint')}
          rows={5}
          minLength={10}
          maxLength={2000}
          required
        />
        <SubmitButton pendingLabel={t('sending')}>{t('submit')}</SubmitButton>
      </ActionForm>
    </Page>
  );
}
