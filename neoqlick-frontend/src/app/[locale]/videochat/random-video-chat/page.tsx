import type { Metadata } from 'next';
import { SupportPage, supportPageMetadata } from '@/components/videochat/SupportPage';

type PageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  return supportPageMetadata('random', (await params).locale);
}

/** videochat.neoqlick.com/random-video-chat: a public text page for people who search for it. */
export default async function Page({ params }: PageProps) {
  return <SupportPage page="random" rawLocale={(await params).locale} />;
}
