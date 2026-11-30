'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** Moves keyboard focus to its content once, when it appears (a result that replaced the control). */
export function FocusOnMount({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div ref={ref} tabIndex={-1} style={{ outline: 'none' }}>
      {children}
    </div>
  );
}
