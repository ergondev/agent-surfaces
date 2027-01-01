import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APPROVAL_STATES, Approval, approvalDocument, askKey } from '../catalogue/src/approval.js';
import { BottomPill, PILL_PANELS } from '../catalogue/src/bottom-pill.js';
import { TOOLS_DOC } from '../catalogue/src/composites.js';
import { DELIVERY_STATES, activeReply, deliver, emptyThread, pendingOf, placeInLine, zoneOf, type DeliveryEvent, type DeliveryState, type Row, type Thread } from '../catalogue/src/delivery.js';
import { EDITABLE_STATES, Editable, diffLines, editableDocument, type EditableState } from '../catalogue/src/editable.js';
import { DEFAULT_LOOK, LOOKS, LOOK_NAMES, lookAsCss, lookTokens, type LookName } from '../catalogue/src/looks.js';
import { MEASURE, followsAfter, heightAround, showsLead, tail, widthsAt } from '../catalogue/src/measure.js';
import { bestMatch, findPages, navOf, type NavArea } from '../catalogue/src/nav.js';
import { AGNOSTIC, BUILT_IN, mergeSkins, parseOverlay, type TokenMap } from '../catalogue/src/overlay.js';
import { CHAPTERS, VERSIONS, history } from '../catalogue/src/page.js';
import { HOME, allPages } from '../catalogue/src/pages/index.js';
import { ThreadSurfaces } from '../catalogue/src/parts.js';
import { PRIMITIVES, Surfaces, resolveDocument } from '../catalogue/src/preview/live.js';
import { INLINE, mayOpen } from '../catalogue/src/preview/markdown.js';
import { pipelineFixture, usageFixture } from '../catalogue/src/rich-story.js';
import { Simulation, WORKING, preset } from '../catalogue/src/simulation.js';
import { ALL_SPECS, STATE_LABELS, exampleOf, hostOf, readControl, type Control, type StateName } from '../catalogue/src/specs.js';
import { choiceStory, draftStory, mainStory, triageStory } from '../catalogue/src/story.js';
import { CANVAS, DENSITIES, NO_TWEAKS, changedTokens, chromeTokens, contrastPairs, isHex, stageTokens, tokensAsCss, type Mode } from '../catalogue/src/theme.js';
import { trayTitle } from '../catalogue/src/thread.js';
import { FINDINGS, TRIAGE_FILTERS, Triage, bucketOf, rowKey, type TriageFilter } from '../catalogue/src/triage.js';
import { DEFAULT_FRAME, LIMITS, formatView, panesName, panesOpen, parseView, viewportWidth, type Known, type View } from '../catalogue/src/view.js';
import { Wire } from '../catalogue/src/wire.js';
import { THREADS, noteOf } from '../catalogue/src/workspace.js';
import { renderUsageMeter } from '../src/web/index.js';
import type { Json, Resolved } from '../src/runtime/index.js';
import { contrastRatio, parseHexToRgb } from '../src/tokens/index.js';
import { TRIAGE_STATUSES } from '../src/triage/index.js';

const MODES: readonly Mode[] = ['dark', 'light'];

/** A small random source with a fixed seed, so a failure always comes back. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) % below;
  };
}

// ---------------------------------------------------------------- the messages

const START = WORKING.reduce(deliver, emptyThread());
const run = (events: readonly DeliveryEvent[], from = START): Thread => events.reduce(deliver, from);
const read = (thread: Thread): string[] => thread.rows.flatMap((row) => (row.kind === 'user' ? [row.message] : []));
const waiting = (thread: Thread, zone?: 'tray' | 'anchor'): string[] => pendingOf(thread, zone).map((message) => message.id);

describe('message delivery', () => {
  const sentIds = (thread: Thread): string[] => Object.keys(thread.messages);
  const EVENTS: readonly DeliveryEvent['type'][] = ['accept', 'begin', 'clear', 'discard', 'finish', 'part', 'place', 'promote', 'refuse', 'retry', 'say', 'send', 'steer', 'step', 'stream', 'take'];

  function nextEvent(thread: Thread, pick: (below: number) => number, step: number): DeliveryEvent {
    const ids = sentIds(thread),
      // One of the last messages, because the old ones are all bound to a turn.
      id = ids[ids.length - 1 - pick(Math.min(8, Math.max(1, ids.length)))] ?? 'nobody',
      way = pick(2) === 0 ? 'steer' : 'queue';
    switch (pick(20)) {
      case 0:
      case 1:
      case 2:
        return { type: 'send', id: `m${step}`, text: `Message ${step}`, way };
      case 3:
      case 4:
      case 5:
        return { type: 'accept', id };
      case 6:
        return { type: 'refuse', id, error: 'Lost' };
      case 7:
        return { type: 'retry', id };
      case 8:
        return { type: 'steer', id };
      case 9:
        return pick(12) === 0 ? { type: 'clear' } : { type: 'discard', id };
      case 10:
        return { type: 'take' };
      case 11:
        return { type: 'step' };
      case 12:
        return { type: 'part', part: 'table' };
      case 13:
        return { type: 'say', text: 'A complete answer.' };
      case 14:
        return { type: 'place', id: `m${step}`, text: `Message ${step}`, state: DELIVERY_STATES[pick(6)] as DeliveryState, way };
      case 15:
        return { type: 'promote', id };
      case 16:
        return { type: 'begin' };
      case 17:
        return { type: 'finish' };
      default:
        return { type: 'stream', text: 'word ' };
    }
  }

  /** The name of the first promise that an event broke, or null. */
  function broken(before: Thread, event: DeliveryEvent, after: Thread): string | null {
    const state = (thread: Thread, id: string): string | undefined => thread.messages[id]?.state,
      own = 'id' in event ? event.id : null;

    // The transcript grows only at its end, and only the live reply changes.
    if (after.rows.length < before.rows.length) return 'a row went away';
    if (before.rows.some((row, i) => after.rows[i]?.id !== row.id)) return 'a row moved';
    const still = (row: Row, i: number): boolean => (row.kind === 'reply' && row.live) || JSON.stringify(after.rows[i]) === JSON.stringify(row);
    if (!before.rows.every(still)) return 'a finished row changed';
    if (after.rows.filter((row) => row.kind === 'reply' && row.live).length > 1) return 'two live replies';

    // Only a person takes a message away, and a bound message is final.
    const gone = sentIds(before).filter((id) => !after.messages[id]);
    const allowed = event.type === 'clear' || (event.type === 'discard' && gone.join() === event.id);
    if (gone.some((id) => state(before, id) === 'committed') || (gone.length > 0 && !allowed)) return 'a message was lost';
    if (sentIds(before).some((id) => state(before, id) === 'committed' && state(after, id) !== 'committed')) return 'a bound message changed';

    // What the agent reads now stood in front of everything that still waits. Only a person can move a message to the front.
    const line = waiting(before).filter((id) => state(before, id) !== 'failed' && state(after, id) !== 'failed');
    const now = line.filter((id) => state(after, id) === 'committed');
    if (event.type !== 'promote' && now.some((id, i) => line[i] !== id)) return 'a message overtook another one';

    // One message can change its place, but the other ones never change their order.
    const others = (one: Thread, other: Thread): string => waiting(one).filter((id) => id !== own && waiting(other).includes(id)).join();
    if (others(before, after) !== others(after, before)) return 'the line changed its order';

    // The line never stands still: with no live reply, its front is on its way to the host, or there is no line.
    const front = pendingOf(after).find((message) => message.state !== 'failed');
    if (!activeReply(after) && front && front.state !== 'sending') return 'the line stands still';

    // Each message stands at exactly one place.
    const bound = sentIds(after).filter((id) => state(after, id) === 'committed');
    if ([...read(after)].sort().join() !== [...bound].sort().join()) return 'a message is not in the transcript once';
    const places = [...bound, ...waiting(after, 'tray'), ...waiting(after, 'anchor')];
    return places.length === sentIds(after).length && new Set(places).size === places.length ? null : 'a message has no place, or two';
  }

  it('never moves a row, never loses a message and never lets one overtake another', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 80; seed++) {
      const pick = random(seed);
      let thread = emptyThread();
      for (let step = 0; step < 160; step++) {
        const event = nextEvent(thread, pick, step),
          next = deliver(thread, event),
          fault = broken(thread, event, next);
        if (fault) throw new Error(`${fault}: seed ${seed}, step ${step}, ${JSON.stringify(event)}`);
        if (next !== thread) seen.add(event.type);
        thread = next;
      }
    }
    // The random events really used every part of the model.
    expect([...seen].sort()).toEqual(EVENTS);
  });

  it('answers rapid follow-ups in the order in which they were sent, also when the host accepts them in another order', () => {
    let thread = run(['a', 'b', 'c'].map((id): DeliveryEvent => ({ type: 'send', id, text: id, way: 'queue' })));
    thread = run(['c', 'a', 'b'].map((id): DeliveryEvent => ({ type: 'accept', id })), thread);
    expect(thread.rows).toEqual(START.rows);
    expect(['a', 'b', 'c'].map((id) => placeInLine(thread, id))).toEqual([1, 2, 3]);
    for (let i = 0; i < 3; i++) thread = deliver(thread, { type: 'finish' });
    expect(read(thread)).toEqual([...read(START), 'a', 'b', 'c']);
  });
});

