/**
 * Closes after which the room does NOT keep a call: the server hung up on this person on purpose
 * (a bad ticket, a suspension, too many messages, another tab took over). Anything else is a lost
 * socket (the network, a deploy's 1012, a half-open connection): the call goes on and the new
 * socket takes it back with `resume`.
 */
const ENDS_THE_CALL = new Set([4401, 4403, 4409, 4429]);

export function keepsCallOnClose(code: number | undefined): boolean {
  return code === undefined || !ENDS_THE_CALL.has(code);
}
