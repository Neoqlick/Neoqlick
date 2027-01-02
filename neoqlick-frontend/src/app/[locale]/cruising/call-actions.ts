'use server';

import { callActions } from '@/lib/call-actions';

/**
 * The call actions of Cruising: the app is this module's, so nothing the browser sends can name another.
 * Each is a Server Action of its own (a Server Action file exports functions only).
 */
const actions = callActions('cruising');

export async function startCallAction(input: unknown) {
  return actions.start(input);
}
export async function acceptCallAction(input: unknown) {
  return actions.accept(input);
}
export async function declineCallAction(input: unknown) {
  return actions.decline(input);
}
export async function cancelCallAction(input: unknown) {
  return actions.cancel(input);
}
export async function endCallAction(input: unknown) {
  return actions.end(input);
}
export async function blockCallAction(input: unknown) {
  return actions.block(input);
}
export async function callTokenAction(input: unknown) {
  return actions.token(input);
}
export async function reportCallAction(input: unknown) {
  return actions.report(input);
}
export async function currentCallAction() {
  return actions.current();
}
