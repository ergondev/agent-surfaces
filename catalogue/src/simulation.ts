// The simulated agent behind a thread window. It writes a reply word by word, and it reads messages with the rules in delivery.ts.
import { activeReply, deliver, emptyThread, pendingOf, type DeliveryEvent, type DeliveryState, type Thread, type UserMessage, type Way } from './delivery.js';

/** What a person writes, and what the agent answers. */
const TALK: readonly (readonly [string, string])[] = [
  ['Test it with a file above 2 GB too.', 'I added a file of 2.4 GB to the slow network test. It arrived in the first try, after three lost connections.'],
  ['Then update the help page.', 'The help page now says that an upload continues by itself. I removed the old advice to start again.'],
  ['Also check the retry limit for large files.', 'The limit is eight tries for each part. For files above 2 GB I raised it to twelve, because they have more parts.'],
  ['Use the short error text from the design notes.', 'Done. The text is now "The file did not arrive. Try again." It is the same in all three clients.'],
  ['Leave the settings page as it is.', 'Understood. I changed nothing in the settings, and no test there runs again.'],
  ['Tell Jonas when it is ready.', 'I wrote to Jonas, with a link to the test run.'],
  ['Show me the numbers from before the repair, too.', 'Before the repair, 31 of 50 files arrived on a slow network. Now it is 50 of 50.'],
  ['Add a test with an empty file.', 'The test is there. An empty file now gives a clear reason and no retry.'],
  ['Does it work on a slow phone too?', 'Yes. A phone needs more time, and no file starts again.'],
  ['Keep the old address of the upload page.', 'The old address still works. It opens the new page.'],
  ['How long does the server keep an open upload?', 'It keeps an open upload for seven days. The help page says so too.'],
  ['Write one line for the release notes.', 'The release notes have a new line: "An upload continues after a lost connection."'],
  ['Ask Mira to read the help page.', 'I asked Mira, and sent a link to the two changed parts.'],
  ['Remove the test files when you are done.', 'The test files are gone, and the storage is as full as before.'],
];
/** The text that a new message of each state starts with, so each state shows its own words. */
const STARTS: Readonly<Record<DeliveryState, number>> = { steering_waiting: 0, queued: 1, sending: 2, steering: 3, committed: 4, failed: 5 };

const NOTES = [
  'The slow network test ran ten times, and each file arrived.',
  'I also looked at the phone client. It uses the same code, so the repair works there too.',
  'The change has 214 lines, and 38 tests cover it.',
];

export const FIRST_ASK = 'Large files stop on a slow network. Find out why, and repair it.';
export const FOUND = 'I found the reason. After a lost connection, the client sent each file **from the beginning**, so a large file never arrived.\n\nIt now asks the server for the last part that it has, and continues from there.';
const LIVE = 'I run the slow network test now, with ten files of different sizes. The first four arrived, and none of them started again.';
const REST = ' The fifth one lost its connection twice, and it continued both times.\n\nNext I look at the text that a person sees while a file waits. Today it only says "Error", and that is wrong. The file is still in the line, and it continues without help.\n\nAfter that I try it with two files at the same time, because many people do that.';

const LOST = 'The connection was lost.';

/** A thread in the middle of its work: a finished answer, and a live reply below it. */
export const WORKING: readonly DeliveryEvent[] = [
  { type: 'place', id: 's0', text: FIRST_ASK, state: 'sending' },
  { type: 'accept', id: 's0' },
  { type: 'stream', text: FOUND },
  { type: 'place', id: 's9', text: 'Good. Prove it on a slow network.', state: 'committed' },
  { type: 'stream', text: LIVE },
];

const one = (state: DeliveryState): DeliveryEvent => ({ type: 'place', id: `p-${state}`, text: TALK[STARTS[state]]?.[0] ?? '', state, ...(state === 'failed' ? { error: LOST } : {}) });

