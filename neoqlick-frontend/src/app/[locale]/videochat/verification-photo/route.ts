import { fetchVerificationPhoto } from '@/lib/api/adult-photo';

export const dynamic = 'force-dynamic';

/** My own verification photo, only while it waits or the team's 7-day view is open (BFF). */
export async function GET() {
  return fetchVerificationPhoto('/adult/verification/file');
}
