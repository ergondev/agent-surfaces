import { describe, expect, it } from 'vitest';

import { TOOLS_DOC, approvalDocument, Approval, APPROVAL_STATES } from '../catalogue/src/composites.js';
import { DELIVERY_STATES, activeReply, deliver, emptyThread, pendingOf, placeInLine, type DeliveryEvent, type Row, type Thread } from '../catalogue/src/delivery.js';
import { AGNOSTIC, parseOverlay } from '../catalogue/src/overlay.js';
import { PRIMITIVES, resolveDocument } from '../catalogue/src/preview/live.js';
import { INLINE, mayOpen } from '../catalogue/src/preview/markdown.js';
import { ALL_SPECS, STATE_LABELS, exampleOf, hostOf, readControl, type Control, type StateName } from '../catalogue/src/specs.js';
import { contrastRatio, parseHexToRgb } from '../src/tokens/index.js';
import { CANVAS, DENSITIES, NO_TWEAKS, changedTokens, contrastPairs, stageTokens, tokensAsCss, type Mode } from '../catalogue/src/theme.js';
import { SEED, frozen } from '../catalogue/src/thread.js';
import { LIMITS, formatView, parseView, type Known, type View } from '../catalogue/src/view.js';

const MODES: readonly Mode[] = ['dark', 'light'];

/** A small random source with a fixed seed, so a failure always comes back. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) % below;
  };
}

describe('message delivery', () => {
  const sentIds = (thread: Thread): string[] => Object.keys(thread.messages);

  function nextEvent(thread: Thread, pick: (below: number) => number, step: number): DeliveryEvent {
    const ids = sentIds(thread),
      id = ids[pick(Math.max(1, ids.length))] ?? 'nobody';
    switch (pick(10)) {
      case 0:
      case 1:
        return { type: 'send', id: `m${step}`, text: `Message ${step}`, way: pick(3) === 0 ? 'steer' : 'queue' };
      case 2:
      case 3:
        return { type: 'accept', id };
      case 4:
        return { type: 'refuse', id, error: 'Lost' };
      case 5:
        return { type: 'retry', id };
      case 6:
        return { type: 'steer', id };
      case 7:
        return pick(4) === 0 ? { type: 'discard', id } : { type: 'step' };
      case 8:
        return { type: 'stream', text: 'word ' };
      default:
        return { type: 'finish' };
    }
  }

  /** The name of the first promise that an event broke, or null. */
  function broken(before: Thread, event: DeliveryEvent, after: Thread): string | null {
    const waits = (thread: Thread): string[] => pendingOf(thread).map((message) => message.id);
    const state = (thread: Thread, id: string): string | undefined => thread.messages[id]?.state;

    // The transcript grows only at its end, and only the live reply changes.
    if (after.rows.length < before.rows.length) return 'a row went away';
    if (before.rows.some((row, i) => after.rows[i]?.id !== row.id)) return 'a row moved';
    const still = (row: Row, i: number): boolean => (row.kind === 'reply' && row.live) || JSON.stringify(after.rows[i]) === JSON.stringify(row);
    if (!before.rows.every(still)) return 'a finished row changed';
    if (after.rows.filter((row) => row.kind === 'reply' && row.live).length > 1) return 'two live replies';

    // Only a person takes a message away, and a bound message is final.
    const gone = sentIds(before).filter((id) => !after.messages[id]);
    if (gone.length > 0 && !(event.type === 'discard' && gone.length === 1 && gone[0] === event.id)) return 'a message was lost';
    if (sentIds(before).some((id) => state(before, id) === 'committed' && state(after, id) !== 'committed')) return 'a bound message changed';

    // What the agent reads now stood in front of everything that still waits.
    const line = waits(before).filter((id) => state(before, id) !== 'failed' && state(after, id) !== 'failed');
    const read = line.filter((id) => state(after, id) === 'committed');
    if (read.some((id, i) => line[i] !== id)) return 'a message overtook another one';

    // A failure, a retry or a new message never moves the messages that wait. Only a steer changes their order.
    const both = (one: Thread, other: Thread): string => waits(one).filter((id) => waits(other).includes(id)).join();
    if (event.type !== 'steer' && both(before, after) !== both(after, before)) return 'the line changed its order';

    // The line never stands still: with no live reply, its front is on its way to the host, or there is no line.
    const front = pendingOf(after).find((message) => message.state !== 'failed');
    if (!activeReply(after) && front && front.state !== 'sending') return 'the line stands still';

    // Each bound message stands in the transcript exactly once.
    const rows = after.rows.flatMap((row) => (row.kind === 'user' ? [row.message] : []));
    const bound = sentIds(after).filter((id) => state(after, id) === 'committed');
    return rows.length === bound.length && bound.every((id) => rows.includes(id)) ? null : 'a message is not in the transcript once';
  }

  it('never moves a row, never loses a message and never lets one overtake another', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const pick = random(seed);
      let thread = emptyThread();
      for (let step = 0; step < 120; step++) {
        const event = nextEvent(thread, pick, step),
          next = deliver(thread, event),
          fault = broken(thread, event, next);
        if (fault) throw new Error(`${fault}: seed ${seed}, step ${step}, ${JSON.stringify(event)}`);
        if (next !== thread) seen.add(event.type);
        thread = next;
      }
    }
    // The random events really used every part of the model.
    expect([...seen].sort()).toEqual(['accept', 'discard', 'finish', 'refuse', 'retry', 'send', 'steer', 'step', 'stream']);
  });

  it('answers rapid follow-ups in the order in which they were sent, also when the host accepts them in another order', () => {
    let thread = SEED.slice(0, 3).reduce(deliver, emptyThread());
    const before = thread.rows;
    for (const id of ['a', 'b', 'c']) thread = deliver(thread, { type: 'send', id, text: id, way: 'queue' });
    for (const id of ['c', 'a', 'b']) thread = deliver(thread, { type: 'accept', id });
    expect(thread.rows).toEqual(before);
    expect(['a', 'b', 'c'].map((id) => placeInLine(thread, id))).toEqual([1, 2, 3]);
    for (let i = 0; i < 3; i++) thread = deliver(thread, { type: 'finish' });
    expect(thread.rows.flatMap((row) => (row.kind === 'user' ? [row.message] : []))).toEqual(['s0', 'a', 'b', 'c']);
  });

  it('gives a steering message to the active turn at the next step, and to the next turn when the run ends first', () => {
    const start = SEED.slice(0, 5).reduce(deliver, emptyThread());
    expect(start.messages['s1']?.state).toBe('steering');
    const stepped = deliver(start, { type: 'step' });
    expect(stepped.messages['s1']).toMatchObject({ state: 'committed', turn: start.turn });
    const ended = deliver(start, { type: 'finish' });
    expect(ended.messages['s1']).toMatchObject({ state: 'committed', turn: start.turn + 1 });
    expect(activeReply(ended)?.turn).toBe(start.turn + 1);
  });

  it('shows each of the five states, together and alone', () => {
    const all = SEED.reduce(deliver, emptyThread());
    expect(new Set(Object.values(all.messages).map((message) => message.state))).toEqual(new Set(DELIVERY_STATES));
    for (const state of DELIVERY_STATES) expect(frozen(state).messages['one']?.state).toBe(state);
  });
});

