// The complete workspace: the threads on the left, the feed in the middle, and a page on the right that several people see and change.
import type { ActorV1 } from '../../src/contracts/index.js';
import type { DeliveryEvent } from './delivery.js';
import { h, render, type Child } from './dom.js';
import { avatar, icon, mark, p, participant } from './preview/draw.js';
import { WORKING } from './simulation.js';

// ---------------------------------------------------------------- the people

export const PRESENCES = { solo: 'Solo', 'co-viewing': 'Co-viewing', editing: 'Editing' } as const;
export type PresenceName = keyof typeof PRESENCES;

const MIRA: ActorV1 = { id: 'mira', kind: 'human', name: 'Mira Holm' };
const JONAS: ActorV1 = { id: 'jonas', kind: 'human', name: 'Jonas Berg' };

export interface Person {
  readonly actor: ActorV1;
  readonly does: 'looks' | 'edits' | 'writes';
  /** The block of the page where this person is. Null: this person is in the thread. */
  readonly at: string | null;
}

/** Who else is here. A person who edits holds one block, and everybody else can change all the other ones. */
export function peopleIn(presence: PresenceName): readonly Person[] {
  switch (presence) {
    case 'solo':
      return [];
    case 'co-viewing':
      return [{ actor: MIRA, does: 'looks', at: 'limit' }, { actor: JONAS, does: 'looks', at: 'intro' }];
    case 'editing':
      return [{ actor: MIRA, does: 'edits', at: 'later' }, { actor: JONAS, does: 'writes', at: null }];
  }
}

const first = ({ name }: ActorV1): string => name.split(' ')[0] ?? name;

export const faces = (presence: PresenceName): Child => peopleIn(presence).map(({ actor }) => avatar(actor));

