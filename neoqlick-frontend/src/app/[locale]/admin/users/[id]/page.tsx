import { getTranslations } from 'next-intl/server';
import { ActionForm, FormCheckbox, FormInput, FormSelect } from '@/components/app/ActionForm';
import { Badge } from '@/components/ui/Badge';
import styles from '@/components/app/app.module.css';
import { DeleteForm } from '@/components/app/DeleteForm';
import { PageHeader } from '@/components/app/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { resolveLocale } from '@/i18n/locale';
import { adminGetUser } from '@/lib/api/users';
import { getCurrentUser } from '@/lib/auth/session';
import { EMAIL_LOCALES, ROLES } from '@/lib/schemas/admin';
import {
  deleteUserAction,
  resetPasswordAction,
  sendInvitationAction,
  updateUserAction,
} from '../actions';

export default async function EditUserPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale: rawLocale, id } = await params;
  const locale = resolveLocale(rawLocale);
  const t = await getTranslations({ locale, namespace: 'Admin.users' });
  const tc = await getTranslations({ locale, namespace: 'Common' });
  const tr = await getTranslations({ locale, namespace: 'Roles' });
  const tl = await getTranslations({ locale, namespace: 'LocaleSwitcher' });
  const back = { href: '/admin/users', label: t('back') };

  const [user, me] = await Promise.all([adminGetUser(id), getCurrentUser()]);
  if (!user) {
    return (
      <>
        <PageHeader title={t('edit')} back={back} />
        <Alert tone="error">{t('notFound')}</Alert>
      </>
    );
  }

  return (
    <div className={styles.stack}>
      <PageHeader
        title={user.name}
        lead={user.username ? `@${user.username} · ${user.email}` : user.email}
        back={back}
      />

      <p>
        <Badge tone={user.role === 'ADMIN' ? 'ink' : 'neutral'}>{tr(user.role)}</Badge>
      </p>

      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{t('edit')}</h2>
        <ActionForm action={updateUserAction.bind(null, locale, user.id)} className={styles.form}>
          <div className={styles.row}>
            <FormInput name="name" label={t('name')} required defaultValue={user.name} />
            <FormSelect
              name="role"
              label={t('role')}
              options={ROLES.map((value) => ({ value, label: tr(value) }))}
              defaultValue={user.role}
            />
          </div>
          <FormSelect
            name="locale"
            label={t('locale')}
            hint={t('localeHint')}
            options={EMAIL_LOCALES.map((value) => ({ value, label: tl(value) }))}
            defaultValue={user.locale}
          />
          <FormCheckbox
            name="isActive"
            label={t('isActive')}
            hint={t('isActiveHint')}
            defaultChecked={user.isActive}
          />
          <div className={styles.actions}>
            <SubmitButton pendingLabel={tc('saving')}>{tc('save')}</SubmitButton>
          </div>
        </ActionForm>
      </section>

      {user.isActive && (
        <section className={styles.panel}>
          <h2 className={styles.panelTitle}>
            {user.registered ? t('invitation') : t('signupInvitation')}
          </h2>
          <ActionForm
            action={sendInvitationAction.bind(null, locale, user.id)}
            className={styles.form}
          >
            <p className={styles.muted}>
              {user.registered
                ? t('invitationBody', { language: tl(user.locale) })
                : t('signupInvitationBody', { language: tl(user.locale) })}
            </p>
            <div className={styles.actions}>
              <SubmitButton variant="outline" pendingLabel={t('invitationSending')}>
                {t('invitationSend')}
              </SubmitButton>
            </div>
          </ActionForm>
        </section>
      )}

      <section className={styles.panel}>
        <h2 className={styles.panelTitle}>{t('resetPassword')}</h2>
        <ActionForm
          action={resetPasswordAction.bind(null, locale, user.id)}
          className={styles.form}
        >
          <p className={styles.muted}>{t('resetPasswordBody')}</p>
          <FormInput
            name="password"
            type="password"
            label={t('newPassword')}
            hint={t('passwordHint')}
            autoComplete="new-password"
            required
          />
          <div className={styles.actions}>
            <SubmitButton variant="outline" pendingLabel={tc('saving')}>
              {t('resetPassword')}
            </SubmitButton>
          </div>
        </ActionForm>
      </section>

      {me?.id === user.id ? null : (
        <DeleteForm
          action={deleteUserAction.bind(null, locale, user.id)}
          title={t('deleteTitle')}
          body={t('deleteBody')}
          confirmText={user.email}
        />
      )}
    </div>
  );
}
