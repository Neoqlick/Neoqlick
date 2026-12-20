'use client';

import { useEffect, useRef } from 'react';

/**
 * The browser's own IANA time zone name (`Europe/Madrid`), sent with the quiet hours form. It is
 * only ever what the browser says, never taken from the IP or a position, and without JavaScript
 * the field stays at the zone already stored.
 */
export function TimeZoneField({
  stored,
  name = 'timeZone',
}: {
  stored: string | null;
  name?: string;
}) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    try {
      const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (own && field.current) field.current.value = own;
    } catch {
      // The stored zone, if any, stays.
    }
  }, []);
  return <input ref={field} type="hidden" name={name} defaultValue={stored ?? ''} />;
}
