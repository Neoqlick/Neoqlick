import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { NEOQLICK_EXOCLICK_VERIFICATION } from '@/lib/neoqlick-exoclick';
import type { ReactNode } from 'react';
import { Analytics } from '@/components/layout/Analytics';
import { PortalFrame } from '@/components/neoqlick/PortalFrame';
import { resolveCruisingLocale } from '@/i18n/locale';
import { requestHost } from '@/lib/request-host';
import { classifyHost } from '@/lib/hosts';

type LayoutProps = { children: ReactNode; params: Promise<{ locale: string }> };

// The ExoClick ownership check. No `rating: adult`: the portal presents the apps in plain words
// and shows nothing explicit, and the label would hide it from SafeSearch (`lib/adult-label.ts`).
export const metadata: Metadata = {
  other: NEOQLICK_EXOCLICK_VERIFICATION,
};

/**
 * Neoqlick's portal `neoqlick.com`, which presents the three apps, the
 * company and the legal pages. The route exists only on that host; anywhere else it is a 404.
 */
export default async function PortalLayout({ children, params }: LayoutProps) {
  const locale = resolveCruisingLocale((await params).locale);
  setRequestLocale(locale);
  if (classifyHost(await requestHost()).kind !== 'portal') notFound();

  return (
    <PortalFrame locale={locale}>
      {children}
      <Analytics />
    </PortalFrame>
  );
}
