import { NextResponse } from 'next/server';
import { isApiError } from '@/lib/api/errors';
import { getUnreadCounts } from '@/lib/api/notifications';
import { chatsUnreadOnce, onShellHost } from '@/lib/shell-request';

const PRIVATE = { 'Cache-Control': 'private, no-store' };
/** The refusals passed through: not signed in, and slowed down. */
const PASSED = [401, 429];

/**
 * The counts of the app host's header, for the bell (`app`: the unread entries of every app of the
 * person's, under the name the bell reads on each host) and for the bar (`chats`: conversations
 * with something unread, null when they could not be counted: the bell goes on). A BFF: the browser never calls the API. Nothing of the request is read,
 * and the answer does not say which apps the person has entered.
 */
export async function GET(): Promise<NextResponse> {
  if (!(await onShellHost())) return new NextResponse(null, { status: 404, headers: PRIVATE });
  try {
    const [unread, chats] = await Promise.all([
      getUnreadCounts(),
      chatsUnreadOnce().catch(() => null),
    ]);
    return NextResponse.json({ app: unread.total, chats }, { headers: PRIVATE });
  } catch (error) {
    const status = isApiError(error) && PASSED.includes(error.status) ? error.status : 502;
    return NextResponse.json({ error: 'unavailable' }, { status, headers: PRIVATE });
  }
}
