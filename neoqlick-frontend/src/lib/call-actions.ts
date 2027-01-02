import 'server-only';
import { z } from 'zod';
import { isApiError } from '@/lib/api/errors';
import {
  acceptCall,
  blockCallPerson,
  CALL_REPORT_REASONS,
  cancelCall,
  declineCall,
  endCall,
  getCallToken,
  getCurrentCall,
  reportCall,
  startCall,
} from '@/lib/api/calls';
import {
  CALL_API_APP,
  callErrorOf,
  isCallId,
  type CallApp,
  type CallError,
  type CallResult,
  type OpenCall,
} from '@/lib/calls';

/**
 * The Server Actions of the call screens, one set per app. The app is the folder of the module that
 * calls this (`swipe/call-actions.ts`, `cruising/call-actions.ts`), never a value of the browser, and
 * everything the browser sends is parsed here before it reaches the API. A refusal becomes one of a
 * few words (`CallError`) that say no more than the page may tell.
 */

const idInput = z.object({ id: z.string().refine(isCallId) });
const tieInput = z.object({ tieId: z.string().refine(isCallId) });

function failure(error: unknown, missing?: CallError): { ok: false; error: CallError } {
  if (isApiError(error))
    return { ok: false, error: callErrorOf(error.status, error.code, missing) };
  return { ok: false, error: 'failed' };
}

export function callActions(app: CallApp) {
  /** One of the routes that answer with nothing: the call's id, then the action. */
  async function simple(input: unknown, run: (id: string) => Promise<void>): Promise<CallResult> {
    const parsed = idInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'ended' };
    try {
      await run(parsed.data.id);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  }

  const reportInput = z.object({
    id: z.string().refine(isCallId),
    reason: z.enum(CALL_REPORT_REASONS[app]),
    details: z.string().trim().max(1000).optional(),
    block: z.boolean().optional(),
  });

  return {
    async start(input: unknown): Promise<CallResult<{ id: string; ringExpiresAt: string }>> {
      const parsed = tieInput.safeParse(input);
      if (!parsed.success) return { ok: false, error: 'notAllowed' };
      try {
        const started = await startCall(
          app === 'swipe'
            ? { app: CALL_API_APP.swipe, matchId: parsed.data.tieId }
            : { app: CALL_API_APP.cruising, conversationId: parsed.data.tieId },
        );
        return { ok: true, id: started.id, ringExpiresAt: started.ringExpiresAt };
      } catch (error) {
        return failure(error, 'notAllowed');
      }
    },
    accept: (input: unknown) => simple(input, acceptCall),
    decline: (input: unknown) => simple(input, declineCall),
    cancel: (input: unknown) => simple(input, cancelCall),
    end: (input: unknown) => simple(input, endCall),
    block: (input: unknown) => simple(input, blockCallPerson),
    async token(input: unknown): Promise<CallResult<{ url: string; token: string }>> {
      const parsed = idInput.safeParse(input);
      if (!parsed.success) return { ok: false, error: 'ended' };
      try {
        const { media } = await getCallToken(parsed.data.id);
        return { ok: true, url: media.url, token: media.token };
      } catch (error) {
        return failure(error);
      }
    },
    async report(input: unknown): Promise<CallResult> {
      const parsed = reportInput.safeParse(input);
      if (!parsed.success) return { ok: false, error: 'failed' };
      const { id, ...body } = parsed.data;
      try {
        await reportCall(id, body);
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    /** The open call of the person in this app: what the page asks when it is seen again. */
    async current(): Promise<CallResult<{ call: OpenCall | null }>> {
      try {
        return { ok: true, call: await getCurrentCall(app) };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
