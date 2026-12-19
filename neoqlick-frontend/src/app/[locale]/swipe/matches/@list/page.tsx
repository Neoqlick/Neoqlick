import { MatchesAside } from '@/components/swipe/MatchesAside';

type Props = { params: Promise<{ locale: string }> };

/** The list beside the matches page. */
export default async function MatchesListSlot({ params }: Props) {
  return <MatchesAside locale={(await params).locale} />;
}