/** What the page opens with. `normal` has the two states that wait, `all` has one message in each state. */
export function preset(state: string): readonly DeliveryEvent[] {
  if (state === 'normal') return [...WORKING, one('steering_waiting'), one('queued')];
  if (state === 'all') return [...WORKING, one('steering'), one('steering_waiting'), one('queued'), one('sending'), one('failed')];
  if (state === 'committed') return [...WORKING, one('committed'), { type: 'stream', text: 'Understood. I changed nothing in the settings.' }];
  return Object.hasOwn(STARTS, state) ? [...WORKING, one(state as DeliveryState)] : WORKING;
}

export type Added = DeliveryState | 'agent';

export class Simulation {
  thread: Thread;
  playing = false;
  way: Way = 'queue';
  failNext = false;
  /** Messages that came after the start, from a person or from a button. */
  sent = 0;
  private script: string[] = [];
  private said = 0;
  private timer = 0;
  private reading = false;
  private readonly waits = new Set<number>();
  /** Messages that move to the host now. */
  private readonly moving = new Set<string>();

  constructor(
    private readonly changed: (event: DeliveryEvent | null) => void,
    private readonly opening: readonly DeliveryEvent[],
    private readonly start: Thread = emptyThread(3),
  ) {
    this.thread = start;
    this.reset();
  }

  reset(): void {
    this.stop();
    this.thread = this.opening.reduce(deliver, this.start);
    this.script = REST.split(/(?<=\s)/);
    this.sent = this.said = 0;
    this.playing = false;
    this.timer = window.setInterval(() => this.playing && this.write(), 90);
    this.changed(null);
  }

  /** Lets the time run. A message that was on its way when the time stood still continues. */
  play(): void {
    this.playing = true;
    if (!activeReply(this.thread) && pendingOf(this.thread).length === 0) this.act({ type: 'begin' });
    for (const { id, state } of Object.values(this.thread.messages)) if (state === 'sending' && !this.moving.has(id)) this.travel(id, false);
    this.changed(null);
  }

  hold(): void {
    this.playing = false;
    this.changed(null);
  }

  stop(): void {
    clearInterval(this.timer);
    for (const wait of this.waits) clearTimeout(wait);
    this.waits.clear();
    this.moving.clear();
    this.reading = false;
  }

  act(event: DeliveryEvent): void {
    const before = activeReply(this.thread)?.id;
    this.thread = deliver(this.thread, event);
    if (event.type === 'retry') this.travel(event.id, false);
    const live = activeReply(this.thread);
    // A new reply first answers what the agent read, and then it continues with its own work.
    if (live && live.id !== before) this.script = [...this.answer(), ...(event.type === 'step' ? this.script : [])];
    this.changed(event);
  }

  /** A message from the composer. It travels like a real one, also when the time of the agent stands still. */
  send(text?: string): void {
    const id = `m${++this.sent}`;
    this.act({ type: 'send', id, text: text ?? this.words(this.sent), way: this.way });
    this.travel(id, this.failNext);
    this.failNext = false;
  }

  /** Words that no message has yet, or words that do not wait now. Two rows with the same words would look like one message in two places. */
  private words(from: number): string {
    const talk = TALK.map((_, i) => TALK[(from + i) % TALK.length]?.[0] ?? ''),
      unused = (messages: readonly UserMessage[]): string | undefined => talk.find((text) => messages.every((message) => message.text !== text));
    return unused(Object.values(this.thread.messages)) ?? unused(pendingOf(this.thread)) ?? talk[0] ?? '';
  }

  /** Follow-ups as fast as a person can press the key. */
  burst(count: number): void {
    for (let i = 0; i < count; i++) this.later(() => this.send(), i * 180);
  }

