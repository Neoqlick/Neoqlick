import 'server-only';
import { headers } from 'next/headers';

/** The visitor's host (behind Nginx and Server Actions' own fetches `X-Forwarded-Host` has it). */
export async function requestHost(): Promise<string | null> {
  try {
    const incoming = await headers();
    return incoming.get('x-forwarded-host')?.split(',')[0]?.trim() || incoming.get('host');
  } catch {
    // Outside a request (the build, a unit test) there is no host.
    return null;
  }
}