describe('the two ways to wait', () => {
  const both = run([
    { type: 'send', id: 'later', text: 'Later', way: 'queue' },
    { type: 'accept', id: 'later' },
    { type: 'send', id: 'now', text: 'Now', way: 'steer' },
    { type: 'accept', id: 'now' },
  ]);

  it('puts a queued message above the composer, and a steering one into the feed below the live reply', () => {
    expect([both.messages['later']?.state, both.messages['now']?.state]).toEqual(['queued', 'steering_waiting']);
    expect(waiting(both, 'tray')).toEqual(['later']);
    expect(waiting(both, 'anchor')).toEqual(['now']);
    // The live reply is still the last row of the transcript, so the waiting message stands directly below it.
    expect(both.rows).toEqual(START.rows);
    expect(both.rows.at(-1)).toBe(activeReply(both));
  });

  it('reads the steering message when the live reply ends, in the same turn, and leaves the queued one in its place', () => {
    const taken = deliver(both, { type: 'take' });
    expect(taken.messages['now']?.state).toBe('steering');
    expect(taken.rows).toBe(both.rows);
    const stepped = deliver(taken, { type: 'step' });
    expect(stepped.messages['now']).toMatchObject({ state: 'committed', turn: both.turn });
    // The message takes the place below the reply where it already stood, and the next reply comes after it.
    expect(stepped.rows.slice(START.rows.length)).toMatchObject([{ kind: 'user', message: 'now' }, { kind: 'reply', turn: both.turn, live: true }]);
    expect(waiting(stepped)).toEqual(['later']);
  });

  it('opens the next turn with the steering message when the run ends first', () => {
    const ended = deliver(both, { type: 'finish' });
    expect(ended.messages['now']).toMatchObject({ state: 'committed', turn: both.turn + 1 });
    expect(ended.messages['later']?.state).toBe('queued');
  });

  it('moves a queued message into the feed when a person steers with it, behind the ones that already wait there', () => {
    const steered = deliver(both, { type: 'steer', id: 'later' });
    expect(steered.messages['later']?.state).toBe('steering_waiting');
    expect(waiting(steered, 'anchor')).toEqual(['now', 'later']);
    expect(waiting(steered, 'tray')).toEqual([]);
  });

  it('keeps a message that was not sent out of the feed, because the agent does not have it', () => {
    const lost = run([{ type: 'send', id: 'x', text: 'X', way: 'steer' }, { type: 'refuse', id: 'x', error: 'Lost' }], both);
    expect(waiting(lost, 'anchor')).toEqual(['now']);
    expect(waiting(lost, 'tray')).toEqual(['later', 'x']);
    const again = run([{ type: 'retry', id: 'x' }, { type: 'accept', id: 'x' }], lost);
    expect(waiting(again, 'anchor')).toEqual(['now', 'x']);
  });

  it('names what the tray holds, and never calls a lost message queued', () => {
    const title = (...states: DeliveryState[]): string => trayTitle(pendingOf(run(states.map((state, i) => ({ type: 'place', id: `x${i}`, text: 'x', state }))), 'tray'));
    expect(title('queued')).toBe('Queued for the next turn');
    expect(title('queued', 'sending')).toBe('2 queued for the next turns');
    expect(title('queued', 'sending', 'failed')).toBe('2 queued, 1 not sent');
    expect(title('failed')).toBe('This message was not sent');
    expect(title('failed', 'failed')).toBe('2 messages were not sent');
  });

  it('opens the page with each state alone, with both that wait, and with all six', () => {
    const states = (name: string): DeliveryState[] => pendingOf(run(preset(name), emptyThread(3))).map((message) => message.state);
    expect(states('normal')).toEqual(['steering_waiting', 'queued']);
    expect(new Set(states('all'))).toEqual(new Set(DELIVERY_STATES.filter((state) => state !== 'committed')));
    for (const state of DELIVERY_STATES) expect(states(state), state).toEqual(state === 'committed' ? [] : [state]);
    const place: Readonly<Record<DeliveryState, string>> = { sending: 'tray', queued: 'tray', failed: 'tray', steering_waiting: 'anchor', steering: 'anchor', committed: 'transcript' };
    for (const message of Object.values(run(preset('all'), emptyThread(3)).messages)) expect(zoneOf(message), message.state).toBe(place[message.state]);
  });
});

describe('the buttons of the delivery page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('builds any combination, and moves no row while it does', () => {
    let rows: readonly Row[] = [];
    const sim: Simulation = new Simulation((event) => {
      if (!event) return;
      expect(rows.every((row, i) => sim.thread.rows[i]?.id === row.id), JSON.stringify(event)).toBe(true);
      rows = sim.thread.rows;
    }, preset('all'));
    rows = sim.thread.rows;
    for (const what of [...DELIVERY_STATES, 'agent', ...DELIVERY_STATES] as const) sim.add(what);
    const count = (state: DeliveryState): number => Object.values(sim.thread.messages).filter((message) => message.state === state).length;
    // One from the start and two from the buttons. The start has two messages that are already read.
    for (const state of DELIVERY_STATES) expect(count(state), state).toBe(state === 'committed' ? 4 : 3);

    const order = waiting(sim.thread).filter((id) => sim.thread.messages[id]?.state !== 'failed');
    sim.resolve();
    // The agent reads all of them in the order of the screen. A lost message stays, because only a person can send it again.
    expect(read(sim.thread).slice(-order.length)).toEqual(order);
    expect(pendingOf(sim.thread).map((message) => message.state)).toEqual(['failed', 'failed', 'failed']);
    sim.act({ type: 'clear' });
    expect(pendingOf(sim.thread)).toEqual([]);
    sim.reset();
    expect(sim.thread).toEqual(run(preset('all'), emptyThread(3)));
    sim.stop();
  });

  it('never shows the same words twice among the messages that wait', () => {
    for (const start of ['normal', 'all']) {
      const sim = new Simulation(() => undefined, preset(start));
      for (const what of ['queued', 'steering_waiting', 'sending', 'steering', 'failed', 'queued'] as const) sim.add(what);
      for (let i = 0; i < 3; i++) sim.send();
      const texts = pendingOf(sim.thread).map((message) => message.text);
      expect(texts).toHaveLength(start === 'all' ? 14 : 11);
      expect(texts.filter((text, i) => texts.indexOf(text) !== i), start).toEqual([]);
      sim.stop();
    }
  });

  it('moves the next message one state further with each press, until the agent has read it', () => {
    const sim = new Simulation(() => undefined, preset('queued')),
      state = (): string | undefined => sim.thread.messages['p-queued']?.state,
      seen = [state()];
    for (let i = 0; i < 3; i++) {
      sim.promote();
      seen.push(state());
    }
    expect(seen).toEqual(['queued', 'steering_waiting', 'steering', 'committed']);
    sim.stop();
  });

  it('reads and answers everything when the time runs, also what a button added on the way', () => {
    const sim = new Simulation(() => undefined, preset('all'));
    sim.play();
    vi.advanceTimersByTime(3000);
    sim.add('steering');
    sim.add('sending');
    sim.burst(3);
    vi.advanceTimersByTime(240_000);
    expect(pendingOf(sim.thread).map((message) => message.state)).toEqual(['failed']);
    expect(activeReply(sim.thread)).toBeNull();
    expect(sim.thread.rows.every((row) => row.kind !== 'reply' || row.text !== '')).toBe(true);
    sim.stop();
  });
});

// ---------------------------------------------------------------- the pages

