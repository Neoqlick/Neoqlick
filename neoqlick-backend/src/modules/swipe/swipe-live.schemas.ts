import { z } from 'zod';
import {
  LIVE_COMMENT_MAX,
  LIVE_HEARTS_PER_MESSAGE_MAX,
  LIVE_REACTIONS,
  LIVE_TITLE_MAX,
} from './swipe-live.rules.js';

const AUDIENCES = ['DECK', 'MATCHES'] as const;

/** Starting a Swipe Live broadcast. */
export const startLiveSchema = z.strictObject({
  /** Optional: missing, empty or only spaces is stored as `''`. */
  title: z
    .string()
    .trim()
    .max(LIVE_TITLE_MAX)
    .optional()
    .transform((value) => (value ?? '').replace(/[\r\n]+/g, ' ').trim()),
  audience: z.enum(AUDIENCES).default('DECK'),
  consent: z.literal(true),
  ackScreenshots: z.literal(true),
  /** The website asks for the SFU; without it the Live is a mesh Live. */
  sfu: z.boolean().default(false),
});
export type StartLiveInput = z.infer<typeof startLiveSchema>;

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
  z.object({
    type: z.literal('kick'),
    viewerId: z.string().uuid(),
    block: z.boolean().optional(),
  }),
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
]);
export type LiveWsClientMessage = z.infer<typeof liveWsClientMessageSchema>;
