// The life of a message from a person to an agent that is already busy. Pure: no clock, no random, no DOM.
//
// Two promises, both tested with random event lists:
// 1. The transcript only grows at its end. No row changes its place, and only the live reply changes its text.
// 2. The agent reads messages in the order in which they stand on the screen. Only a person moves one (steer, discard).
//    A failed message keeps its place, and the agent reads the next one.

export const DELIVERY_STATES = ['sending', 'queued', 'steering', 'committed', 'failed'] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];
/** `queue`: read after the active reply. `steer`: read by the active run at its next step. */
export type Way = 'queue' | 'steer';

export interface UserMessage {
  readonly id: string;
  readonly text: string;
  readonly way: Way;
  readonly state: DeliveryState;
  /** The order in which the person sent it. */
  readonly seq: number;
  /** Set when the message is bound to a turn. */
  readonly turn?: number;
  readonly error?: string;
}

export type Row =
  | { readonly kind: 'user'; readonly id: string; readonly message: string }
  | { readonly kind: 'reply'; readonly id: string; readonly turn: number; readonly text: string; readonly live: boolean }
  /** Another surface in the transcript, for example an approval. The view knows how to draw it. */
  | { readonly kind: 'part'; readonly id: string; readonly part: string };

export interface Thread {
  readonly turn: number;
  readonly seq: number;
  readonly rows: readonly Row[];
  readonly messages: Readonly<Record<string, UserMessage>>;
}

export type DeliveryEvent =
  | { readonly type: 'send'; readonly id: string; readonly text: string; readonly way: Way }
  | { readonly type: 'accept'; readonly id: string }
  | { readonly type: 'refuse'; readonly id: string; readonly error: string }
  | { readonly type: 'retry'; readonly id: string }
  | { readonly type: 'steer'; readonly id: string }
  | { readonly type: 'discard'; readonly id: string }
  /** The active run starts a new step, and reads what steers it. */
  | { readonly type: 'step' }
  | { readonly type: 'stream'; readonly text: string }
  | { readonly type: 'finish' };

export const emptyThread = (turn = 0): Thread => ({ turn, seq: 0, rows: [], messages: {} });

export const activeReply = (thread: Thread): Extract<Row, { kind: 'reply' }> | null => {
  const last = thread.rows.at(-1);
  return last?.kind === 'reply' && last.live ? last : null;
};

/** What steers the run, then the line for the next turns. A failed message keeps its place, so a failure moves nothing. */
const lane = (message: UserMessage): number => (message.way === 'steer' ? 0 : 1);

/** Everything that is not in the transcript yet, in the order in which the agent reads it. */
export const pendingOf = (thread: Thread): readonly UserMessage[] =>
  Object.values(thread.messages)
    .filter((message) => message.state !== 'committed')
    .sort((a, b) => lane(a) - lane(b) || a.seq - b.seq);

/** 1 is the next one that opens a turn. Null: not in the line. */
export function placeInLine(thread: Thread, id: string): number | null {
  const line = pendingOf(thread).filter((message) => lane(message) === 1 && message.state !== 'failed');
  const at = line.findIndex((message) => message.id === id);
  return at < 0 ? null : at + 1;
}

const change = (thread: Thread, id: string, patch: Partial<UserMessage>): Thread => {
  const message = thread.messages[id];
  return message ? { ...thread, messages: { ...thread.messages, [id]: { ...message, ...patch } } } : thread;
};

const settle = (rows: readonly Row[]): readonly Row[] =>
  rows.map((row) => (row.kind === 'reply' && row.live ? { ...row, live: false } : row));

/** Ends the live reply, puts the messages after it, and starts the next reply below them. */
function bind(thread: Thread, ids: readonly string[], turn: number): Thread {
  const rows = settle(thread.rows);
  let next: Thread = { ...thread, turn };
  for (const id of ids) next = change(next, id, { state: 'committed', turn });
  return {
    ...next,
    rows: [
      ...rows,
      ...ids.map((id): Row => ({ kind: 'user', id: `row-${id}`, message: id })),
      { kind: 'reply', id: `reply-${turn}-${rows.length + ids.length}`, turn, text: '', live: true },
    ],
  };
}

/** With no live reply, the front of the line opens the next turn. A message that is still on its way holds its place. */
function pump(thread: Thread): Thread {
  if (activeReply(thread)) return thread;
  const front = pendingOf(thread).find((message) => message.state !== 'failed');
  return front && front.state !== 'sending' ? bind(thread, [front.id], thread.turn + 1) : thread;
}

export function deliver(thread: Thread, event: DeliveryEvent): Thread {
  switch (event.type) {
    case 'send': {
      if (thread.messages[event.id]) return thread;
      const seq = thread.seq + 1;
      const message: UserMessage = { id: event.id, text: event.text, way: event.way, state: 'sending', seq };
      return { ...thread, seq, messages: { ...thread.messages, [event.id]: message } };
    }
    case 'accept': {
      const message = thread.messages[event.id];
      if (message?.state !== 'sending') return thread;
      return pump(change(thread, event.id, { state: message.way === 'steer' ? 'steering' : 'queued' }));
    }
    case 'refuse':
      if (thread.messages[event.id]?.state !== 'sending') return thread;
      return pump(change(thread, event.id, { state: 'failed', error: event.error }));
    case 'retry': {
      const message = thread.messages[event.id];
      if (message?.state !== 'failed') return thread;
      const { error: _error, ...rest } = message;
      return { ...thread, messages: { ...thread.messages, [event.id]: { ...rest, state: 'sending' } } };
    }
    case 'steer': {
      // It joins the end of the messages that steer the run.
      if (thread.messages[event.id]?.state !== 'queued' || !activeReply(thread)) return thread;
      const seq = thread.seq + 1;
      return change({ ...thread, seq }, event.id, { way: 'steer', state: 'steering', seq });
    }
    case 'discard': {
      const message = thread.messages[event.id];
      if (!message || message.state === 'committed' || message.state === 'sending') return thread;
      const { [event.id]: _gone, ...messages } = thread.messages;
      return { ...thread, messages };
    }
    case 'step': {
      if (!activeReply(thread)?.text) return thread;
      const ids: string[] = [];
      for (const message of pendingOf(thread)) {
        if (message.state === 'failed') continue;
        if (message.state !== 'steering') break;
        ids.push(message.id);
      }
      return ids.length > 0 ? bind(thread, ids, thread.turn) : thread;
    }
    case 'stream': {
      const live = activeReply(thread);
      return live ? { ...thread, rows: [...thread.rows.slice(0, -1), { ...live, text: live.text + event.text }] } : thread;
    }
    case 'finish':
      // A message that wanted to steer this run opens the next turn, so nothing is lost.
      return activeReply(thread) ? pump({ ...thread, rows: settle(thread.rows) }) : thread;
  }
}
