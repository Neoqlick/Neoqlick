import { useTranslations } from 'next-intl';
import { Alert } from '@/components/ui/Alert';
import { Link } from '@/i18n/navigation';

/** A queue or list that could not be loaded: said plainly, with a way to try again. */
export function AdminLoadError({ href }: { href: string }) {
  const t = useTranslations('Admin.loadError');
  return (
    <Alert tone="error">
      {t('message')} <Link href={href}>{t('retry')}</Link>
    </Alert>
  );
}