describe('catalogue tokens', () => {
  it('keeps every colour pair above its limit, for any accent colour', () => {
    const parts = ['00', '33', '80', 'c0', 'ff'];
    const accents = ['', ...parts.flatMap((r) => parts.flatMap((g) => parts.map((b) => `#${r}${g}${b}`)))];
    for (const mode of MODES) {
      for (const accent of accents) {
        const low = contrastPairs(stageTokens(AGNOSTIC, mode, { ...NO_TWEAKS, accent })).filter((pair) => pair.ratio < pair.need);
        expect(low, `${mode} ${accent}`).toEqual([]);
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
    const at = (space: number): Readonly<Record<string, string>> => stageTokens(AGNOSTIC, 'dark', { ...NO_TWEAKS, space });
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
  it.each(MODES)('is neutral in %s, is no surface, and keeps its words readable', (mode) => {
    const canvas = CANVAS[mode]['--canvas'] ?? '',
      tokens = stageTokens(AGNOSTIC, mode, NO_TWEAKS),
      { r, g, b } = parseHexToRgb(canvas);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(6);
    expect(contrastRatio(canvas, tokens['--as-bg-surface'] ?? '')).toBeGreaterThan(1.4);
    for (const ink of ['--canvas-ink', '--canvas-soft']) expect(contrastRatio(CANVAS[mode][ink] ?? '', canvas)).toBeGreaterThanOrEqual(7);
    for (const tone of ['info', 'success', 'danger']) expect(contrastRatio(tokens[`--as-tone-${tone}`] ?? '', canvas)).toBeGreaterThanOrEqual(3);
  });
});

describe('catalogue address', () => {
  const known: Known = { paths: new Map([['messages/delivery', new Set(['normal'])], ['primitives/button', new Set(['normal', 'disabled'])]]), skins: new Set(['agnostic', 'other']), home: 'messages/delivery', mode: 'dark', frame: 'desktop' };
  const open = (address: string, base = '/'): View => {
    const url = new URL(address, 'https://example.com');
    return parseView(url.pathname, url.search, base, known);
  };

  it('gives the same view back, below any base path', () => {
    const view: View = { path: 'primitives/button', skin: 'other', mode: 'light', frame: 'tv', tweaks: { accent: '#aa3366', radius: 1.5, border: 0.4, space: 0.9, font: 'serif' }, state: 'disabled', props: { label: 'A & B', kind: 'quiet' } };
    for (const base of ['/', '/design/agent/']) expect(open(formatView(view, base), base)).toEqual(view);
  });

  it('opens a wrong or an old address with the defaults', () => {
    const home = open('/');
    expect(home).toMatchObject({ path: 'messages/delivery', skin: 'agnostic', mode: 'dark', frame: 'desktop', tweaks: NO_TWEAKS, state: 'normal' });
    expect(open('/no/such/page?skin=__proto__&mode=pink&frame=constructor&density=toString&font=valueOf&accent=red&radius=x')).toEqual(home);
    for (const state of ['constructor', '__proto__', 'toString', 'gone']) expect(open(`/primitives/button?state=${state}`).state).toBe('normal');
    expect(open('/?radius=99&border=-4').tweaks).toMatchObject({ radius: LIMITS.radius[1], border: LIMITS.border[0] });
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

  it('has one page for each of the 28 primitives', () => {
    expect(PRIMITIVES).toHaveLength(28);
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

  it('runs the approval and the tool row on the core, with nothing refused', () => {
    expect(resolveDocument(TOOLS_DOC, {}).diagnostics).toEqual([]);
    const approval = new Approval(() => undefined);
    for (const state of APPROVAL_STATES) {
      approval.state = state;
      const { tree, diagnostics } = resolveDocument(approvalDocument, approval.host());
      expect(tree, state).toBeTruthy();
      expect(diagnostics, state).toEqual([]);
    }
  });
});
