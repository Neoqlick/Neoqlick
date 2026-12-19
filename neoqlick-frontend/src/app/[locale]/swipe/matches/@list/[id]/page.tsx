import { MatchesAside } from '@/components/swipe/MatchesAside';

type Props = { params: Promise<{ locale: string; id: string }> };

/** The list beside an open chat: that chat's row is the one marked. */
export default async function MatchesListBesideChatSlot({ params }: Props) {
  const { locale, id } = await params;
  return <MatchesAside locale={locale} openId={id} />;
}