/** One line above the composer. */
export function footOf(presence: PresenceName): Child {
  if (presence === 'co-viewing') return [mark('dot', 'success'), h('span', null, 'Mira and Jonas look at this thread')];
  if (presence === 'editing') return [h('span', { class: 'typing', 'data-part': participant(JONAS.id), 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', null, 'Jonas writes a message')];
  return null;
}

// ---------------------------------------------------------------- the left panel

export interface ThreadInfo {
  readonly id: string;
  readonly title: string;
  readonly group: 'Now' | 'Earlier';
  readonly state: 'working' | 'waiting' | 'unseen' | 'quiet';
  readonly note: string;
  readonly opening: readonly DeliveryEvent[];
}

const talk = (...lines: readonly (readonly [string, string])[]): readonly DeliveryEvent[] => [
  ...lines.flatMap(([ask, answer], i): DeliveryEvent[] => [{ type: 'place', id: `t${i}`, text: ask, state: 'sending' }, { type: 'accept', id: `t${i}` }, { type: 'stream', text: answer }, { type: 'finish' }]),
];

export const THREADS: readonly ThreadInfo[] = [
  {
    id: 'uploads',
    title: 'Large files stop on a slow network',
    group: 'Now',
    state: 'working',
    note: 'Builder tests the repair',
    opening: [
      ...WORKING.slice(0, 3),
      { type: 'say', text: 'The repair is ready, and I tested it. Every file arrived, also the largest one.' },
      { type: 'part', part: 'results' },
      { type: 'stream', text: 'I now test the same case on a phone, where the connection changes more often. The help page on the right already tells people what changed.' },
      { type: 'place', id: 'w1', text: 'Test it with a file above 2 GB too.', state: 'steering_waiting' },
      { type: 'place', id: 'w2', text: 'Then tell Jonas that it is ready.', state: 'queued' },
    ],
  },
  { id: 'rule', title: 'Rule for large uploads', group: 'Now', state: 'waiting', note: 'Waits for your answer', opening: talk(['Write down the new rule for large uploads.', 'I wrote a draft. Files above 100 MB go up in parts of 8 MB, and each part gets twelve tries.\n\nIs it correct that we keep an open upload for seven days?']) },
  { id: 'words', title: 'Clear words for each error', group: 'Now', state: 'unseen', note: 'New answer', opening: talk(['Find every error text that blames the person.', 'I found three of them. "Invalid file" is the worst one, because the server was only too slow.\n\n- "Invalid file" is now "The file did not arrive. Try again."\n- "Bad request" is now "We could not read this file."\n- "Denied" is now "Only an owner can do this."']) },
  { id: 'numbers', title: 'Upload numbers for December', group: 'Earlier', state: 'quiet', note: 'Monday', opening: talk(['How many uploads failed this month?', '412 of 18,300 uploads failed. 371 of them had a file above 100 MB, and the repair is for exactly this case.']) },
  { id: 'empty', title: 'An upload with an empty file', group: 'Earlier', state: 'quiet', note: '18 December', opening: talk(['What happens with an empty file?', 'It now gives a clear reason and no retry. A test makes sure that it stays like this.']) },
];

const STATE_MARK = {
  working: () => mark('ring', 'progress'),
  waiting: () => mark('diamond', 'warning'),
  unseen: () => mark('dot', 'info'),
  quiet: () => mark('hollow', 'neutral'),
} as const;

export interface Panel {
  readonly chosen: string;
  readonly query: string;
  readonly presence: PresenceName;
  readonly pick: (id: string) => void;
  readonly search: (text: string) => void;
}

export function sidePanel({ chosen, query, presence, pick, search }: Panel): HTMLElement {
  const found = THREADS.filter((thread) => thread.title.toLowerCase().includes(query.trim().toLowerCase()));
  return h(
    'nav',
    { class: 'side', 'aria-label': 'Threads', 'data-k': 'side' },
    h('div', { class: 'side-head' }, h('strong', null, 'Upload service'), h('span', { class: 'as-caption' }, '2 agents')),
    p('field', { value: query, kind: 'search', placeholder: 'Search threads' }, { key: 'search', name: 'Search threads', on: { change: (value) => search(String(value)) } }),
    found.length === 0 ? h('p', { class: 'as-empty', 'data-k': 'none' }, 'No thread has this word.') : null,
    (['Now', 'Earlier'] as const).map((name) => {
      const threads = found.filter((thread) => thread.group === name);
      return threads.length === 0
        ? null
        : h(
            'section',
            { 'data-k': name },
            h('h4', { class: 'as-heading' }, name),
            h(
              'ul',
              { class: 'side-list' },
              threads.map(({ id, title, state, note }) =>
                h(
                  'li',
                  { 'data-k': id },
                  h(
                    'button',
                    { type: 'button', class: 'side-row', 'aria-current': id === chosen ? 'true' : null, 'data-state': state, onclick: () => pick(id) },
                    STATE_MARK[state](),
                    h(
                      'span',
                      { class: 'side-text' },
                      h('span', { class: 'side-title' }, title),
                      h('span', { class: 'side-note' }, h('span', { class: 'as-caption' }, note), id === 'uploads' ? h('span', { class: 'side-faces' }, peopleIn(presence).map(({ actor }) => avatar(actor, undefined, true))) : null),
                    ),
                  ),
                ),
              ),
            ),
          );
    }),
  );
}

// ---------------------------------------------------------------- the page on the right

type BlockKind = 'title' | 'heading' | 'text';
interface Block {
  readonly id: string;
  readonly kind: BlockKind;
  readonly text: string;
}
const PAGE: readonly Block[] = [
  { id: 'title', kind: 'title', text: 'Uploads that continue' },
  { id: 'intro', kind: 'text', text: 'A large file no longer starts again when your connection is lost. It waits, and it continues from the last part that arrived.' },
  { id: 'see', kind: 'heading', text: 'What you see' },
  { id: 'wait', kind: 'text', text: 'While a file waits, its row says "Waiting for the connection". You do not have to do anything.' },
  { id: 'limit', kind: 'text', text: 'Each part gets twelve tries. After that, the file stops and asks you what to do next.' },
  { id: 'close', kind: 'heading', text: 'When you close the page' },
  { id: 'later', kind: 'text', text: 'The upload continues when you open the page again, for seven days.' },
];
export const BLOCK_IDS: readonly string[] = PAGE.map((block) => block.id);
const TAG: Readonly<Record<BlockKind, string>> = { title: 'h3', heading: 'h4', text: 'p' };

/** What the other person writes while you look at the page. */
const ADDED = ' On a phone, keep the page open until the last part has arrived.';

/** The page that the agent wrote. You can change each block that nobody else holds, also while another person writes in the next one. */
export class Board {
  readonly root: HTMLElement;
  private readonly texts = new Map(PAGE.map(({ id, text }) => [id, text]));
  private presence: PresenceName = 'solo';
  private typed = 0;
  private mine: string | null = null;
  private timer = 0;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  show(presence: PresenceName): void {
    if (presence === this.presence && this.root.childElementCount > 0) return;
    this.presence = presence;
    clearInterval(this.timer);
    if (presence === 'editing' && this.typed < ADDED.length) {
      // A person who asks for less motion sees the finished sentence.
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) this.typed = ADDED.length;
      else this.timer = window.setInterval(() => this.type(), 110);
    }
    this.draw();
  }

  restart(): void {
    this.typed = 0;
    this.mine = null;
    for (const { id, text } of PAGE) this.texts.set(id, text);
    this.root.replaceChildren();
    const { presence } = this;
    this.presence = 'solo';
    this.show(presence);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private type(): void {
    if (++this.typed >= ADDED.length) clearInterval(this.timer);
    this.draw();
  }

  private draw(): void {
    const people = peopleIn(this.presence),
      writer = people.find((person) => person.does === 'edits');
    render(
      this.root,
      h(
        'header',
        { class: 'board-head', 'data-k': 'head' },
        icon('document'),
        h('strong', null, 'Help page'),
        writer && this.typed < ADDED.length ? p('status', { kind: 'write', value: 'saving', text: `${first(writer.actor)} writes` }) : p('status', { kind: 'write', value: 'saved' }),
        h('span', { class: 'board-faces' }, people.filter((person) => person.at !== null).map(({ actor }) => avatar(actor))),
      ),
      h(
        'div',
        { class: 'board-page', 'data-k': 'page' },
        p('image', { asset: 'asset:harbour', alt: 'A harbour in the evening, with two sailing boats', ratio: 2.8 }, { key: 'picture' }),
        PAGE.map((block) => this.block(block, people.filter((person) => person.at === block.id))),
      ),
    );
    // Near the end of the line, the name stands on the other side of the cursor.
    const caret = this.root.querySelector<HTMLElement>('.caret'),
      name = caret?.firstElementChild as HTMLElement | null | undefined;
    if (caret && name) caret.toggleAttribute('data-end', caret.offsetLeft + name.offsetWidth > (caret.closest<HTMLElement>('.block')?.clientWidth ?? 0));
  }

  private block({ id, kind }: Block, here: readonly Person[]): HTMLElement {
    const writer = here.find((person) => person.does === 'edits'),
      text = this.texts.get(id) ?? '';
    const says = here.map(({ actor, does }) => `${first(actor)} ${does === 'edits' ? 'writes here' : 'looks here'}`).join(', ');
    return h(
      'div',
      { class: 'block', 'data-k': id, 'data-mine': this.mine === id, 'data-part': here[0] ? participant(here[0].actor.id) : null, 'data-does': here[0]?.does },
      h('span', { class: 'block-who', title: says || null }, here.map(({ actor }) => avatar(actor, undefined, true)), says ? h('span', { class: 'sr' }, says) : null),
      writer
        ? h(TAG[kind], { class: 'block-text', 'data-k': 'held', 'aria-label': `${says}. You can change it when they are ready.` }, text + ADDED.slice(0, this.typed), h('span', { class: 'caret', 'aria-hidden': 'true' }, h('span', { class: 'caret-name' }, first(writer.actor))))
        : h(
            TAG[kind],
            {
              class: 'block-text',
              'data-k': 'free',
              // The browser owns the text while a person writes, so a new drawing never moves the cursor.
              'data-own': true,
              contenteditable: 'plaintext-only',
              role: 'textbox',
              'aria-multiline': 'true',
              'aria-label': `${kind === 'text' ? 'Paragraph' : 'Heading'} of the help page`,
              spellcheck: 'false',
              oninput: (event: Event) => this.texts.set(id, (event.currentTarget as HTMLElement).textContent ?? ''),
              onfocus: () => ((this.mine = id), this.draw()),
              onblur: () => ((this.mine = null), this.draw()),
            },
            text,
          ),
    );
  }
}
