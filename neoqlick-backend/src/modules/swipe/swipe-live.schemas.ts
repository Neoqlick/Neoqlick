import { z } from 'zod';
import {
  LIVE_COMMENT_MAX,
  LIVE_HEARTS_PER_MESSAGE_MAX,
  LIVE_REACTIONS,
  LIVE_TITLE_MAX,
} from './swipe-live.rules.js';

const AUDIENCES = ['DECK', 'MATCHES'] as const;

/** Starting a Swipe Live broadcast. */
export const startLiveSchema = z
  .strictObject({
    /** Optional: missing, empty or only spaces is stored as `''`. */
    title: z
      .string()
      .trim()
      .max(LIVE_TITLE_MAX)
      .optional()
      .transform((value) => (value ?? '').replace(/[\r\n]+/g, ' ').trim()),
    audience: z.enum(AUDIENCES).default('DECK'),
    /** Required unless it is a practice (nobody sees one); an old page's body is valid as it was. */
    consent: z.literal(true).optional(),
    ackScreenshots: z.literal(true).optional(),
    /** The website asks for the SFU; without it the Live is a mesh Live. */
    sfu: z.boolean().default(false),
    /** A practice: a room only the host is in, on the SFU. An old page never sends it. */
    practice: z.boolean().default(false),
    /**
     * The page shows, at this moment, the sentence that says the Live is recorded. A missing value is no:
     * an older page records nothing. Ignored for a practice (`go` takes it).
     */
    record: z.boolean().default(false),
  })
  .superRefine((value, context) => {
    if (!value.practice) {
      for (const field of ['consent', 'ackScreenshots'] as const) {
        if (value[field] !== true) {
          context.addIssue({
            code: 'custom',
            path: [field],
            message: 'Invalid input: expected true',
          });
        }
      }
    } else if (!value.sfu) {
      context.addIssue({ code: 'custom', path: ['sfu'], message: 'A practice runs on the SFU' });
    }
  });
export type StartLiveInput = z.infer<typeof startLiveSchema>;

/** `go`: the declaration of the setup, pressed in the practice's foot. */
export const goLiveSchema = z.strictObject({
  consent: z.literal(true),
  ackScreenshots: z.literal(true),
  /** As on the start: a practice that goes on air is recorded only if the page says so. */
  record: z.boolean().default(false),
});
export type GoLiveInput = z.infer<typeof goLiveSchema>;

/**
 * What a page may say when it asks for a ticket. `stage`: the page is a guest on camera and is
 * recovering its media or its chat (a network loss, a restart), so the turn goes on. No body at all is
 * the page of before.
 */
export const liveTicketSchema = z.preprocess(
  (value) => value ?? {},
  z.strictObject({ stage: z.boolean().optional() }),
);
export type LiveTicketInput = z.infer<typeof liveTicketSchema>;

/** Optional reason when the team ends a live broadcast. */
export const endLiveAdminSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(300)
    .optional()
    .transform((value) => (value ? value : undefined)),
});
export type EndLiveAdminInput = z.infer<typeof endLiveAdminSchema>;

const signalDataSchema = z.union([
  z.object({
    sdp: z.object({
      type: z.enum(['offer', 'answer']),
      sdp: z.string().min(1).max(32_000),
    }),
  }),
  z.object({
    candidate: z.object({
      candidate: z.string().max(4096).optional(),
      sdpMid: z.string().max(256).nullable().optional(),
      sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
      usernameFragment: z.string().max(256).nullable().optional(),
    }),
  }),
]);

/** Client -> server WebSocket messages on `/v1/swipe/ws`. */
export const liveWsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth'),
    ticket: z.string().min(16).max(200),
    /** The protocol version of the page: 2 asks for hearts, joins, the pin and the comments toggle. */
    v: z.number().int().min(1).max(1000).optional(),
  }),
  z.object({
    type: z.literal('signal'),
    to: z.string().uuid().optional(),
    data: signalDataSchema,
  }),
  z.object({
    type: z.literal('comment'),
    text: z.string().trim().min(1).max(LIVE_COMMENT_MAX),
  }),
  z.object({
    type: z.literal('react'),
    kind: z.enum(LIVE_REACTIONS),
  }),
  // Exactly one of the two: the person by the id the host's page has, or (protocol 4) the author of
  // a comment. A page of an older protocol never sends the second.
  z
    .object({
      type: z.literal('kick'),
      viewerId: z.string().uuid().optional(),
      commentId: z.string().uuid().optional(),
      block: z.boolean().optional(),
    })
    .refine((message) => (message.viewerId === undefined) !== (message.commentId === undefined)),
  z.object({
    type: z.literal('hearts'),
    n: z.number().int().min(1).max(LIVE_HEARTS_PER_MESSAGE_MAX),
  }),
  z.object({
    type: z.literal('pin'),
    commentId: z.string().uuid(),
  }),
  z.object({
    type: z.literal('unpin'),
  }),
  z.object({
    type: z.literal('comments'),
    on: z.boolean(),
  }),
  z.object({
    type: z.literal('end'),
  }),
  // Questions and moderators (protocol 4).
  z.object({
    type: z.literal('question'),
    text: z.string().trim().min(1).max(LIVE_COMMENT_MAX),
  }),
  z.object({ type: z.literal('question-show'), id: z.string().uuid() }),
  z.object({ type: z.literal('question-done'), id: z.string().uuid() }),
  z.object({ type: z.literal('moderator'), viewerId: z.string().uuid(), on: z.boolean() }),
  // Guests (protocol 3): the stage of the room.
  z.object({ type: z.literal('guest-ask') }),
  z.object({ type: z.literal('guest-unask') }),
  z.object({ type: z.literal('guest-go') }),
  z.object({ type: z.literal('guest-back') }),
  // Exactly one of the two: the person by the id the host's page has, or the author of a comment.
  z
    .object({
      type: z.literal('guest-invite'),
      viewerId: z.string().uuid().optional(),
      commentId: z.string().uuid().optional(),
    })
    .refine((message) => (message.viewerId === undefined) !== (message.commentId === undefined)),
  z.object({ type: z.literal('guest-accept'), viewerId: z.string().uuid() }),
  z.object({ type: z.literal('guest-decline'), viewerId: z.string().uuid() }),
  z.object({ type: z.literal('guest-off'), id: z.string().uuid() }),
]);
export type LiveWsClientMessage = z.infer<typeof liveWsClientMessageSchema>;
