/**
 * The ties (matches or conversations) in which two different people have written, from the
 * distinct (tie, sender) pairs of their messages. A video call may start only from such a tie: no
 * call to someone who has not answered.
 */
export function writtenByBoth(pairs: readonly { tie: string; sender: string }[]): Set<string> {
  const senders = new Map<string, Set<string>>();
  for (const { tie, sender } of pairs) {
    const seen = senders.get(tie) ?? new Set<string>();
    seen.add(sender);
    senders.set(tie, seen);
  }
  return new Set([...senders].filter(([, seen]) => seen.size >= 2).map(([tie]) => tie));
}
