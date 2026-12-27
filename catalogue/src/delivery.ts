// The life of a message from a person to an agent that is already busy. Pure: no clock, no random, no DOM.
//
// Three promises, all tested with random event lists:
// 1. The transcript only grows at its end. No row changes its place, and only the live reply changes its text.
// 2. The agent reads messages in the order in which they stand on the screen. Only a person moves one (steer, promote, discard).
// 3. A message that waits stands at exactly one place: below the live reply when it steers the run, or in the tray above the
//    composer. A failed message always stands in the tray, so the feed holds only what the agent has or gets.

export const DELIVERY_STATES = ['sending', 'queued', 'steering_waiting', 'steering', 'committed', 'failed'] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];
/** `queue`: read in its own turn, after the active run. `steer`: read by the active run, when the reply that it writes now is finished. */
export type Way = 'queue' | 'steer';

export interface UserMessage {
  readonly id: string;
  readonly text: string;
  readonly way: Way;
  readonly state: DeliveryState;
  /** Its place in the line. A message that changes its zone goes to the end of the new one. */
  readonly seq: number;
  /** Set when the message is bound to a turn. */
  readonly turn?: number;
  readonly error?: string;
}

export type Row =
  | { readonly kind: 'user'; readonly id: string; readonly message: string }
  | { readonly kind: 'reply'; readonly id: string; readonly turn: number; readonly text: string; readonly live: boolean; readonly raw?: string }
  /** Another surface in the transcript, for example an artefact. The view knows how to draw it. */
  | { readonly kind: 'part'; readonly id: string; readonly part: string; readonly raw?: string };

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
  /** The agent starts to write, with no message in front of it. */
  | { readonly type: 'begin' }
  /** The reply reached its end, and the run takes what steers it. */
  | { readonly type: 'take' }
  /** The run continues with what it took. */
  | { readonly type: 'step' }
  | { readonly type: 'stream'; readonly text: string }
  /** The agent puts another surface into the feed, for example a table. */
  | { readonly type: 'part'; readonly part: string; readonly raw?: string }
  | { readonly type: 'finish' }
  // Four events for a person who tests the surface. They put a message where they want it.
  | { readonly type: 'place'; readonly id: string; readonly text: string; readonly state: DeliveryState; readonly way?: Way; readonly error?: string }
  | { readonly type: 'say'; readonly text: string; readonly raw?: string }
  /** One message goes one state further. */
  | { readonly type: 'promote'; readonly id: string }
  | { readonly type: 'clear' };

export const emptyThread = (turn = 0): Thread => ({ turn, seq: 0, rows: [], messages: {} });

export const activeReply = (thread: Thread): Extract<Row, { kind: 'reply' }> | null => {
  const last = thread.rows.at(-1);
  return last?.kind === 'reply' && last.live ? last : null;
};

/** Three states say by themselves how a message waits. */
const WAY_OF: Partial<Record<DeliveryState, Way>> = { queued: 'queue', steering_waiting: 'steer', steering: 'steer' };

/** `tray`: above the composer. `anchor`: below the live reply, where the message will stay. */
export type Zone = 'transcript' | 'anchor' | 'tray';
export const zoneOf = ({ state, way }: UserMessage): Zone => (state === 'committed' ? 'transcript' : way === 'steer' && state !== 'failed' ? 'anchor' : 'tray');

/** What the run reads now, what waits for the run, and then the line for the next turns. */
const lane = (message: UserMessage): number => (message.state === 'steering' ? 0 : zoneOf(message) === 'anchor' ? 1 : 2);

/** Everything that is not in the transcript yet, in the order in which the agent reads it. */
export const pendingOf = (thread: Thread, zone?: Zone): readonly UserMessage[] =>
  Object.values(thread.messages)
    .filter((message) => message.state !== 'committed' && (zone === undefined || zoneOf(message) === zone))
    .sort((a, b) => lane(a) - lane(b) || a.seq - b.seq);

/** 1 is the next one that opens a turn. Null: not in the line. */
export function placeInLine(thread: Thread, id: string): number | null {
  const line = pendingOf(thread, 'tray').filter((message) => message.state !== 'failed');
  const at = line.findIndex((message) => message.id === id);
  return at < 0 ? null : at + 1;
}

const change = (thread: Thread, id: string, patch: Partial<UserMessage>): Thread => {
  const message = thread.messages[id];
  return message ? { ...thread, messages: { ...thread.messages, [id]: { ...message, ...patch } } } : thread;
};

/** The run takes a message, after everything that it took before. */
const takeOne = (thread: Thread, id: string): Thread => change({ ...thread, seq: thread.seq + 1 }, id, { state: 'steering', seq: thread.seq + 1 });

const settle = (rows: readonly Row[]): readonly Row[] =>
  rows.map((row) => (row.kind === 'reply' && row.live ? { ...row, live: false } : row));

/** Rows never go away, so the number of rows gives each new reply its own id. */
const reply = (rows: readonly Row[], turn: number, text = '', live = true): Row => ({ kind: 'reply', id: `reply-${turn}-${rows.length}`, turn, text, live });

/** Ends the live reply, puts the messages after it, and starts the next reply below them. */
function bind(thread: Thread, ids: readonly string[], turn: number): Thread {
  let next: Thread = { ...thread, turn };
  for (const id of ids) next = change(next, id, { state: 'committed', turn });
  const rows = [...settle(thread.rows), ...ids.map((id): Row => ({ kind: 'user', id: `row-${id}`, message: id }))];
  return { ...next, rows: [...rows, reply(rows, turn)] };
}