  /** Puts one message into the state that the person chose. It stays there until somebody moves it, or lets the time run. */
  add(what: Added): void {
    if (what === 'agent') {
      this.act({ type: 'say', text: NOTES[this.said++ % NOTES.length] ?? '' });
      return;
    }
    if (!activeReply(this.thread)) this.act({ type: 'begin' });
    if (what === 'committed') this.endReply();
    const free = what === 'sending' || what === 'failed',
      id = `m${++this.sent}`;
    this.act({ type: 'place', id, text: this.words(STARTS[what]), state: what, ...(free ? { way: this.way } : {}), ...(what === 'failed' ? { error: LOST } : {}) });
    if (this.playing && what === 'sending') this.travel(id, false);
  }

  /** The next message goes one state further, until it has its place in the transcript. */
  promote(id = pendingOf(this.thread)[0]?.id): void {
    if (id === undefined) return;
    if (!activeReply(this.thread)) this.act({ type: 'begin' });
    if (this.thread.messages[id]?.state === 'steering') this.endReply();
    this.act({ type: 'promote', id });
  }

  /** The agent finishes its reply, and then reads and answers everything that waits. A lost message stays, because only a person can send it again. */
  resolve(): void {
    for (let i = 0; i < 200; i++) {
      this.endReply();
      const next = pendingOf(this.thread).find((message) => message.state !== 'failed');
      if (!next) break;
      if (next.state === 'sending') this.act({ type: 'accept', id: next.id });
      else if (next.way === 'steer') {
        this.act({ type: 'take' });
        this.act({ type: 'step' });
      } else this.act({ type: 'finish' });
    }
    this.act({ type: 'finish' });
    this.hold();
  }

  /** A reply with no word yet gets its text, because an empty reply cannot end. */
  private endReply(): void {
    const live = activeReply(this.thread);
    if (live?.text !== '') return;
    this.script = [];
    this.act({ type: 'stream', text: this.answer().join('') });
  }

  /** The time that a message needs to reach the host. */
  private travel(id: string, lost: boolean): void {
    this.moving.add(id);
    this.later(() => {
      this.moving.delete(id);
      this.act(lost ? { type: 'refuse', id, error: LOST } : { type: 'accept', id });
    }, 900);
  }

  private later(fn: () => void, ms: number): void {
    const wait = window.setTimeout(() => {
      this.waits.delete(wait);
      fn();
    }, ms);
    this.waits.add(wait);
  }

  private steering = (): boolean => pendingOf(this.thread, 'anchor').some((message) => message.state === 'steering');

  /** The run needs a moment to read what steers it, so a person sees that state. */
  private readSoon(): void {
    if (this.reading) return;
    this.reading = true;
    this.later(() => {
      this.reading = false;
      if (!this.playing || !this.steering()) return;
      this.endReply();
      this.act({ type: 'step' });
    }, 1300);
  }

  private write(): void {
    if (!activeReply(this.thread)) return;
    if (this.steering()) return this.readSoon();
    const text = this.script.shift();
    if (text !== undefined) this.act({ type: 'stream', text });
    // The end of a paragraph is the end of a step, and there the run takes what waits below the reply.
    if (text !== undefined && !text.includes('\n\n') && this.script.length > 0) return;
    if (pendingOf(this.thread, 'anchor').some((message) => message.state === 'steering_waiting')) {
      this.act({ type: 'take' });
      if (this.steering()) return;
    }
    if (text === undefined) this.act({ type: 'finish' });
  }

  private answer(): string[] {
    const live = this.thread.rows.length - 1,
      asked: string[] = [];
    for (let i = live - 1; i >= 0; i--) {
      const row = this.thread.rows[i];
      if (row?.kind !== 'user') break;
      asked.unshift(this.thread.messages[row.message]?.text ?? '');
    }
    const text = asked.length === 0 ? (NOTES[this.said++ % NOTES.length] ?? '') : asked.map((question) => TALK.find(([q]) => q === question)?.[1] ?? 'I read your message in its own turn. Nothing above it moved.').join(' ');
    return `${text}\n\n`.split(/(?<=\s)/).filter(Boolean);
  }
}
