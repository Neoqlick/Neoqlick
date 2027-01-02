import type { WebSocket } from 'ws';
import type { JoinedPerson } from './swipe-live.rules.js';
import type { LiveTranscriptLine } from './swipe-live.repository.js';
import type { LiveTicketPayload } from './swipe-live.service.js';
import type { LiveQuestions } from './swipe-live-room.rules.js';

/** A socket of the room: shared by the gateway and the services it lends them to. */
export interface LiveConnection {
  id: string;
  socket: WebSocket;
  ip: string;
  /** When the socket last answered a ping or said something. */
  seenAt: number;
  authenticating: boolean;
  authTimer?: NodeJS.Timeout;
  /** Counted in `pendingPerIp`: no valid ticket yet. */
  pending: boolean;
  session?: LiveTicketPayload;
  msgTimes: number[];
  signalTimes: number[];
  commentTimes: number[];
  reactTimes: number[];
  heartTimes: number[];
  /** The page speaks protocol 2 (`auth.v`): it gets hearts, joins, the pin and the comments switch. */
  v2: boolean;
  /** The page speaks protocol 3: it gets the stage's messages (guests) and may be invited. */
  v3: boolean;
  /** The page speaks protocol 4: questions, moderators, and the removal of a comment's author. */
  v4: boolean;
  /** The page speaks protocol 5: it learns that the Live is recorded, and when the recorder works. */
  v5: boolean;
  /** Joined a room and (for a viewer) its block list is loaded: comments and reactions reach it. */
  admitted: boolean;
}

/** A comment as it arrived: its id, author and time are fixed then, whenever it is delivered. */
export interface NewComment {
  id: string;
  from: CommentAuthor['from'];
  text: string;
  at: string;
}

/** A comment on one line of the room: who wrote it, kept to filter the pin by block. */
export interface CommentAuthor {
  userId: string;
  from: { nickname: string; verified: boolean; isHost: boolean };
}

/** The pinned comment: a copy, so it outlives its line among the last ones. */
export interface PinnedComment extends CommentAuthor {
  id: string;
  text: string;
  at: string;
}

export interface LiveRoom {
  streamId: string;
  hostUserId: string;
  /** The Live runs on the SFU: only those have a stage. */
  sfu: boolean;
  host: LiveConnection | null;
  hostGraceTimer?: NodeJS.Timeout;
  /** What the last `recording { on }` said: newer than what `ready` read before the room's checks. */
  recording?: boolean;
  /** A viewer count of a big room waiting to go out. */
  countTimer?: NodeJS.Timeout;
  countSentAt: number;
  /** The names of who watches, waiting to go out to the host of a big room. */
  listTimer?: NodeJS.Timeout;
  listSentAt: number;
  /** The count is being written: the write under way ends with the last one. */
  countStoring: boolean;
  viewers: Map<string, LiveConnection>;
  kickedUsers: Set<string>;
  /** Every viewer account that joined, for the room's life (it survives a kick). */
  attendees: Set<string>;
  /** Accounts with a block between them, either way: userId -> the others. */
  blocks: Map<string, Set<string>>;
  /** When the host's socket last dropped (ms). */
  hostLastDisconnectAt: number | null;
  transcript: LiveTranscriptLine[];
  /** Who wrote each of the lines in `transcript`, by comment id. */
  authors: Map<string, CommentAuthor>;
  pinned: PinnedComment | null;
  /**
   * The host may have hidden words. True until it is read once the room exists, if that read fails,
   * and from any addition of the host's on; a removal never sets it to false. While false no comment
   * costs a query.
   */
  hostHasWords: boolean;
  /** Counts the additions of the host's: a read that began before one never lowers the flag. */
  wordsAdded: number;
  /** The comments of an author still being checked, by account: the last one's turn is the tail. */
  checking: Map<string, Promise<void>>;
  /** The host's switch, stored with the row. */
  commentsOn: boolean;
  /** The comments switch is being written: the write under way ends with the last value. */
  commentsStoring: boolean;
  /** The host's last page speaks protocol 4: questions are asked. It stays while the host reconnects. */
  hostV4: boolean;
  /** The questions that are open, and the one on screen. Memory only. */
  questions: LiveQuestions;
  /** The list of questions is waiting to go out to the host; the timer is open while set. */
  questionsTimer?: NodeJS.Timeout;
  questionsSentAt: number;
  /** The accounts the host named moderators for this Live (read from the rows when the room is made). */
  moderators: Set<string>;
  /** The latest naming or unnaming asked of each person: what is older does not take effect. */
  moderatorTurns: Map<string, number>;
  /** The writes of one person's naming, one at a time: the last one's turn is the tail. */
  moderatorWrites: Map<string, Promise<void>>;
  /** Hearts of the open window by sender account; no timer while it is empty. */
  heartTimer?: NodeJS.Timeout;
  hearts: Map<string, number>;
  /** People who joined in the open window, waiting for its end; the window's timer is open while set. */
  joinTimer?: NodeJS.Timeout;
  joinsWaiting: JoinedPerson[];
  /** What the room counted and has not written to the row: the summary's increments. */
  pendingHearts: number;
  pendingComments: number;
  /** Open while something waits to be written; the write goes out when it fires. */
  countsTimer?: NodeJS.Timeout;
}