describe('the first page and the list of pages', () => {
  const pages = allPages(),
    at = (path: string, query = '', reference: boolean | null = null): readonly NavArea[] => navOf(pages, { path, query, reference }),
    names = (area: NavArea | undefined): string[] => area?.groups.flatMap((group) => group.pages.map((page) => page.title)) ?? [];

  it('opens with the complete agent UI', () => {
    const known: Known = { paths: new Map(pages.map((page) => [page.path, new Set(page.states?.map((state) => state.id))])), skins: new Set(['agnostic']), home: HOME, skin: 'agnostic', mode: 'dark' };
    for (const address of ['/base/', '/base/index.html', '/base/no/such/page']) expect(parseView(address, '', '/base/', known), address).toMatchObject({ path: 'workspace', layout: 'studio' });
    expect(pages[0]).toMatchObject({ path: HOME, title: 'Workspace' });
  });

  it('puts the live surfaces first, then the rich transcript components, then the foundations, and the primitives as one closed line at the end', () => {
    const [live, transcript, foundations, reference, ...rest] = at(HOME);
    expect(names(live)).toEqual(['Workspace', 'Thread transcript', 'Rich transcript', 'Message delivery', 'Composer approval', 'Triage in transcript', 'Choice UI', 'Editable text & Markdown', 'Disk & Partition Planner', 'Visual directions']);
    expect(transcript).toMatchObject({ id: 'transcript', title: 'Rich transcript components', open: null, count: 10 });
    expect(names(transcript)).toEqual([
      'Thinking status',
      'Tool call trace',
      'Delegation run',
      'Run plan',
      'Context & usage meter',
      'Citations & sources',
      'Release / CI pipeline',
      'Batch triage & findings',
      'Diff & review block',
      'Structured error',
    ]);
    expect(names(foundations)).toEqual(['Colour and contrast', 'Typography', 'Space, radius and motion', 'Surface and quiet rules']);
    expect(reference).toEqual({ id: 'reference', title: 'Reference: Primitives', open: false, count: 29, groups: [] });
    expect(rest).toEqual([]);
    // The three parts above it are always open, so they need no switch.
    expect([live?.open, transcript?.open, foundations?.open]).toEqual([null, null, null]);
  });

  it('gives every split rich transcript page its own controls, rules, and snippet', () => {
    const expectedPaths = [
      'transcript/thinking',
      'transcript/tool-calls',
      'transcript/delegation',
      'transcript/run-plan',
      'transcript/usage-meter',
      'transcript/citations',
      'transcript/release-pipeline',
      'transcript/batch-triage',
      'transcript/diff-review',
      'transcript/structured-error',
    ];
    const solo = pages.filter((page) => page.area === 'transcript');
    expect(solo.map((page) => page.path)).toEqual(expectedPaths);
    const dummyCtx = {
      view: parseView('/base/transcript/thinking', '', '/base/', { paths: new Map(), skins: new Set(['agnostic']), home: HOME, skin: 'agnostic', mode: 'dark' }),
      tokens: {},
      skin: AGNOSTIC,
      go: () => undefined,
      href: (p: string) => p,
      redraw: () => undefined,
      copy: () => undefined,
    };
    for (const page of solo) {
      expect(page.group, page.path).toBe('Rich transcript');
      expect(Object.keys(page.controls ?? {}).length, page.path).toBeGreaterThan(0);
      expect(page.rules?.length ?? 0, page.path).toBeGreaterThan(0);
      expect(page.snippets?.(dummyCtx).length ?? 0, page.path).toBeGreaterThan(0);
    }
  });

  it('opens the reference for a person who presses it, who searches, or who reads one of its pages', () => {
    const all = pages.filter((page) => page.area === 'reference').map((page) => page.title);
    expect(all).toHaveLength(30);
    for (const areas of [at(HOME, '', true), at('primitives'), at('primitives/button')]) {
      expect(areas.at(-1)).toMatchObject({ id: 'reference', open: true, count: 29 });
      expect([...names(areas.at(-1))].sort()).toEqual([...all].sort());
    }
    // A person can close it again, also on one of its pages.
    expect(at('primitives/button', '', false).at(-1)).toMatchObject({ open: false, groups: [] });
    // A search shows what it found and needs no switch.
    expect(at(HOME, 'button', false).at(-1)).toMatchObject({ id: 'reference', open: null });
    expect(names(at(HOME, 'button', false).at(-1))).toContain('Button');
  });

  it('finds a page by any of its words, and opens the best one', () => {
    expect(findPages(pages, '')).toHaveLength(pages.length);
    expect(findPages(pages, '  TRIAGE  transcript ').map((page) => page.path)).toEqual(['surfaces/triage-list', 'transcript/batch-triage']);
    expect(findPages(pages, 'no such page')).toEqual([]);
    for (const [query, path] of [['work', 'workspace'], ['draft', 'surfaces/editable-text'], ['approval', 'surfaces/approval'], ['slider', 'primitives/slider'], ['colour', 'foundations/colour']] as const) expect(bestMatch(pages, query)?.path, query).toBe(path);
    expect(bestMatch(pages, '')).toBeUndefined();
  });

  it('keeps every address of the last version, and gives each page a chapter and rules', () => {
    const paths = pages.map((page) => page.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual(expect.arrayContaining(['workspace', 'messages/delivery', 'surfaces/thread', 'surfaces/rich-transcript', 'surfaces/approval', 'surfaces/editable-text', 'surfaces/triage-list', 'surfaces/choice', 'foundations/directions', 'foundations/colour', 'foundations/type', 'foundations/space', 'foundations/surface', 'primitives']));
    for (const page of pages) {
      expect(Object.keys(CHAPTERS), page.path).toContain(page.group);
      expect(page.rules?.length, page.path).toBeGreaterThan(0);
      // The version of a page is the one of its last change.
      expect(page.changes[0]?.version, page.path).toBe(page.version);
    }
    expect(Object.keys(VERSIONS)).toContain(pages[0]?.version);
    expect(history({ '0.1.0': 'One', '0.3.0': 'Three' })).toMatchObject({ version: '0.3.0', changes: [{ text: 'Three' }, { text: 'One' }] });
  });
});

// ---------------------------------------------------------------- the surfaces in the transcript

describe('the surfaces inside the transcript', () => {
  const partsOf = (thread: Thread): string[] => thread.rows.flatMap((row) => (row.kind === 'part' ? [row.part] : []));

  it('shows every flagship surface in the conversation of the workspace, with the findings directly above the live reply', () => {
    const workspace = run(THREADS[0]?.opening ?? [], emptyThread(3)),
      transcript = run(mainStory({ picture: true }), emptyThread(3));
    expect(partsOf(workspace)).toEqual(['tools', 'choice', 'results', 'draft', 'triage']);
    expect(partsOf(transcript)).toEqual(['tools', 'choice', 'results', 'draft', 'picture', 'triage']);
    for (const thread of [workspace, transcript]) {
      const [found, triage, live] = thread.rows.slice(-3);
      expect(found).toMatchObject({ kind: 'reply', live: false });
      expect(triage).toMatchObject({ kind: 'part', part: 'triage' });
      expect(live).toBe(activeReply(thread));
      // One message steers the run and stands in the feed. The other one waits for its own turn, above the composer.
      expect(pendingOf(thread).map((message) => [message.state, zoneOf(message)])).toEqual([['steering_waiting', 'anchor'], ['queued', 'tray']]);
    }
  });

  it('puts the surface of each page into a live thread, between the agent that explains it and the reply that goes on', () => {
    for (const [story, part] of [[triageStory, 'triage'], [choiceStory, 'choice'], [draftStory(false), 'draft'], [draftStory(true), 'draft']] as const) {
      const thread = run(story, emptyThread(3)),
        at = thread.rows.findIndex((row) => row.kind === 'part');
      expect(partsOf(thread)).toEqual([part]);
      expect(thread.rows[at - 1]).toMatchObject({ kind: 'reply', live: false });
      expect(thread.rows.slice(at + 1)).toEqual([activeReply(thread)]);
    }
  });

  it('lets a surface be wider than the text, and keeps the row of tools at the width of the text', () => {
    const surfaces = new ThreadSurfaces('test', { changed: () => undefined, compose: () => undefined });
    for (const name of ['triage', 'choice', 'draft', 'results', 'picture']) expect(surfaces.part(name).wide, name).toBe(true);
    expect(surfaces.part('tools').wide).toBeUndefined();
  });

  it('shares one list of traffic between all surfaces of a thread, and starts again with new ones', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const changed: (string | undefined)[] = [],
      surfaces = new ThreadSurfaces('test', { changed: (part) => changed.push(part), compose: () => undefined });
    void surfaces.triage.defer(['words']);
    // Only the row that holds the list draws again.
    expect(new Set(changed)).toEqual(new Set(['triage']));
    await vi.advanceTimersByTimeAsync(600);
    surfaces.approval.decide('approve', 'sha256:1');
    surfaces.draft.host().act?.({ type: 'text.submit', payload: { id: 't-9', base: 'sha256:41d0', text: 'New text' } } as never);
    expect(surfaces.wire.lines.map((line) => line.text.split(':')[0])).toEqual(['text.submit', 'approval.decide', 'set_status']);
    const before = surfaces.triage;
    void before.approve(['address']);
    surfaces.reset();
    await vi.advanceTimersByTimeAsync(20_000);
    // An answer to the old surfaces changes nothing in the new ones.
    expect([surfaces.wire.lines, surfaces.approval.state, surfaces.triage === before]).toEqual([[], 'pending', false]);
    expect(surfaces.triage.findings).toEqual(FINDINGS);
    surfaces.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('says in the list of threads how many findings wait, and what the agent does when none waits', () => {
    const [first, second] = THREADS;
    if (!first || !second) throw new Error('two threads');
    expect([3, 1, 0].map((waits) => noteOf(first, waits))).toEqual(['3 findings wait', '1 finding waits', first.note]);
    expect(noteOf(second, 3)).toBe(second.note);
  });
});

describe('the findings in the transcript', () => {
  let wire: Wire, list: Triage, composed: string[];
  const statusOf = (id: string): string | undefined => list.findings.find((item) => item.id === id)?.status,
    rows = (): string[] => list.rows.map((item) => item.id),
    counts = (): number[] => (Object.keys(TRIAGE_FILTERS) as TriageFilter[]).map((filter) => list.count(filter));
  beforeEach(() => {
    vi.useFakeTimers();
    wire = new Wire();
    composed = [];
    list = new Triage('test', wire, { changed: () => undefined, compose: (text) => composed.push(text) });
  });
  afterEach(() => {
    list.stop();
    vi.useRealTimers();
  });

  it('puts each state into exactly one filter', () => {
    expect(new Set(TRIAGE_STATUSES.map((status) => bucketOf({ status })))).toEqual(new Set(['decide', 'work', 'later', 'done']));
    const [all = 0, ...rest] = counts();
    expect([all, rest]).toEqual([6, [3, 1, 1, 1]]);
    expect(rest.reduce((sum, count) => sum + count, 0)).toBe(all);
  });

  it('keeps the rows of a filter until the next choice, so nothing goes away under the pointer', () => {
    list.show('decide');
    expect(rows()).toEqual(['address', 'words', 'empty']);
    void list.defer(['words']);
    // The new state and the new number show at once, and the row stays.
    expect([statusOf('words'), list.count('decide'), rows()]).toEqual(['deferred', 2, ['address', 'words', 'empty']]);
    list.show('decide');
    expect(rows()).toEqual(['address', 'empty']);
    list.show('all');
    expect(rows()).toHaveLength(6);
  });

  it('starts the approved findings, and the agent repairs one after the other', async () => {
    list.select(['address', 'empty']);
    void list.approve(list.selected);
    // They leave the selection, and the next press can begin another one.
    expect(list.selected).toEqual([]);
    await vi.advanceTimersByTimeAsync(600);
    expect([statusOf('address'), statusOf('empty')]).toEqual(['in_progress', 'in_progress']);
    await vi.advanceTimersByTimeAsync(5000);
    expect([statusOf('address'), statusOf('empty')]).toEqual(['auto_fixed', 'in_progress']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(statusOf('empty')).toBe('auto_fixed');
    expect(wire.lines.map((line) => line.from)).toEqual(['agent', 'agent', 'you']);
  });

  it('leaves a finding alone that is ready, and one that a person takes back while the agent works', async () => {
    void list.approve(['library', 'progress']);
    void list.defer(['library', 'names']);
    await vi.advanceTimersByTimeAsync(600);
    expect(wire.lines).toEqual([]);
    void list.approve(['words']);
    await vi.advanceTimersByTimeAsync(2000);
    void list.defer(['words']);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(statusOf('words')).toBe('deferred');
  });

  it.each([
    ['Approve', 'needs_decision', () => list.approve(['words'])],
    ['Defer', 'deferred', () => list.defer(['words'])],
  ])('takes %s back when the host refuses it, and says why', async (_name, meanwhile, act) => {
    list.refuseNext = true;
    void act();
    expect(statusOf('words')).toBe(meanwhile);
    await vi.advanceTimersByTimeAsync(600);
    expect(statusOf('words')).toBe('needs_decision');
    expect(wire.lines).toMatchObject([{ from: 'host', text: expect.stringContaining('Another person changed it first.') }]);
    // Only one change was refused.
    void act();
    await vi.advanceTimersByTimeAsync(600);
    expect(statusOf('words')).not.toBe('needs_decision');
  });

  it('puts a question about a finding into the composer, where the person can change it', async () => {
    void list.talk('address');
    await vi.advanceTimersByTimeAsync(600);
    expect(composed).toEqual(['About "A signed address is valid for seven days": ']);
  });

  it('opens in each of its states', () => {
    list.load('selected');
    expect(list.selected).toEqual(['words', 'empty']);
    list.load('answered');
    expect(list.count('decide')).toBe(0);
  });

  it('follows the agent when it changes a finding by itself', () => {
    for (let i = 0; i < 12; i++) list.agentStep();
    // Everything that was open is ready, and the findings that need a person still wait.
    expect(counts()).toEqual([6, 2, 0, 1, 3]);
  });

  it('has a key for each thing that a person does, and leaves a menu and the browser their own keys', () => {
    const key = (name: string, more: object = {}): Parameters<typeof rowKey>[0] => ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...more });
    const on = (within: 'row' | 'control' | 'menu'): (string | null)[] => ['ArrowDown', 'k', 'Home', 'End', ' ', 'X', 'a', 'd', 'Escape', 'q'].map((name) => rowKey(key(name), within));
    expect(on('row')).toEqual(['next', 'previous', 'first', 'last', 'select', 'select', 'approve', 'defer', 'clear', null]);
    // Space presses the button that has the focus.
    expect(on('control')).toEqual(['next', 'previous', 'first', 'last', null, 'select', 'approve', 'defer', 'clear', null]);
    expect(new Set(on('menu'))).toEqual(new Set([null]));
    for (const more of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }]) expect(rowKey(key('a', more), 'row')).toBeNull();
  });
});

