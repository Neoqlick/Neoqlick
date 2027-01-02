import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';

type CallButtonProps = {
  /** The call page with `?new=1` (`callPageHref(..., { start: true })`). */
  href: string;
  name: string;
};

/**
 * "Video call" in a chat's header: an icon button named for the person. A plain link on purpose
 * (`external`): the call page is entered with a whole document load, so its own policy (camera and
 * microphone) applies from the first byte. It is shown only where the server says a call can start.
 */
export function CallButton({ href, name }: CallButtonProps) {
  const t = useTranslations('Calls.button');
  const label = t('label', { name });
  return (
    <Button
      href={href}
      external
      variant="secondary"
      size="sm"
      iconOnly
      aria-label={label}
      title={label}
    >
      <Icon name="video" size="md" />
    </Button>
  );
}
