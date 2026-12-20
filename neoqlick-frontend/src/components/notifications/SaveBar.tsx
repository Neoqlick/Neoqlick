'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import matrix from './NotificationsMatrix.module.css';

/**
 * The page's save bar, hung from a zero-height sticky slot. Its height changes (an answer wraps
 * it onto a second row), so it publishes its real height as `--save-bar-height` on the root: the
 * room the page keeps for it (scroll padding, the foot of the last card) follows it.
 */
export function SaveBar({ children }: { children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = bar.current;
    if (!element) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty('--save-bar-height', `${element.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--save-bar-height');
    };
  }, []);
  return (
    <div className={matrix.saveSlot}>
      <div ref={bar} className={matrix.saveBar}>
        {children}
      </div>
    </div>
  );
}
