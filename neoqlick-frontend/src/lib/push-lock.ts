/**
 * One thing at a time with this browser's push subscription, in every tab of the host: a page that
 * is asking whose it is must not drop the one the person is turning on. A browser without the Web
 * Locks API runs it at once.
 */
export function withPushLock<T>(work: () => Promise<T>): Promise<T> {
  const { locks } = navigator as { locks?: LockManager };
  return locks ? (locks.request('neoqlick.push', work) as Promise<T>) : work();
}