describe('the measure of the feed', () => {
  it('keeps the text at a comfortable width, and gives an artefact 85 to 90% of the panel', () => {
    for (let panel = MEASURE.narrow; panel <= 2000; panel += 20) {
      const { prose, breakout } = widthsAt(panel, 'breakout');
      expect(prose, `${panel}`).toBeLessThanOrEqual(680);
      expect(breakout / panel, `${panel}`).toBeGreaterThanOrEqual(0.85);
      expect(breakout / panel, `${panel}`).toBeLessThanOrEqual(0.9);
      // Clearly wider than the text, and never at the outer edge.
      expect(breakout / prose, `${panel}`).toBeGreaterThan(1.2);
      expect((panel - breakout) / 2, `${panel}`).toBeGreaterThanOrEqual(32);
    }
    expect(widthsAt(960, 'breakout').prose).toBe(680);
  });

  it('gives a phone nearly all of its width, and still never touches the edge', () => {
    const { prose, breakout } = widthsAt(366, 'breakout');
    expect(prose).toBeGreaterThan(320);
    expect(breakout).toBeGreaterThan(prose);
    expect(breakout).toBeLessThan(366);
  });

  it('gives everything the width of the text in the standard measure', () => {
    for (const panel of [366, 700, 960, 1400]) {
      const { prose } = widthsAt(panel, 'breakout');
      expect(widthsAt(panel, 'standard')).toEqual({ prose, breakout: prose });
    }
  });
});