/** With no live reply, the front of the line opens the next turn. A message that is still on its way holds its place. */
function pump(thread: Thread): Thread {
  if (activeReply(thread)) return thread;
  const front = pendingOf(thread).find((message) => message.state !== 'failed');
  return front && front.state !== 'sending' ? bind(thread, [front.id], thread.turn + 1) : thread;
}

function promote(thread: Thread, message: UserMessage): Thread {
  const { id } = message;
  switch (message.state) {
    case 'sending':
      return deliver(thread, { type: 'accept', id });
    case 'failed':
      return deliver(thread, { type: 'retry', id });
    case 'queued':
      return deliver(thread, { type: 'steer', id });
    case 'steering_waiting':
      // With no live reply it stands at the front now, so it opens the next turn.
      return pump(takeOne(thread, id));
    case 'steering':
      return activeReply(thread)?.text ? bind(thread, [id], thread.turn) : thread;
    case 'committed':
      return thread;
  }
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
      return pump(change(thread, event.id, { state: message.way === 'steer' ? 'steering_waiting' : 'queued' }));
    }
    case 'refuse':
      if (thread.messages[event.id]?.state !== 'sending') return thread;
      return pump(change(thread, event.id, { state: 'failed', error: event.error }));
    case 'retry': {
      const message = thread.messages[event.id];
      if (message?.state !== 'failed') return thread;
      const { error: _error, ...rest } = message;
      // In the line it keeps its place. Below the live reply it joins the end, so nothing there moves.
      const seq = message.way === 'steer' ? thread.seq + 1 : message.seq;
      return { ...thread, seq: Math.max(thread.seq, seq), messages: { ...thread.messages, [event.id]: { ...rest, seq, state: 'sending' } } };
    }
    case 'steer': {
      // It joins the end of the messages that steer the run.
      if (thread.messages[event.id]?.state !== 'queued' || !activeReply(thread)) return thread;
      const seq = thread.seq + 1;
      return change({ ...thread, seq }, event.id, { way: 'steer', state: 'steering_waiting', seq });
    }
    case 'discard': {
      const message = thread.messages[event.id];
      if (!message || message.state === 'committed' || message.state === 'sending') return thread;
      const { [event.id]: _gone, ...messages } = thread.messages;
      return { ...thread, messages };
    }
    case 'begin':
      return activeReply(thread) ? thread : { ...thread, turn: thread.turn + 1, rows: [...thread.rows, reply(thread.rows, thread.turn + 1)] };
    case 'take': {
      if (!activeReply(thread)?.text) return thread;
      let next = thread;
      for (const { id, state } of pendingOf(thread, 'anchor')) {
        if (state === 'sending') break;
        if (state === 'steering_waiting') next = takeOne(next, id);
      }
      return next;
    }
    case 'step': {
      if (!activeReply(thread)?.text) return thread;
      const ids = pendingOf(thread, 'anchor').filter((message) => message.state === 'steering').map((message) => message.id);
      return ids.length > 0 ? bind(thread, ids, thread.turn) : thread;
    }
    case 'stream': {
      const live = activeReply(thread);
      return live ? { ...thread, rows: [...thread.rows.slice(0, -1), { ...live, text: live.text + event.text }] } : thread;
    }
    case 'part': {
      // A reply with no word yet becomes the part, so also this row keeps its place.
      const live = activeReply(thread),
        empty = live?.text === '',
        before = empty ? thread.rows.slice(0, -1) : settle(thread.rows);
      const rows: readonly Row[] = [...before, { kind: 'part', id: empty ? live.id : `part-${before.length}`, part: event.part, ...(event.raw !== undefined ? { raw: event.raw } : {}) }];
      return { ...thread, rows: live ? [...rows, reply(rows, thread.turn)] : rows };
    }
    case 'finish':
      // A message that wanted to steer this run opens the next turn, so nothing is lost.
      return activeReply(thread) ? pump({ ...thread, rows: settle(thread.rows) }) : thread;
    case 'place': {
      const { id, text, state, error } = event,
        live = activeReply(thread);
      // Only a busy agent lets a message wait, and an empty reply cannot end.
      const waits = state !== 'committed' && state !== 'sending' && state !== 'failed';
      if (thread.messages[id] || (waits && !live) || (state === 'committed' && live?.text === '')) return thread;
      const way = WAY_OF[state] ?? event.way ?? 'queue';
      const seq = thread.seq + 1;
      const message: UserMessage = { id, text, way, seq, state: state === 'committed' ? 'queued' : state, ...(error === undefined ? {} : { error }) };
      const next: Thread = { ...thread, seq, messages: { ...thread.messages, [id]: message } };
      return state === 'committed' ? bind(next, [id], thread.turn + 1) : next;
    }
    case 'say': {
      const live = activeReply(thread);
      const rawMeta = event.raw !== undefined ? { raw: event.raw } : {};
      // A reply with no word yet takes the text. A reply with words ends, and the new one stands below it.
      const rows: readonly Row[] = live?.text === '' ? [...thread.rows.slice(0, -1), { ...live, text: event.text, live: false, ...rawMeta }] : [...settle(thread.rows), { ...reply(thread.rows, thread.turn, event.text, false), ...rawMeta }];
      return { ...thread, rows: live ? [...rows, reply(rows, thread.turn)] : rows };
    }
    case 'promote': {
      const message = thread.messages[event.id];
      return message ? promote(thread, message) : thread;
    }
    case 'clear':
      return pendingOf(thread).length === 0 ? thread : { ...thread, messages: Object.fromEntries(Object.entries(thread.messages).filter(([, message]) => message.state === 'committed')) };
  }
}