describe('the end of the feed', () => {
  const at = { replyEnd: 900, lastEnd: 900, zone: 300, cover: 120, line: 24, view: 700, top: 0 };

  it('does not move for a message, a tray or an approval that fits into the free zone', () => {
    const { target } = tail(at);
    for (const more of [{ lastEnd: 990 }, { cover: 290 }, { lastEnd: 1000, cover: 200 }]) expect(tail({ ...at, ...more }).target).toBe(target);
    expect(tail({ ...at, lastEnd: 1000, cover: 260 }).target).toBe(target + 60);
  });

  it('never becomes shorter than what a person sees, and always keeps the end of the live reply in view', () => {
    for (let top = 0; top <= 1200; top += 100) expect(tail({ ...at, top }).length).toBeGreaterThanOrEqual(top + at.view);
    for (let lastEnd = 900; lastEnd <= 4000; lastEnd += 100) expect(at.replyEnd - tail({ ...at, lastEnd }).target).toBeGreaterThanOrEqual((at.view - at.cover) * 0.2);
    // A composer that covers nearly everything still leaves two lines of the reply.
    for (let cover = 120; cover <= 900; cover += 60) expect(at.replyEnd - tail({ ...at, lastEnd: 1400, cover }).target).toBeGreaterThanOrEqual(at.line * 2);
  });

  it('shows the message that waits completely above a tall composer, also in a low window', () => {
    // The workspace on a screen of 900 px. The tray and the approval cover 376 of 556 px, and 16 px stay free above them.
    const low = { ...at, lastEnd: 986, zone: 245, cover: 392, view: 556 };
    const { target } = tail(low);
    expect(low.lastEnd - target).toBeLessThanOrEqual(low.view - low.cover);
    expect(low.replyEnd - target).toBeGreaterThanOrEqual(low.line * 2);
  });
});

describe('the window of a thread in its page', () => {
  it('gives the window of a thread the height that the page leaves, at each place of the scroll', () => {
    // The window starts at 168 and the canvas ends 12 px below it, so 780 px leave 600 px for the window.
    expect(780 - heightAround({ top: 168, bottom: 776 }, 788, 0)).toBe(600);
    // A new height of the window changes nothing, so it finds its place in one step.
    for (const height of [400, 600, 900]) expect(heightAround({ top: 168, bottom: 168 + height }, 180 + height, 0)).toBe(180);
    // And a scroll of the page changes nothing too.
    for (const scrolled of [0, 40, 300]) expect(heightAround({ top: 168 - scrolled, bottom: 768 - scrolled }, 780 - scrolled, scrolled)).toBe(180);
  });

  it('opens a small thread at the surface itself, and a high one with the sentence above it', () => {
    const lead = 48;
    // The landing page at 1600 by 1000, and on a laptop with 780 px and on a phone, each with an approval in the composer.
    expect(showsLead(lead, 692, 319)).toBe(true);
    expect(showsLead(lead, 548, 319)).toBe(false);
    expect(showsLead(72, 608, 337)).toBe(false);
    // Without an approval, the same laptop has room for it.
    expect(showsLead(lead, 507, 92)).toBe(true);
  });
});

describe('who moves the feed', () => {
  it('stops for a person who goes up, also in very small steps, and starts again at the end', () => {
    // A smooth wheel starts with less than one pixel. The view let go before, and this must not bring it back.
    expect(followsAfter(false, { was: 600, now: 599.6, target: 600 })).toBe(false);
    expect(followsAfter(true, { was: 600, now: 560, target: 600 })).toBe(false);
    expect(followsAfter(false, { was: 560, now: 580, target: 600 })).toBe(false);
    expect(followsAfter(false, { was: 580, now: 597, target: 600 })).toBe(true);
  });

  it('changes nothing when the page itself moved the feed', () => {
    for (const follows of [true, false]) expect(followsAfter(follows, { was: 600, now: 600, target: 600 })).toBe(follows);
  });
});

// ---------------------------------------------------------------- the visual directions

describe('visual directions', () => {
  const NO_EDGE = '0 0 transparent';
  const neutral = (look: LookName): TokenMap => lookTokens(look, stageTokens(AGNOSTIC, 'dark', NO_TWEAKS), 'dark');
  /** All edges of a direction. A menu or a dialog over the surface always has a shadow, so it is not in the list. */
  const edges = (look: LookName): TokenMap => Object.fromEntries(Object.entries(neutral(look)).filter(([name]) => name.endsWith('-edge') && name !== '--look-float-edge'));

  it('has the five directions of the review, and starts with the one that has no border', () => {
    expect(Object.values(LOOKS).map((look) => look.label)).toEqual(['Tonal Steps', 'Flat Typographic + Left Rail', 'Soft Luminous Inset', 'Borderless Chrome + Faint Row Dividers', 'Quiet Hairline']);
    expect(DEFAULT_LOOK).toBe('tonal');
  });

  it('gives a value to each name that a style reads, in each direction', () => {
    const src = fileURLToPath(new URL('../catalogue/src/', import.meta.url)),
      styles = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.css'));
    const used = new Set(styles.flatMap((file) => [...readFileSync(src + file, 'utf8').matchAll(/var\((--look-[a-z0-9-]+)/g)].map(([, name = '']) => name)));
    expect(used.size).toBeGreaterThan(30);
    for (const look of LOOK_NAMES) expect(Object.keys(neutral(look)), look).toEqual(expect.arrayContaining([...used]));
  });

  it('draws no frame around an object in the four borderless directions, and a line of 1 px in the last one', () => {
    for (const look of ['tonal', 'rail', 'inset', 'dividers'] as const) expect(Object.values(edges(look)).join(' '), look).not.toContain('inset 0 0 0 1px');
    expect(edges('hairline')['--look-object-edge']).toMatch(/^inset 0 0 0 1px /);

    // Tonal Steps has no edge and no line at all.
    expect(new Set(Object.values(edges('tonal')))).toEqual(new Set([NO_EDGE]));
    expect(neutral('tonal')).toMatchObject({ '--look-line': 'transparent', '--look-chrome-line': 'transparent' });
    // The rail marks only what is active or waits.
    expect(edges('rail')['--look-object-edge']).toBe(NO_EDGE);
    for (const name of ['--look-panel-active-edge', '--look-pending-edge', '--look-tray-edge']) expect(edges('rail')[name]).toMatch(/^inset 2px 0 0 /);
    // The light stands on the upper inner edge.
    expect(edges('inset')['--look-object-edge']).toMatch(/^inset 0 1px 0 rgb\(255 255 255/);
    // A line only between two rows of data.
    expect(edges('dividers')['--look-object-edge']).toBe(NO_EDGE);
    expect(neutral('dividers')['--look-line']).not.toBe('transparent');
    expect(neutral('dividers')['--look-chrome-line']).toBe('transparent');
  });

  it.each(LOOK_NAMES.flatMap((look) => BUILT_IN.flatMap((skin) => MODES.map((mode) => [look, skin.id, mode, skin] as const))))('keeps every text readable on every ground: %s, %s, %s', (name, _id, mode, skin) => {
    const stage = stageTokens(skin, mode, NO_TWEAKS),
      look = lookTokens(name, stage, mode);
    const low = (grounds: readonly string[], inks: readonly string[], need: number): string[] =>
      grounds.flatMap((ground) => {
        // A part with no ground of its own shows the one below it.
        const own = look[ground],
          colour = isHex(own) ? own : (look['--look-ground'] ?? '');
        return inks.filter((ink) => contrastRatio(stage[ink] ?? '', colour) < need).map((ink) => `${ink} on ${ground}`);
      });
    const quiet = ['ground', 'panel', 'object-solid', 'pill', 'pending', 'dock-pill', 'tray', 'bubble', 'waiting', 'field', 'field-in', 'field-panel', 'code'].map((part) => `--look-${part}`),
      strong = ['panel-active', 'object-hover', 'control', 'control-in', 'tab', 'field-hover', 'field-in-hover', 'field-panel-hover'].map((part) => `--look-${part}`);
    expect(low(quiet, ['--as-text-primary', '--as-text-secondary', '--as-text-muted', '--as-action'], 7)).toEqual([]);
    expect(low(strong, ['--as-text-primary', '--as-text-secondary'], 7)).toEqual([]);
    expect(low(strong, ['--as-text-muted'], 4.5)).toEqual([]);

    // No two touching surfaces share the same flat background colour.
    expect(look['--look-panel'], 'panel vs ground').not.toBe(look['--look-ground']);
    expect(look['--look-pending'], 'pending vs ground').not.toBe(look['--look-ground']);
    expect(look['--look-pending'], 'pending vs composer pill').not.toBe(look['--look-pill']);
    expect(look['--look-dock-pill'], 'bottom pill vs composer pill').not.toBe(look['--look-pill']);
    expect(look['--look-dock-pill'], 'bottom pill vs ground').not.toBe(look['--look-ground']);
  });

  it.each(LOOK_NAMES.flatMap((look) => BUILT_IN.flatMap((skin) => MODES.map((mode) => [look, skin.id, mode, skin] as const))))('keeps a field on the screen while a person points at it: %s, %s, %s', (name, _id, mode, skin) => {
    const look = lookTokens(name, stageTokens(skin, mode, NO_TWEAKS), mode);
    for (const [field, around] of [['field', 'ground'], ['field-in', 'object-solid'], ['field-panel', 'panel']]) {
      const rest = look[`--look-${field}`] ?? '',
        pointed = look[`--look-${field}-hover`] ?? '';
      const surface = look[`--look-${around}`] ?? '';
      expect(pointed, `${field} answers the pointer`).not.toBe(rest);
      expect(contrastRatio(pointed, surface), `${field} on ${around}, under the pointer`).toBeGreaterThan(1.04);
      // Only Quiet Hairline draws a line around a field. In the other directions, its ground alone shows it.
      if (name !== 'hairline') expect(contrastRatio(rest, surface), `${field} on ${around}`).toBeGreaterThan(1.04);
    }
  });

  it('gives five different results, and copies one of them as CSS', () => {
    expect(new Set(LOOK_NAMES.map((look) => JSON.stringify(neutral(look)))).size).toBe(5);
    expect(lookAsCss('rail', stageTokens(AGNOSTIC, 'dark', NO_TWEAKS), 'dark')).toContain('[data-look="rail"][data-as-theme="dark"]');
  });
});

// ---------------------------------------------------------------- the approval and the draft

describe('the approval in the composer', () => {
  const key = (name: string, more: object = {}): Parameters<typeof askKey>[0] => ({ key: name, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...more });
  const buttons = (node: Resolved): string[] => [...(node.type === 'button' ? [String((node.props as { label?: unknown }).label)] : []), ...node.children.flatMap(buttons)];

  it('answers with a key only while nobody writes', () => {
    expect(['Enter', 'Backspace', 'i', 'x'].map((name) => askKey(key(name), false))).toEqual(['approve', 'reject', 'inspect', null]);
    expect(['Enter', 'Backspace', 'i'].map((name) => askKey(key(name), true))).toEqual([null, null, 'inspect']);
    for (const more of [{ ctrlKey: false }, { shiftKey: true }, { altKey: true }, { isComposing: true }]) expect(askKey(key('Enter', more), false)).toBeNull();
    expect(askKey(key('Enter', { ctrlKey: false, metaKey: true }), false)).toBe('approve');
  });

  it('runs each state on the core with nothing refused, and has buttons only while it is open', () => {
    const approval = new Approval(new Wire(), () => undefined);
    for (const state of APPROVAL_STATES) {
      approval.state = state;
      const { tree, diagnostics } = resolveDocument(approvalDocument, approval.host());
      expect(diagnostics, state).toEqual([]);
      expect(tree ? buttons(tree) : null, state).toEqual(approval.open ? ['Approve', 'Reject', 'Inspect'] : []);
    }
  });

  it('takes one answer, and none from a person with no permission', () => {
    const wire = new Wire(),
      approval = new Approval(wire, () => undefined);
    approval.decide('reject', 'sha256:1');
    approval.decide('approve', 'sha256:1');
    expect([approval.state, wire.lines.length]).toEqual(['rejected', 1]);
    approval.state = 'no-permission';
    approval.decide('approve', 'sha256:1');
    expect(approval.state).toBe('no-permission');
  });

  it('hosts active, pending, approvals, needs (approval + questions), and voice panels in the floating bottom pill', () => {
    const wire = new Wire(),
      composed: string[] = [];
    let changes = 0;
    const pill = new BottomPill(wire, { changed: () => changes++, compose: (text) => composed.push(text) });
    expect(PILL_PANELS).toEqual(['collapsed', 'active', 'pending', 'approvals', 'needs', 'voice']);
    expect(pill.panel).toBe('collapsed');
    pill.toggle('needs');
    expect(pill.panel).toBe('needs');
    const question = pill.question('retry-policy');
    question?.pick('split-chunks');
    pill.answerQuestion('retry-policy');
    expect(question?.answer).toBe('Reduce chunk size to 4 MB on slow links');
    expect(wire.lines[0]?.text).toContain('ask_user.answer');
    pill.toggle('active');
    expect(pill.panel).toBe('active');
    pill.togglePause();
    expect(pill.paused).toBe(true);
    pill.toggle('pending');
    expect(pill.panel).toBe('pending');
    pill.toggle('voice');
    pill.insertVoice();
    expect(composed).toHaveLength(1);
    expect(pill.panel).toBe('collapsed');
    expect(changes).toBeGreaterThanOrEqual(6);
    pill.reset();
    expect([pill.panel, pill.question('retry-policy')?.answer, pill.paused]).toEqual(['collapsed', null, false]);
  });
});

describe('the draft that a person changes', () => {
  afterEach(() => void vi.unstubAllGlobals());
  const make = (wire = new Wire()): Editable => new Editable(new Surfaces(() => undefined), wire, () => undefined);

  it('shows the difference line by line, and both texts come back from it', () => {
    const before = 'one\ntwo\nthree\nfour',
      after = 'one\n2\nthree\nfour\nfive';
    const { text, changed } = diffLines(before, after);
    expect(text).toBe(' one\n-two\n+2\n three\n four\n+five');
    expect(changed).toBe(2);
    const without = (sign: string): string => text.split('\n').filter((line) => !line.startsWith(sign)).map((line) => line.slice(1)).join('\n');
    expect([without('+'), without('-')]).toEqual([before, after]);
    expect(diffLines(before, before).changed).toBe(0);
  });

  it('runs each state and each view on the core, with nothing refused', () => {
    const demo = make();
    for (const state of Object.keys(EDITABLE_STATES) as EditableState[]) {
      demo.load(state);
      for (const local of [{}, { view: ['write'] }, { view: ['preview'] }, { view: ['changes'] }]) {
        const { tree, diagnostics } = resolveDocument(editableDocument, demo.host(), local);
        expect(tree, state).toBeTruthy();
        expect(diagnostics, `${state} ${JSON.stringify(local)}`).toEqual([]);
      }
    }
  });

  it('has something to read in each view, and keeps its switch when the text goes back, so its head never loses a line', () => {
    const demo = make();
    /** The switch in the head, and the panes below it. */
    const seen = (state: EditableState, local: Json): readonly [string[], string[]] => {
      demo.load(state);
      const { tree } = resolveDocument(editableDocument, demo.host(), local);
      const [head, body] = tree?.children ?? [],
        nameOf = (node: Resolved): string => String(node.name ?? node.props['label']);
      return [(head?.children ?? []).filter((node) => node.type === 'select').map(nameOf), (body?.children ?? []).map(nameOf)];
    };
    const open = ['How to show the draft'],
      sent = ['How to show your version'];
    expect(seen('markdown_edit', {})).toEqual([open, ['Text of the draft', 'Preview']]);
    expect(seen('markdown_edit', { view: ['write'] })).toEqual([open, ['Text of the draft']]);
    expect(seen('markdown_preview', {})).toEqual([open, ['Preview']]);
    expect(seen('dirty', { view: ['changes'] })).toEqual([open, ['Your changes']]);
    expect(seen('submitted', {})).toEqual([sent, ['Your version']]);
    expect(seen('submitted', { after: ['changes'] })).toEqual([sent, ['Your changes']]);
    // The view of the open draft stays for later, and it never hides the text that went back.
    for (const view of ['write', 'both', 'preview', 'changes']) expect(seen('submitted', { view: [view] })[1]).toEqual(['Your version']);
    // A plain text has one way to show it.
    expect(seen('plain', {})).toEqual([[], ['Text of the draft']]);
    // Legacy `'normal'` alias still loads cleanly as markdown_edit.
    demo.load('normal');
    expect(resolveDocument(editableDocument, demo.host(), {}).diagnostics).toEqual([]);
  });

  it('sends the text back with the draft that it was made from, and can open again', () => {
    vi.stubGlobal('window', globalThis);
    const wire = new Wire(),
      demo = make(wire),
      edit = (): unknown => demo.host().data?.['edit'];
    demo.load('dirty');
    expect(edit()).toMatchObject({ open: true, dirty: true, state: 'You changed 2 lines' });
    demo.host().act?.({ type: 'text.submit', payload: { id: 't-9', base: 'sha256:41d0', text: 'New text' } } as never);
    expect(edit()).toMatchObject({ open: false, sent: 'New text' });
    expect(wire.lines[0]?.text).toContain('made from sha256:41d0');
    demo.host().act?.({ type: 'text.reopen' } as never);
    expect(edit()).toMatchObject({ open: true });
    demo.stop();
  });
});

// ---------------------------------------------------------------- colours, canvas and address

describe('catalogue tokens', () => {
  it('keeps every colour pair above its limit, for any accent colour', () => {
    const parts = ['00', '33', '80', 'c0', 'ff'];
    const accents = ['', ...parts.flatMap((r) => parts.flatMap((g) => parts.map((b) => `#${r}${g}${b}`)))];
    for (const skin of BUILT_IN) {
      for (const mode of MODES) {
        for (const accent of accents) {
          const low = contrastPairs(stageTokens(skin, mode, { ...NO_TWEAKS, accent })).filter((pair) => pair.ratio < pair.need);
          expect(low, `${skin.id} ${mode} ${accent}`).toEqual([]);
        }
      }
    }
  });

  it('changes nothing without a tweak, and copies only what a tweak changed', () => {
    for (const mode of MODES) {
      expect(changedTokens(stageTokens(AGNOSTIC, mode, NO_TWEAKS), mode)).toEqual({});
      const css = tokensAsCss(AGNOSTIC, mode, { ...NO_TWEAKS, radius: 0.5 });
      expect(css).toContain(`[data-as-theme="${mode}"]`);
      expect([...css.matchAll(/^ {2}(--as-[a-z0-9-]+):/gm)].map(([, name]) => name)).toEqual(['--as-radius-lg', '--as-radius-md', '--as-radius-sm', '--as-radius-xs']);
    }
  });

  it('changes the space with the density, and never the size of a target', () => {
    const at = (space: number): TokenMap => stageTokens(AGNOSTIC, 'dark', { ...NO_TWEAKS, space });
    expect(parseFloat(at(DENSITIES.compact)['--as-space-4'] ?? '')).toBeLessThan(parseFloat(at(DENSITIES.spacious)['--as-space-4'] ?? ''));
    expect(at(DENSITIES.compact)['--as-size-target']).toBe(at(DENSITIES.spacious)['--as-size-target']);
  });
});

describe('catalogue copy', () => {
  it('never puts a label into the copied CSS, because a label can end the comment', () => {
    expect(tokensAsCss({ ...AGNOSTIC, id: 'other', label: 'Other */ body' }, 'dark', { ...NO_TWEAKS, radius: 2 })).not.toContain('body');
  });
});

describe('catalogue canvas', () => {
  it.each(MODES)('is neutral in %s, and keeps its words readable', (mode) => {
    const canvas = CANVAS[mode]['--canvas'] ?? '',
      chrome = chromeTokens(mode),
      { r, g, b } = parseHexToRgb(canvas);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(6);
    for (const ink of ['--canvas-ink', '--canvas-soft']) expect(contrastRatio(CANVAS[mode][ink] ?? '', canvas)).toBeGreaterThanOrEqual(7);
    for (const tone of ['success', 'danger']) expect(contrastRatio(chrome[`--as-tone-${tone}`] ?? '', canvas)).toBeGreaterThanOrEqual(3);
  });

  it.each(MODES)('is clearly no component and not the catalogue in %s, for each skin and each direction', (mode) => {
    const canvas = CANVAS[mode]['--canvas'] ?? '';
    expect(contrastRatio(canvas, chromeTokens(mode)['--as-bg-surface'] ?? '')).toBeGreaterThan(1.4);
    for (const skin of BUILT_IN) {
      const tokens = stageTokens(skin, mode, NO_TWEAKS);
      for (const look of LOOK_NAMES) expect(contrastRatio(canvas, lookTokens(look, tokens, mode)['--look-ground'] ?? ''), `${skin.id} ${look}`).toBeGreaterThan(1.4);
    }
  });
});

describe('catalogue address', () => {
  const known: Known = { paths: new Map([['messages/delivery', new Set(['normal'])], ['primitives/button', new Set(['normal', 'disabled'])]]), skins: new Set(['agnostic', 'other']), home: 'messages/delivery', skin: 'agnostic', mode: 'dark' };
  const open = (address: string, base = '/'): View => {
    const url = new URL(address, 'https://example.com');
    return parseView(url.pathname, url.search, base, known);
  };

  it('gives the same view back, below any base path', () => {
    const view: View = { path: 'primitives/button', layout: 'docs', look: 'rail', panes: 'closed', skin: 'other', mode: 'light', frame: 'tv', width: 920, height: 640, zoom: '100', tweaks: { accent: '#aa3366', radius: 1.5, border: 0.4, space: 0.9, font: 'serif' }, state: 'disabled', props: { label: 'A & B', kind: 'quiet' } };
    for (const base of ['/', '/design/agent/']) expect(open(formatView(view, base), base)).toEqual(view);
    expect(viewportWidth(view)).toBe(920);
    expect(viewportWidth({ frame: 'desktop', width: null })).toBe(1280);
    expect(viewportWidth({ frame: 'compact', width: null })).toBe(770);
  });

  it('keeps the layout and the direction in every link', () => {
    const home = open('/');
    expect(formatView(home, '/')).toMatch(/^\/messages\/delivery\?layout=studio&direction=tonal&/);
    for (const layout of ['studio', 'docs'] as const) {
      for (const look of LOOK_NAMES) expect(open(formatView({ ...home, layout, look }, '/')), `${layout} ${look}`).toEqual({ ...home, layout, look });
    }
  });

  it('opens a wrong or an old address with the defaults', () => {
    const home = open('/');
    expect(home).toMatchObject({ path: 'messages/delivery', layout: 'studio', look: 'tonal', panes: 'auto', skin: 'agnostic', mode: 'dark', frame: DEFAULT_FRAME, width: null, zoom: 'fit', tweaks: NO_TWEAKS, state: 'normal' });
    expect(open('/no/such/page?skin=__proto__&mode=pink&frame=constructor&density=toString&font=valueOf&accent=red&radius=x&layout=constructor&direction=__proto__&panes=toString&w=abc&zoom=other')).toEqual(home);
    for (const state of ['constructor', '__proto__', 'toString', 'gone']) expect(open(`/primitives/button?state=${state}`).state).toBe('normal');
    expect(open('/?radius=99&border=-4').tweaks).toMatchObject({ radius: LIMITS.radius[1], border: LIMITS.border[0] });
    expect(open('/?w=9999').width).toBe(1920);
    expect(open('/?w=100').width).toBe(360);
  });

  it('keeps all 3 panes open on desktop studio because the middle canvas auto-scales smoothly', () => {
    const studio = open('/'),
      docs = open('/?layout=docs');
    expect(panesOpen(studio, undefined, 1600)).toEqual({ pages: true, inspector: true });
    expect(panesOpen(studio, 1180, 1440)).toEqual({ pages: true, inspector: true });
    expect(panesOpen(studio, 1180, 1180)).toEqual({ pages: true, inspector: true });
    expect(panesOpen(studio, 1180, 960)).toEqual({ pages: false, inspector: false });
    expect(panesOpen(docs, undefined, 1600)).toEqual({ pages: true, inspector: false });
    // A person can always choose, and the choice is in the address.
    expect(panesOpen(open('/?panes=open'), 1180, 1600)).toEqual({ pages: true, inspector: true });
    expect(panesOpen(open('/?panes=closed&layout=docs'), undefined, 1600)).toEqual({ pages: false, inspector: false });
    for (const pages of [true, false]) {
      for (const inspector of [true, false]) expect(panesOpen(open(formatView({ ...studio, panes: panesName({ pages, inspector }) }, '/')), 1180, 1600)).toEqual({ pages, inspector });
    }
  });
});

describe('catalogue text from an address', () => {
  it('opens example addresses only', () => {
    for (const href of ['https://example.com/notes', 'https://files.example.com/a.pdf']) expect(mayOpen(href)).toBe(true);
    for (const href of ['https://evil.test', 'https://example.com.evil.test', 'https://notexample.com', 'https://example.com@evil.test/', 'mailto:a@example.com', 'javascript:alert(1)', '/notes', '']) expect(mayOpen(href)).toBe(false);
  });

  it('reads a long text in one pass', () => {
    const began = performance.now();
    for (const part of ['[', '*', '`', '[a](b', '[a', '**a']) [...part.repeat(30_000 / part.length).matchAll(INLINE)];
    expect(performance.now() - began).toBeLessThan(500);
  });
});

describe('catalogue overlay', () => {
  const skin = { id: 'other', label: 'Other', light: { '--as-accent': '#123456' }, dark: {} };

  it('takes plain token values and a safe link', () => {
    expect(parseOverlay({ skins: [skin], homeLink: { href: '/home', label: 'Home' } })).toEqual({ skins: [skin], homeLink: { href: '/home', label: 'Home' } });
  });

  it('lets an overlay replace a built-in scheme in place without duplicating it', () => {
    const customT3 = { ...skin, id: 't3', label: 'Custom T3' };
    const customErgon = { ...skin, id: 'ergon', label: 'Custom Ergon' };
    const parsed = parseOverlay({ skins: [customT3, customErgon, skin] });
    expect(parsed.skins).toEqual([customT3, customErgon, skin]);
    const merged = mergeSkins(BUILT_IN, parsed.skins);
    expect(merged.map((s) => s.id)).toEqual(['t3', 'ergon', 'demo', 'agnostic', 'other']);
    expect(merged.find((s) => s.id === 't3')?.label).toBe('Custom T3');
    expect(merged.find((s) => s.id === 'ergon')?.label).toBe('Custom Ergon');
  });

  it.each([
    ['an unknown token', { skins: [{ ...skin, dark: { '--other': '1px' } }] }],
    ['a rule in a value', { skins: [{ ...skin, dark: { '--as-accent': 'red; } body { display: none' } }] }],
    ['an address in a value', { skins: [{ ...skin, dark: { '--as-accent': 'url(https://example.com/x)' } }] }],
    ['the id of the neutral skin', { skins: [{ ...skin, id: 'agnostic' }] }],
    ['the same id twice', { skins: [skin, skin] }],
    ['a script link', { homeLink: { href: 'javascript:alert(1)', label: 'Home' } }],
    ['an address in an image set', { skins: [{ ...skin, dark: { '--as-accent': 'image-set("https://example.com/a.png" 1x)' } }] }],
    ['a comment in a value', { skins: [{ ...skin, dark: { '--as-accent': '#123456 /*' } }] }],
    ['a link to another host with no scheme', { homeLink: { href: '//example.com', label: 'Home' } }],
    ['a link to another host with a backslash', { homeLink: { href: '/\\example.com/x', label: 'Home' } }],
    ['a link to another host with a tab', { homeLink: { href: '/\t/example.com/x', label: 'Home' } }],
    ['a link that is not a full path', { homeLink: { href: 'home', label: 'Home' } }],
  ])('refuses %s', (_name, value) => {
    expect(() => parseOverlay(value)).toThrow(/^Overlay: /);
  });
});

describe('catalogue examples', () => {
  const states = Object.keys(STATE_LABELS) as StateName[];

  it('has one page for each of the 29 primitives', () => {
    expect(PRIMITIVES).toHaveLength(29);
    expect(ALL_SPECS.map((spec) => spec.type).sort()).toEqual([...PRIMITIVES].sort());
  });

  it('runs every state of every example on the core, with nothing refused', () => {
    const refused: string[] = [];
    for (const spec of ALL_SPECS) {
      for (const state of states.filter((name) => Object.hasOwn(spec.states, name))) {
        const doc = exampleOf(spec, state);
        if (doc === 'skeleton') continue;
        const { tree, diagnostics } = resolveDocument(doc, hostOf(spec, state, () => undefined));
        expect(tree, `${spec.type} ${state}`).toBeTruthy();
        refused.push(...diagnostics.map(({ code }) => `${spec.type} ${state}: ${code}`));
      }
    }
    // The one example that shows how the core refuses an address.
    expect(refused).toEqual(['link error: unsafe_url']);
  });

  it('runs every value of every control on the core', () => {
    for (const spec of ALL_SPECS) {
      for (const [name, control] of Object.entries(spec.controls) as [string, Control][]) {
        const values = control.kind === 'choice' ? control.options : control.kind === 'toggle' ? ['true', 'false'] : control.kind === 'number' ? [String(control.min), String(control.max), ''] : ['', 'Text'];
        for (const value of values) {
          const doc = exampleOf(spec, 'normal', { [name]: value });
          if (doc === 'skeleton') throw new Error(`${spec.type} has no normal state`);
          const { tree, diagnostics } = resolveDocument(doc, hostOf(spec, 'normal', () => undefined));
          expect(tree, `${spec.type} ${name}=${value}`).toBeTruthy();
          if (!(spec.type === 'link' && name === 'href')) expect(diagnostics, `${spec.type} ${name}=${value}`).toEqual([]);
        }
      }
    }
  });

  it('keeps a number from the address inside its limits, and ignores a word that is not an option', () => {
    expect(readControl({ kind: 'number', min: 1, max: 6 }, '400')).toBe(6);
    expect(readControl({ kind: 'number', min: 1, max: 6 }, 'many')).toBeUndefined();
    expect(readControl({ kind: 'choice', options: ['a', 'b'] }, 'c')).toBeUndefined();
  });

  it('runs the tool row on the core, with nothing refused', () => {
    expect(resolveDocument(TOOLS_DOC, {}).diagnostics).toEqual([]);
  });
});

describe('viewport resize handle containment', () => {
  it('reserves space for the 17px handle inside fluid rooms so it never causes horizontal overflow', () => {
    const css = readFileSync(new URL('../catalogue/src/studio.css', import.meta.url), 'utf8');
    const handleBlock = css.match(/\.viewport-handle\s*\{([^}]*)\}/)?.[1] ?? '';
    const offsetPx = Number(handleBlock.match(/inset-inline-start:\s*calc\(100%\s*\+\s*(\d+)px\)/)?.[1]);
    const widthPx = Number(handleBlock.match(/width:\s*(\d+)px/)?.[1]);
    expect(offsetPx).toBeGreaterThan(0);
    expect(widthPx).toBeGreaterThan(0);

    const fluidRoomBlock = css.match(/\.room:not\(\[data-explicit\]\)\s*\{([^}]*)\}/)?.[1] ?? '';
    const reservedPx = Number(fluidRoomBlock.match(/padding-inline-end:\s*(\d+)px/)?.[1]);
    expect(reservedPx).toBeGreaterThanOrEqual(offsetPx + widthPx);

    const roomBlock = css.match(/^\.room\s*\{([^}]*)\}/m)?.[1] ?? '';
    expect(roomBlock).toMatch(/min-width:\s*0;/);
    expect(roomBlock).toMatch(/overflow-x:\s*clip;/);

    const studioFluidRoomBlock = css.match(/\.page-studio\s*>\s*\.canvas\s*>\s*\.room:not\(\[data-explicit\]\)\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(studioFluidRoomBlock).toMatch(/overflow-x:\s*clip;/);

    const focusBlock = css.match(/\.viewport-handle:focus-visible\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(focusBlock).toMatch(/outline-offset:\s*-\d+px;/);
  });
});

describe('rich transcript catalogue regressions', () => {
  it('uses --as-border-hairline for overview dividers instead of undefined --as-border-subtle', () => {
    const css = readFileSync(new URL('../catalogue/src/rich.css', import.meta.url), 'utf8');
    expect(css).toContain('var(--as-border-hairline)');
    expect(css).not.toContain('--as-border-subtle');
  });

  it('returns deterministic startedAt timestamps for running pipeline fixtures given an anchorMs', () => {
    const anchor = 1_700_000_000_000;
    const first = pipelineFixture('running', anchor);
    const second = pipelineFixture('running', anchor);
    expect(second.gates.map((gate) => gate.startedAt)).toEqual(first.gates.map((gate) => gate.startedAt));
    expect(first.gates.find((gate) => gate.id === 'g-build')?.startedAt).toBe(anchor - 5_200);
    expect(first.gates.find((gate) => gate.id === 'g-unit')?.startedAt).toBe(anchor - 2_800);
  });

  it('keeps a constant usage meter id across levels and preserves the expanded breakdown fold on update', async () => {
    const normal = usageFixture('normal', true, true);
    const nearCompaction = usageFixture('near_compaction', true, true);
    const overLimit = usageFixture('over_limit', true, true);
    expect(normal.id).toBe('usage-demo');
    expect(nearCompaction.id).toBe('usage-demo');
    expect(overLimit.id).toBe('usage-demo');
    expect(usageFixture('normal', false, false).id).toBe('usage-demo');

    const { Window } = await import('happy-dom');
    const win = new Window();
    const view = renderUsageMeter(normal, { document: win.document as unknown as Document });
    try {
      const toggle = view.element.querySelector('.as-rt-usage-head');
      expect(toggle).not.toBeNull();
      toggle?.dispatchEvent(new win.Event('click', { bubbles: true }) as unknown as Event);
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');

      view.update(nearCompaction);
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');

      view.update(overLimit);
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    } finally {
      view.destroy();
      await win.happyDOM.close();
    }
  });
});
