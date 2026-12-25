// @vitest-environment happy-dom
/** What the primitives show, also for broken data, and what stays after an update or a destroy. */
import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Resolved } from '../src/runtime/surface.js';
import {
  PRIMITIVE_NAMES_V1,
  mountSurface,
  renderSafeMarkdown,
  type WebRendererOptions,
} from '../src/web/index.js';
import {
  byKey,
  change,
  countListeners,
  find,
  input,
  keyDown,
  mountDocument,
  node,
  sends,
  tap,
  useTestClock,
  wait,
} from './web-helpers.js';

const css = readFileSync(
  resolvePath(dirname(fileURLToPath(import.meta.url)), '../src/web/primitives.css'),
  'utf8',
);
const imagePolicy = { resolveAssetUrl: (id: string) => `https://img.example.org/${id}` };

const mount = (tree: Resolved | null, options: Partial<WebRendererOptions> = {}, host: HTMLElement = document.body) => {
  const events: string[] = [];
  const reports: string[] = [];
  const r = mountSurface(host, tree, {
    surfaceId: 's',
    actionSwapCooldownMs: 0,
    imagePolicy,
    onEvent: ({ nodeKey, eventName }) => events.push(`${nodeKey}:${eventName}`),
    onDiagnostic: ({ code, detail }) => reports.push(`${code}:${detail}`),
    ...options,
  });
  return { r, events, reports };
};
const text = (key: string, value = key) => node(key, 'text', { text: value });
/** The text of a time on the first draw. */
const showTime = (props: Record<string, unknown>): string => {
  const { r } = mount(node('t', 'time', props));
  const { textContent } = find(r, 'time');
  r.destroy();
  return textContent!;
};

beforeEach(() => {
  useTestClock();
  document.documentElement.lang = 'en-GB';
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('lang');
});

describe('PR #12 round 3: content', () => {
  describe('a time', () => {
    it('never shows a date that is not in the data', () => {
      const texts = ['Sprint 12', 'Week 3', '12', 'Room 101', 'Build 7', '2026-02-31', '2026-13-01', '2026-12-25T25:00', ''];
      for (const at of texts) {
        expect(showTime({ at })).toBe(at);
        expect(showTime({ at, style: 'relative' })).toBe(at);
        expect(showTime({ since: at })).toBe(at);
      }
    });

    it('is only as exact as the data, in every time zone', () => {
      expect(showTime({ at: '2026' })).toBe('2026');
      expect(showTime({ at: '2026-03' })).toBe('Mar 2026');
      expect(showTime({ at: '2026-03-01' })).toBe('1 Mar 2026');
      expect(showTime({ at: '2026-03-01T09:30' })).toBe('1 Mar 2026, 09:30');
      expect(showTime({ at: '2028-02-29' })).toBe('29 Feb 2028');
    });

    it('names the days, the months and the years of the calendar', () => {
      vi.setSystemTime(new Date(2026, 11, 21, 23, 0)); // A Monday, one hour before midnight.
      const from = (...at: [number, number, number, number?, number?]) =>
        showTime({ at: new Date(...at).toISOString(), style: 'relative' });
      expect(from(2026, 11, 21, 22, 55)).toBe('5 minutes ago');
      expect(from(2026, 11, 22, 1)).toBe('in 2 hours');
      expect(from(2026, 11, 23, 9)).toBe('in 2 days');
      expect(from(2026, 11, 20, 9)).toBe('yesterday');
      expect(from(2028, 11, 1)).toBe('in 2 years');
      const day = (at: string) => showTime({ at, style: 'relative' });
      expect(['2026-12-21', '2026-12-22', '2026-11', '2027'].map(day)).toEqual(['today', 'tomorrow', 'last month', 'next year']);
    });

    it('uses the language of the page in the first draw, also in the title of a progress bar', () => {
      const host = document.createElement('div');
      host.lang = 'de';
      document.body.append(host);
      const at = new Date(2026, 11, 25, 17, 0).toISOString();
      const tree = node('root', 'stack', {}, {
        children: [node('p', 'progress', { done: 1, total: 2, changedAt: at }), node('t', 'time', { at })],
      });
      const { r } = mount(tree, {}, host);
      const seen = () => [byKey(r, 'p').title, byKey(r, 't').textContent];
      const first = seen();
      expect(first).toEqual(['Changed 25.12.2026, 17:00', '25.12.2026, 17:00']);
      r.update(tree);
      expect(seen()).toEqual(first);
      r.destroy();
    });
  });

  describe('data with a strange shape', () => {
    it('an object in a status or in an activity does not stop the draw', () => {
      const strange = { toString: 'a', valueOf: 'b' };
      const Tree = (value: unknown, word: string) =>
        node('root', 'stack', {}, {
          children: [
            node('s', 'status', { kind: 'activity', value: 'done', attention: value }),
            node('a', 'avatar', { actor: { kind: 'agent', name: 'Ada' }, activity: value }),
            text('t', word),
          ],
        });
      const { r } = mount(Tree('none', 'one'));
      expect(() => r.update(Tree(strange, 'two'))).not.toThrow();
      expect(byKey(r, 't').textContent).toBe('two');
      r.destroy();
    });

    it('a very deep value does not stop the draw', () => {
      let deep: unknown = 'x';
      for (let i = 0; i < 5_000; i++) deep = [deep];
      const { r } = mount(null);
      for (const [type, name] of Object.entries({
        list: 'selected', tabs: 'active', select: 'value', toggle: 'on', disclosure: 'open', slider: 'value', field: 'value',
      })) {
        expect(() => r.update(node('n', type, { [name]: deep })), type).not.toThrow();
        r.update(null);
      }
      r.destroy();
    });

    it('a very deep payload does not stop the draw or a press', () => {
      const deep = (leaf: string) => {
        let payload: unknown = leaf;
        for (let i = 0; i < 20_000; i++) payload = i % 2 ? [payload] : { next: payload };
        return payload;
      };
      const Tree = (word: string, note = '') =>
        node('root', 'stack', {}, {
          children: [
            node('f', 'field', { value: note }, {
              name: 'Note',
              on: { change: [{ set: [{ path: '/local/f', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }] },
            }),
            node('b', 'button', { label: 'Go' }, { on: { press: [{ type: 'go', payload: deep(word) }] as never } }),
            text('t', word),
          ],
        });
      const { r, events } = mount(Tree('one'));
      input(find<HTMLInputElement>(r, 'input'), 'typed');
      expect(() => r.update(Tree('two', 'typed'))).not.toThrow();
      expect(byKey(r, 't').textContent).toBe('two');
      tap(byKey(r, 'b'));
      expect(events).toEqual(['f:change', 'b:press']);
      r.destroy();
    });

    it('a sparkline with a very large span has valid points', () => {
      const { r } = mount(node('s', 'sparkline', { values: [1e308, -1e308, 5] }));
      expect(find(r, 'polyline').getAttribute('points')).toBe('0.0,4.0 50.0,20.0 100.0,12.0');
      r.destroy();
    });
  });

  describe('an update leaves nothing of the last draw', () => {
    for (const view of ['list', 'cards', 'segments']) {
      it(`an option in the view ${view} loses its icon, its picture and its description`, () => {
        const Select = (extras: object) =>
          node('s', 'select', { view, options: [{ id: 'live', label: 'Live', ...extras }] });
        const { r } = mount(Select({}));
        const plain = find(r, '[data-as-option-id]').innerHTML;
        for (const extras of [{ icon: 'lock' }, { asset: 'one' }, { description: 'All of it' }]) {
          r.update(Select(extras));
          expect(find(r, '[data-as-option-id]').innerHTML).not.toBe(plain);
          r.update(Select({}));
          expect(find(r, '[data-as-option-id]').innerHTML).toBe(plain);
        }
        r.destroy();
      });
    }

    it('a cell loses the control of a child when the table gets plain rows', () => {
      const columns = [{ id: 'a', label: 'A' }];
      const Rows = (a: string) => node('t', 'table', { columns, rows: [{ id: 'r1', cells: { a } }] });
      const { r } = mount(null);
      for (const [child, cell] of [
        [node('r1', 'button', { label: 'Delete' }), 'Delete'],
        [node('r1', 'field', { value: '' }, { name: 'Note' }), ''],
      ] as const) {
        r.update(node('t', 'table', { columns }, { children: [child] }));
        r.update(Rows(cell));
        expect(r.element.querySelector('tbody button, tbody input')).toBeNull();
        expect(find(r, 'tbody').textContent).toBe(cell);
      }
      r.destroy();
    });

    it('a table that loses its action keeps no cell for the Tab key', () => {
      const Table = (on?: Resolved['on']) =>
        node('t', 'table', { columns: [{ id: 'a', label: 'A' }], rows: [{ id: 'r', cells: { a: 'one' } }] }, on ? { on } : {});
      const { r } = mount(Table({ press: sends('open') }));
      const cell = find(r, 'tbody th');
      const seen = [cell.tabIndex];
      r.update(Table());
      seen.push(cell.tabIndex);
      r.update(Table({ press: sends('open') }));
      seen.push(cell.tabIndex);
      expect(seen).toEqual([0, -1, 0]);
      r.destroy();
    });

    it('the mark of an unknown component follows the node', () => {
      const Group = (label: string, unknown?: string) => node('g', 'group', { label }, unknown ? { unknown } : {});
      const { r } = mount(Group('one', 'foo'));
      const mark = () => r.element.querySelector('.as-diagnostic-badge')?.textContent ?? null;
      const seen = [Group('two', 'bar'), Group('three'), Group('four', 'baz')].map((tree) => {
        r.update(tree);
        return mark();
      });
      expect(seen).toEqual(['Unknown: bar', null, 'Unknown: baz']);
      r.destroy();
    });

    it('a row that gets its children back shows them, and a row that the person closed stays closed', () => {
      const Row = (expandable: boolean, open = true) =>
        node('d', 'disclosure', { open, expandable }, { children: [text('head'), text('rest')] });
      const { r } = mount(Row(false));
      const isShown = () => !find(r, '.as-disclosure-content').hidden;
      const show = (...trees: Resolved[]) => trees.map((tree) => (r.update(tree), isShown()));
      expect([isShown(), ...show(Row(true), Row(false), Row(true))]).toEqual([false, true, false, true]);
      tap(find(r, '.as-disclosure-summary'));
      expect([isShown(), ...show(Row(true), Row(false), Row(true))]).toEqual([false, false, false, false]);
      expect(show(Row(true, false), Row(true, true))).toEqual([false, true]);
      r.destroy();
    });
  });

  describe('after the end of a surface', () => {
    const Tree = (since: string, icon = 'check') =>
      node('root', 'stack', {}, {
        children: [
          node('i', 'icon', { icon }),
          node('t', 'time', { since }),
          node('q', 'text', { text: 'quote me' }, { on: { select: sends('quote') } }),
          node('o', 'overlay', { kind: 'popover', open: true }, { children: [text('a'), text('b')] }),
        ],
      });

    it('a late answer of the host starts nothing again', async () => {
      const listeners = countListeners();
      const since = new Date().toISOString();
      const { r } = mount(Tree(since));
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      r.destroy();
      const left = listeners.count();
      r.update(Tree(since));
      r.setOptions({ device: 'tv' });
      r.destroy();
      await wait(60_000);
      expect([vi.getTimerCount(), listeners.count(), r.element.isConnected]).toEqual([0, left, false]);
      listeners.stop();
    });

    it('a host can end it inside a diagnostic', () => {
      const since = new Date().toISOString();
      const codes: string[] = [];
      const { r } = mount(Tree(since), {
        onDiagnostic: ({ code }) => {
          codes.push(code);
          r.destroy();
        },
      });
      expect(() => r.update(Tree(since, 'no-such-icon'))).not.toThrow();
      expect(codes).toEqual(['unknown_icon']);
      expect([vi.getTimerCount(), r.element.isConnected]).toEqual([0, false]);
    });

    it('a text that waits for the host is still saved', async () => {
      const { r, sent } = mountDocument(
        {
          root: {
            type: 'field',
            name: 'Title',
            props: { value: { $bind: '/local/title', else: 'Old' } },
            on: {
              change: { set: { '/local/title': { $event: '/value' } } },
              commit: { type: 'rename', payload: { title: { $bind: '/local/title', else: 'Old' } } },
            },
          },
        },
        { actions: ['rename'], answerAfter: 300 },
      );
      const field = find<HTMLInputElement>(r, 'input');
      input(field, 'New title');
      change(field);
      r.destroy();
      expect(sent).toEqual([{ type: 'rename', payload: { title: 'New title' } }]);
      await wait(3_000);
      expect([sent.length, vi.getTimerCount()]).toEqual([1, 0]);
    });
  });

  it('Ctrl+Enter and Cmd+Enter submit a text with many lines, and Enter alone does not', () => {
    const Field = (props: object) => node('f', 'field', { value: 'hi', ...props }, { name: 'Note', on: { submit: sends('send') } });
    for (const props of [{ multiline: true }, { rich: true }]) {
      const { r, events } = mount(Field(props));
      const area = find<HTMLTextAreaElement>(r, 'textarea');
      expect(keyDown(area, 'Enter').defaultPrevented).toBe(false);
      expect(events).toEqual([]);
      keyDown(area, 'Enter', { ctrlKey: true });
      keyDown(area, 'Enter', { ctrlKey: true, repeat: true });
      keyDown(area, 'Enter', { metaKey: true });
      expect(events).toEqual(['f:submit', 'f:submit']);
      expect(area.getAttribute('aria-keyshortcuts')).toBe('Control+Enter Meta+Enter');
      r.destroy();
    }
  });

  it('a screen reader hears a panel that opens, when the overlay or a part around it has `announce`', () => {
    const Tree = (open: boolean, around: boolean, itself: boolean) =>
      node('g', 'group', {}, {
        ...(around && { announce: true }),
        children: [
          node('o', 'overlay', { kind: 'hint', open }, { ...(itself && { announce: true }), children: [text('a'), text('saved')] }),
        ],
      });
    const { r } = mount(null);
    const live = () => byKey(r, 'saved').closest('[aria-live]')?.getAttribute('aria-live') ?? null;
    const seen = [[true, false], [false, true], [false, false]].map(([around, itself]) => {
      r.update(Tree(false, around!, itself!));
      r.update(Tree(true, around!, itself!));
      return live();
    });
    expect(seen).toEqual(['polite', 'polite', null]);
    r.destroy();
  });

  it('a blocked image at the start does not decide the direction of a text', () => {
    const { r } = mount(node('m', 'markdown', { text: '![](https://a.test/i.png) مرحبا بالعالم' }), {
      imagePolicy: { allowedImageOrigins: [] },
    });
    const paragraph = find(r, '.as-markdown p');
    expect(paragraph.getAttribute('dir')).toBe('rtl');
    expect(find(r, '.as-media-blocked').getAttribute('dir')).toBe('ltr');
    r.destroy();
  });

  it('an image policy can be an object of a class', () => {
    class Policy {
      readonly #origin = 'https://img.example.org/';
      resolveAssetUrl(id: string): string {
        return this.#origin + id;
      }
    }
    const { r } = mount(node('i', 'image', { asset: 'plan.png', alt: 'Plan' }), { imagePolicy: new Policy() });
    expect(find(r, 'img').getAttribute('src')).toBe('https://img.example.org/plan.png');
    r.destroy();
  });

  it('a diff with two files and no `diff` line marks both headers', () => {
    const file = (name: string) => `--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n--- old\n+++ new`;
    const { r } = mount(node('c', 'code', { language: 'diff', text: `${file('one')}\n${file('two')}` }));
    const kinds = Array.from(r.element.querySelectorAll('[data-as-diff]'), (line) => line.getAttribute('data-as-diff'));
    const one = ['header', 'header', 'header', 'removed', 'added'];
    expect(kinds).toEqual([...one, ...one]);
    r.destroy();
  });

  it('a part of a file that is longer than the file plays again from its start', () => {
    const { r } = mount(node('m', 'media', { kind: 'audio', asset: 'a.mp3', range: { start: 5_000, end: 10_500 } }));
    const audio = find<HTMLAudioElement>(r, 'audio');
    let time = 10;
    Object.defineProperty(audio, 'currentTime', { get: () => time, set: (to: number) => (time = to) });
    audio.dispatchEvent(new Event('timeupdate'));
    audio.dispatchEvent(new Event('ended'));
    time = 0; // The browser goes to the start of a file that ended.
    audio.dispatchEvent(new Event('timeupdate'));
    audio.dispatchEvent(new Event('play'));
    expect(time).toBe(5);
    r.destroy();
  });

  it('each tone and each kind has a look, and a part with no look is reported', () => {
    const rules = css.replace(/\s+/g, ' ');
    for (const selector of [
      '.as-image-region[data-as-region-kind="point"]',
      '.as-button[data-as-kind="danger"]',
      '.as-toggle[data-as-toggle-style="switch"]',
      ...['info', 'progress', 'success', 'warning'].map((tone) => `.as-card[data-as-tone="${tone}"]`),
    ]) {
      expect(rules, selector).toContain(selector);
    }
    const { r, reports } = mount(
      node('a', 'avatar', { actor: { kind: 'agent', name: 'Ada', onBehalfOf: { kind: 'human', name: 'Bo' } } }),
    );
    expect(reports).toEqual(['unsupported_feature:avatar.actor.onBehalfOf']);
    r.destroy();
  });

  describe('the name of a node', () => {
    const plan = 'https://docs.example.org/12';
    const examples: Record<string, Record<string, unknown>> = {
      group: { label: 'Files' },
      tabs: { items: [{ id: 'a', label: 'A' }] },
      disclosure: { expandable: false },
      overlay: { kind: 'popover', open: true },
      text: { text: '#12' },
      markdown: { text: '#12' },
      code: { text: '#12' },
      image: { asset: 'plan.png', alt: 'Plan' },
      icon: { icon: 'check' },
      media: { kind: 'video', asset: 'a.mp4' },
      badge: { value: 3 },
      status: { kind: 'presence', value: 'active' },
      avatar: { actor: { kind: 'human', name: 'Ada' } },
      link: { label: '#12', href: plan },
      progress: { done: 1, total: 3 },
      sparkline: { values: [1, 2] },
      table: { columns: [{ id: 'a', label: 'A' }], rows: [] },
      time: { ms: 5_000 },
      button: { label: '#12' },
      field: { value: '' },
      editable_text: { value: '' },
      toggle: { on: true, label: 'On' },
      select: { value: [], options: [] },
      slider: { value: 1 },
    };
    /** Elements that can have a name without a `role` attribute. */
    const named = 'a, article, button, hr, img, input, label, select, video, [role]';

    it.each(PRIMITIVE_NAMES_V1)('reaches a screen reader on %s, also beside a visible text', (type) => {
      const { r } = mount(node('x', type, examples[type], { name: 'Build of main' }));
      const names = Array.from(r.element.querySelectorAll<HTMLElement>(named), (el) =>
        el.tagName === 'LABEL' ? el.textContent! : (el.getAttribute('aria-label') ?? el.getAttribute('alt') ?? ''),
      );
      expect(names.some((name) => name.startsWith('Build of main')), names.join()).toBe(true);
      r.destroy();
    });

    it('goes before the state of a status, a time and an actor, so nobody loses the state', () => {
      const examplesOf = (extras: Partial<Resolved>) => [
        node('s', 'status', { kind: 'presence', value: 'active' }, extras),
        node('t', 'time', { ms: 5_000 }, extras),
        node('a', 'avatar', { actor: { kind: 'agent', name: 'Ada' }, activity: 'working' }, extras),
      ];
      const { r } = mount(node('root', 'stack', {}, { children: examplesOf({ name: 'Main' }) }));
      const labels = () => ['s', 't', 'a'].map((key) => byKey(r, key).getAttribute('aria-label'));
      expect(labels()).toEqual(['Main, Active', 'Main, 5s', 'Main, Working']);
      r.update(node('root', 'stack', {}, { children: examplesOf({}) }));
      expect(labels()).toEqual(['Active', null, 'Ada (agent), Working']);
      expect(byKey(r, 't').hasAttribute('role')).toBe(false);
      r.destroy();
    });

    it('stays off the parts that the list around them names, and is on a component too', () => {
      const component = node('c', 'task-card', {}, { name: 'Task', body: text('body') });
      const { r } = mount(
        node('root', 'stack', {}, {
          children: [node('l', 'list', {}, { children: [{ ...text('row'), name: 'First' }] }), component],
        }),
      );
      expect(byKey(r, 'row').getAttribute('role')).toBe('listitem');
      expect([byKey(r, 'c').getAttribute('role'), byKey(r, 'c').getAttribute('aria-label')]).toEqual(['group', 'Task']);
      r.destroy();
    });

    it('never takes the place of the text of a text or of a badge', () => {
      const children = [
        node('t', 'text', { text: '3 tests are red' }, { name: 'Build status', announce: true }),
        node('b', 'badge', { value: 3 }, { name: 'Unread' }),
        node('dot', 'badge', {}, { name: 'New' }),
      ];
      const { r } = mount(node('root', 'stack', {}, { children }));
      const read = (key: string) => ['role', 'aria-label'].map((name) => byKey(r, key).getAttribute(name));
      expect([read('t'), read('b'), read('dot')]).toEqual([['group', 'Build status'], ['img', 'Unread, 3'], ['img', 'New']]);
      r.destroy();
    });

    it('of a status with no visible word is still there', () => {
      const { r } = mount(node('s', 'status', { kind: 'presence', value: 'active', label: false }));
      const el = byKey(r, 's');
      expect([el.getAttribute('role'), el.getAttribute('aria-label')]).toEqual(['img', 'Active']);
      r.destroy();
    });
  });

  describe('a Markdown text that changes', () => {
    const plan = 'See [the plan](https://docs.example.org/1) and';
    const Answer = (value: string) => node('m', 'markdown', { text: value, streaming: true });

    it('keeps the focus on a link and keeps the selection, while the answer grows', () => {
      const { r } = mount(Answer(plan));
      const link = find(r, 'a');
      link.focus();
      document.getSelection()!.setBaseAndExtent(link.nextSibling!, 1, link.nextSibling!, 4);
      for (const rest of [' more', ' more\n\nNext', ' more\n\nNext **step**\n- one [b](https://docs.example.org/2)']) {
        r.update(Answer(plan + rest));
        expect(document.activeElement).toBe(link);
        expect(String(document.getSelection())).toBe('and');
      }
      expect(byKey(r, 'm').textContent).toBe('See the plan and moreNext stepone b');
      r.destroy();
    });

    describe('also when a part of it gets another parent', () => {
      const docs = '[docs](https://docs.example.org/)';
      const hebrew = '\u05d3\u05df';
      const select = (from: Node, start: number, to: Node, end: number) =>
        document.getSelection()!.setBaseAndExtent(from, start, to, end);
      const selection = () => {
        const { anchorNode, anchorOffset, focusNode, focusOffset } = document.getSelection()!;
        const isIn = [anchorNode, focusNode].every((place) => place?.isConnected);
        return [isIn, String(document.getSelection()), anchorNode?.parentElement?.tagName, anchorOffset, focusOffset];
      };
      const Message = (who: string) => node('m', 'markdown', { text: { $msg: 'm', args: { who } }, streaming: true });
      const cases: [string, (value: string) => Resolved, string, string][] = [
        ['Answer: {who}', Message, `See **the** ${docs} and`, ` ${hebrew}`],
        [`${hebrew}: {who}`, Message, `${hebrew} **${hebrew}\u05d4** ${docs.replace('docs', hebrew)}`, ' API'],
        ['a plain text', Answer, `**See *the* ${docs} and`, ' more** now'],
      ];

      it.each(cases)('the link with the focus: %s', (m, Tree, start, more) => {
        const { r } = mount(Tree(start), { messages: { m } });
        const link = find(r, 'a');
        link.focus();
        r.update(Tree(start + more));
        expect(find(r, 'a')).not.toBe(link); // The case is not a case any more when this fails.
        expect(document.activeElement).toBe(find(r, 'a'));
        r.update(Tree(`${start + more} and more`));
        expect(document.activeElement).toBe(find(r, 'a'));
        r.destroy();
      });

      it.each(cases)('the selected letters: %s', (m, Tree, start, more) => {
        for (const isBackward of [false, true]) {
          const { r } = mount(Tree(start), { messages: { m } });
          const the = find(r, 'strong, em').firstChild!;
          select(the, isBackward ? 3 : 0, the, isBackward ? 0 : 3);
          const before = selection();
          r.update(Tree(start + more));
          expect(the.isConnected).toBe(false);
          expect(selection()).toEqual(before);
          r.destroy();
        }
      });

      it('and letters of more than one part', () => {
        const { r } = mount(Answer(`**One *two* three\n\nFour ${docs}`));
        const [one, , , four] = Array.from(r.element.querySelectorAll('p, em, a'));
        select(one!.lastChild!, 1, four!.firstChild!, 2);
        expect(selection()[1]).toBe('threeFour do');
        r.update(Answer(`**One *two* three**\n\nFour ${docs}`));
        expect(selection()).toEqual([true, 'threeFour do', 'STRONG', 1, 2]);
        r.destroy();
      });

      it('but never another link or other letters', () => {
        const [first, second] = ['[a](https://docs.example.org/1)', '[b](https://docs.example.org/2)'];
        const { r } = mount(Answer(`**${first} ${second} ${second} the end`));
        const links = r.element.querySelectorAll('a');
        links[2]!.focus();
        select(links[2]!.nextSibling!, 1, links[2]!.nextSibling!, 4);
        r.update(Answer(`**${second.replace('/2', '/3')} ${first} ${second} ${second} the end**`));
        expect(document.activeElement).toBe(r.element.querySelectorAll('a')[3]);
        expect(selection().slice(0, 3)).toEqual([true, 'the', 'STRONG']);
        const move = vi.spyOn(document.getSelection()!, 'setBaseAndExtent');
        r.update(Answer(`${first} an end`));
        expect(r.element.contains(document.activeElement)).toBe(false);
        expect(selection().slice(0, 2)).not.toEqual([true, 'an ']);
        expect(move).not.toHaveBeenCalled();
        r.destroy();
      });

      it('but not a selection that starts or ends in another part of the page', () => {
        const page = document.body.appendChild(document.createElement('p'));
        page.textContent = 'Text of the host';
        const { r } = mount(Answer('**One *two* three'));
        const two = find(r, 'em').firstChild!;
        for (const [value, isBackward] of [['**One *two* three** four', false], ['**One *two* three', true]] as const) {
          const inside = find(r, 'em').firstChild!;
          if (isBackward) select(inside, 3, page.firstChild!, 4);
          else select(page.firstChild!, 4, inside, 3);
          r.update(Answer(value));
          const { anchorNode, focusNode } = document.getSelection()!;
          expect((isBackward ? focusNode : anchorNode) === page.firstChild).toBe(true);
        }
        expect(two.isConnected).toBe(false);
        r.destroy();
      });

      it('and the browser keeps what is still there', () => {
        const { r } = mount(Answer('go **go** now'));
        const [word] = find(r, 'strong').childNodes;
        select(word!, 0, word!, 2);
        const move = vi.spyOn(document.getSelection()!, 'setBaseAndExtent');
        r.update(Answer('go go go **go** now')); // Now it is the fourth one.
        expect(document.getSelection()!.anchorNode).toBe(word);
        expect(selection().slice(0, 3)).toEqual([true, 'go', 'STRONG']);
        r.update(Answer(`x ${docs}`));
        const link = find(r, 'a');
        link.focus();
        r.update(Answer(`${docs} x ${docs}`));
        r.update(Answer(`${docs} ${docs} x ${docs}`));
        expect([document.activeElement === link, r.element.contains(link)]).toEqual([true, true]);

        const Picture = (alt: string) => Answer(`go ![${alt}](https://docs.example.org/a.png) now`);
        r.setOptions({ imagePolicy: { resolveImageUrl: () => true } });
        r.update(Picture('a'));
        const p = find(r, 'p');
        select(p, 1, p, 2); // This is only the picture.
        move.mockClear();
        r.update(Picture('b'));
        r.update(Answer('**go** now'));
        expect(move).not.toHaveBeenCalled();
        r.destroy();
      });

      it('and equal letters that share a letter', () => {
        const { r } = mount(Message('ababa *x*'), { messages: { m: 'Answer: {who}' } });
        const leaf = find(r, 'p').firstChild!;
        select(leaf, 10, leaf, 13);
        r.update(Message(`ababa *x* ${hebrew}`));
        expect([leaf.isConnected && leaf.textContent, ...selection()]).toEqual(['Answer: ', true, 'aba', 'BDI', 2, 5]);
        r.destroy();
      });

      it.each([0, 1, 2, 3])('and the right one of four equal words, number %i', (number) => {
        const { r } = mount(Answer('**go *go* go go'));
        const listWords = () => {
          const texts = document.createTreeWalker(r.element, 4 /* NodeFilter.SHOW_TEXT */);
          const words: [Text, number][] = [];
          while (texts.nextNode()) {
            const leaf = texts.currentNode as Text;
            for (const { index } of leaf.data.matchAll(/go/g)) words.push([leaf, index]);
          }
          return words;
        };
        const [leaf, at] = listWords()[number]!;
        select(leaf, at, leaf, at + 2);
        r.update(Answer('**go *go* go go** now'));
        const { anchorNode, anchorOffset } = document.getSelection()!;
        expect(listWords().findIndex(([text, place]) => text === anchorNode && place === anchorOffset)).toBe(number);
        expect(selection()[1]).toBe('go');
        r.destroy();
      });

      it('and a surface without the focus never takes it', () => {
        const { r } = mount(node('root', 'stack', {}, { children: [node('b', 'button', { label: 'B' }), Answer(`**See ${docs}`)] }));
        const Tree = (value: string) => node('root', 'stack', {}, { children: [node('b', 'button', { label: 'B' }), Answer(value)] });
        byKey(r, 'b').focus();
        r.update(Tree(`**See ${docs}** now`));
        expect(document.activeElement).toBe(byKey(r, 'b'));
        (document.activeElement as HTMLElement).blur();
        r.update(Tree(`**See ${docs}** now *or* later`));
        expect(document.activeElement).toBe(document.body);
        r.destroy();
      });
    });

    it('keeps the focus with a new policy object, and in an open dialog', () => {
      const Dialog = (value: string) =>
        node('o', 'overlay', { kind: 'dialog', open: true }, {
          children: [text('anchor'), node('close', 'button', { label: 'Close' }), Answer(value)],
        });
      const { r } = mount(Dialog(plan));
      const link = find(r, '.as-markdown a');
      link.focus();
      r.setOptions({ imagePolicy: { ...imagePolicy } });
      r.update(Dialog(plan));
      expect(document.activeElement).toBe(link);
      r.update(Dialog(`${plan} more`));
      expect(document.activeElement).toBe(link);
      r.destroy();
    });

    it('never puts another address under the focus of the person', () => {
      const { r } = mount(Answer('[Open](https://docs.example.org/1)'));
      const link = find(r, 'a');
      link.focus();
      r.update(Answer('[Open](https://docs.example.org/2)'));
      expect(find(r, 'a').getAttribute('href')).toBe('https://docs.example.org/2');
      expect(document.activeElement).not.toBe(find(r, 'a'));
      expect(link.getAttribute('href')).toBe('https://docs.example.org/1');
      r.destroy();
    });

    it('opens a link that stayed with the callback of now', () => {
      const opened: string[] = [];
      const { r } = mount(Answer(plan), { onOpenLink: (href) => opened.push(`first ${href}`) });
      const link = find(r, 'a');
      r.setOptions({ onOpenLink: (href) => opened.push(`second ${href}`) });
      r.update(Answer(`${plan} more`));
      expect(find(r, 'a')).toBe(link);
      const press = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(press);
      expect(opened).toEqual(['second https://docs.example.org/1']);
      expect(press.defaultPrevented).toBe(true);
      r.destroy();
    });

    it('opens no link of the page around the surface', () => {
      const around = document.body.appendChild(document.createElement('a'));
      around.href = 'https://host.example/';
      const opened: string[] = [];
      const r = mountSurface(around, Answer(`${plan} more`), { surfaceId: 's', onOpenLink: (href) => opened.push(href) });
      const press = new MouseEvent('click', { bubbles: true, cancelable: true });
      find(r, '.as-markdown p').dispatchEvent(press);
      expect([opened, press.defaultPrevented]).toEqual([[], false]);
      r.destroy();
    });

    it('shows the same as a new text, after any change', () => {
      const parts = [
        'One [a](https://docs.example.org/1) two', 'One [a](https://docs.example.org/2) two', '**b** and *i*', '> quote',
        '- one\n- two', '- one\n- two\n- three', '1. one', '# Title', '```ts\nlet a = 1;\n```', '`code`', 'plain', '![p](plan.png)',
      ];
      let state = 7;
      const next = (limit: number) => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        return Math.floor((state / 2 ** 32) * limit);
      };
      const list: string[] = [];
      const kept = document.createElement('div');
      const policy = { resolveImageUrl: imagePolicy.resolveAssetUrl };
      for (let step = 0; step < 150; step++) {
        const at = next(list.length + 1);
        list.splice(at, next(3), ...Array.from({ length: next(3) }, () => parts[next(parts.length)]!));
        const source = list.join('\n\n').slice(0, next(4) === 0 ? next(200) : undefined);
        const fresh = document.createElement('div');
        renderSafeMarkdown(document, kept, source, { imagePolicy: policy });
        renderSafeMarkdown(document, fresh, source, { imagePolicy: policy });
        expect(kept.innerHTML).toBe(fresh.innerHTML);
      }
    });
  });

  describe('a text from the data does not move the words beside it', () => {
    const turn = '\u202e';
    const messages = {
      en: '{who} deleted {n} files',
      he: '{who} \u05de\u05d7\u05e7 {n} \u05e7\u05d1\u05e6\u05d9\u05dd',
      only: '{who}',
      page: '{who} ({n})',
    };
    const dan = '\u05d3\u05df';
    /** The text, with each hidden character as its code. */
    const codes = (value: string) =>
      value.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (ch) => `<${ch.charCodeAt(0).toString(16)}>`);
    const show = (key: string, who: string, type = 'text', props: Record<string, unknown> = {}, selector = '.as-text') => {
      const prop = type === 'text' ? 'text' : 'label';
      const { r } = mount(node('x', type, { ...props, [prop]: { $msg: key, args: { who, n: 2 } } }), { messages });
      const { textContent } = find(r, selector);
      r.destroy();
      return codes(textContent!);
    };

    it('in a message', () => {
      expect(show('en', 'Bob')).toBe('Bob deleted 2 files');
      expect(show('en', `Bob${turn}`)).toBe('<2068>Bob<202e><2069> deleted 2 files');
      // `dir="auto"` reads the first letter, so the sentence needs its own mark before a Hebrew name.
      expect(show('en', dan)).toBe(`<200e><2068>${dan}<2069> deleted 2 files`);
      expect(show('he', dan)).toBe(messages.he.replace('{who}', dan).replace('{n}', '2'));
      expect(show('he', 'Bob')).toBe(`<200f><2068>Bob<2069>${messages.he.slice(5).replace('{n}', '2')}`);
      expect(show('only', dan)).toBe(dan);
      expect(show('page', dan)).toBe(`<200e><2068>${dan}<2069> (2)`);
      // The value cannot end the part that it is in.
      expect(show('en', `\u2069${turn}a\u2067b\u2029${turn}`)).toBe(
        '<2068><202e>a<2067>b <202e><2069><2069> deleted 2 files',
      );
    });

    it('in a link and in a path, where it shows its hidden characters', () => {
      const link = { href: 'https://docs.example.org/' };
      expect(show('en', `Bob${turn}`, 'link', link, 'a')).toBe('Bob[U+202E] deleted 2 files');
      expect(show('en', `Bob${turn}`, 'text', { role: 'mono' })).toBe('Bob[U+202E] deleted 2 files');
    });

    it('beside a count, a unit or a word of the renderer', () => {
      const parts = [{ id: 'p', label: `ok${turn}`, value: 1 }];
      const tree = node('root', 'stack', {}, {
        children: [
          node('t', 'tabs', { items: [{ id: 'a', label: `Open${turn}`, count: 12 }, { id: 'b', label: 'All', count: 3 }] }),
          node('p', 'progress', { done: 1, failed: 2, unit: `f${turn}`, parts }),
          node('l', 'slider', { value: 5, unit: `%${turn}` }),
          node('i', 'image', { asset: 'https://bad.example/x.png', alt: `Plan${turn}` }),
          node('u', 'x', {}, { unknown: `x${turn}` }),
          node('o', 'select', { options: [{ id: 'a', label: `Ada${turn}`, description: 'can delete 120 files' }], value: ['a'] }),
          node('m', 'markdown', { text: `![a${turn}](https://bad.example/y.png)` }),
        ],
      });
      const { r } = mount(tree);
      const textOf = (selector: string) => codes(find(r, selector).textContent!);
      expect(textOf('.as-tablist')).toBe('<2068>Open<202e><2069> (12)All (3)');
      expect(textOf('.as-progress-label')).toBe('1 <2068>f<202e><2069>, 2 failed');
      expect(textOf('.as-progress-part')).toBe('<2068>ok<202e><2069>: 1 <2068>f<202e><2069>');
      expect(textOf('.as-slider-value')).toBe('5 <2068>%<202e><2069>');
      expect(textOf('.as-image .as-media-blocked')).toBe('Image blocked: <2068>Plan<202e><2069>');
      expect(textOf('.as-diagnostic-badge')).toBe('Unknown: <2068>x<202e><2069>');
      expect(textOf('option')).toBe('<2068>Ada<202e><2069>: can delete 120 files');
      expect(textOf('.as-markdown')).toBe('[Image blocked: a<202e>]');
      expect(textOf('.as-markdown bdi')).toBe('a<202e>');
      r.destroy();
    });

    describe('in a Markdown message', () => {
      const draw = (message: string, who = dan, options: Partial<WebRendererOptions> = {}) =>
        mount(node('m', 'markdown', { text: { $msg: 'm', args: { who, n: 2 } } }), { messages: { m: message }, ...options });
      const htmlOf = (message: string, who?: string) => {
        const { r } = draw(message, who);
        const { innerHTML } = find(r, '.as-markdown');
        r.destroy();
        return codes(innerHTML);
      };
      const paragraph = (dir: string, html: string) => `<p class="as-text as-text-body" dir="${dir}">${html}</p>`;

      it('an address, a picture and code get exactly the value', () => {
        for (const [word, url] of [[messages.he.slice(6, 9), 'https://docs.example.org/x'], ['See', `https://docs.example.org/${dan}`]] as const) {
          const message = `${word} [doc]({who}) ![pic]({who}) \`{who}\``;
          const { r, reports } = draw(message, url, { imagePolicy: { resolveImageUrl: () => true } });
          const { href } = new URL(url);
          expect([find(r, 'a').getAttribute('href'), find<HTMLImageElement>(r, 'img').src]).toEqual([href, href]);
          expect([find(r, 'code').textContent, reports]).toEqual([url, []]);
          r.destroy();
        }
      });

      it.each([
        ['## {who} report', 'h2', `${dan} report`],
        ['- {who} changed 2 files\n- done', 'ul > li:first-child:not(:last-child)', `${dan} changed 2 files`],
        ['1. {who} did it\n2. done', 'ol > li:first-child:not(:last-child)', `${dan} did it`],
        ['> {who} said', 'blockquote', `${dan} said`],
        ['```\n{who}\n```\nok', 'pre:first-child:not(:last-child)', dan],
      ])('the first block of %j is the same as without a message', (message, selector, expected) => {
        const { r } = draw(message);
        expect(find(r, `.as-markdown > ${selector}`).textContent).toBe(expected);
        r.destroy();
      });

      it('a value of the other direction is a part of its own', () => {
        expect(htmlOf(messages.en)).toBe(paragraph('ltr', `<bdi dir="rtl">${dan}</bdi> deleted 2 files`));
        expect(htmlOf(messages.he, 'Bob')).toBe(paragraph('rtl', `<bdi dir="ltr">Bob</bdi>${messages.he.slice(5).replace('{n}', '2')}`));
        expect(htmlOf(messages.page)).toBe(paragraph('ltr', `<bdi dir="rtl">${dan}</bdi> (2)`));
        expect(htmlOf('**{who}** deleted')).toBe(paragraph('ltr', `<bdi dir="rtl"><strong>${dan}</strong></bdi> deleted`));
        expect(htmlOf('Open [the plan of {who}](https://docs.example.org/)')).toContain(`>the plan of <bdi dir="rtl">${dan}</bdi></a>`);
        // The value cannot end the part that it is in.
        expect(htmlOf(messages.en, `\u2069${turn}a\u2067b`)).toBe(
          paragraph('ltr', '<bdi dir="ltr"><202e>a<2067>b<2069></bdi> deleted 2 files'),
        );
      });

      it.each([
        ['{who}', `${dan} **${dan}** x`, 'rtl', `${dan} <strong>${dan}</strong> x`],
        ['{who}', `${dan}\n${dan}`, 'rtl', `${dan} ${dan}`],
        ['Note: {who}', `${dan} **${dan}** x`, 'ltr', `Note: <bdi dir="rtl">${dan} <strong>${dan}</strong> x</bdi>`],
        ['Note: {who}', `${dan}\n${dan}`, 'ltr', `Note: <bdi dir="rtl">${dan} ${dan}</bdi>`],
        ['Note: **{who}**', `*${dan}* x`, 'ltr', `Note: <bdi dir="rtl"><strong><em>${dan}</em> x</strong></bdi>`],
        [messages.he, 'Please **do not** delete', 'rtl', `<bdi dir="ltr">Please <strong>do not</strong> delete</bdi>${messages.he.slice(5).replace('{n}', '2')}`],
        ['Note: {who}', `\`${dan}\``, 'ltr', `Note: <code class="as-md-inline-code" dir="ltr">${dan}</code>`],
        // A value without a letter goes from left to right, as in a browser.
        [`${dan}: {who}`, `12${turn}34`, 'rtl', `${dan}: <bdi dir="ltr">12<202e>34</bdi>`],
        // A bold part with words of the message is not from the value.
        ['**{who} deleted** all', dan, 'ltr', `<strong><bdi dir="rtl">${dan}</bdi> deleted</strong> all`],
        // A sign of the message can pair with one in the value.
        ['Note: *{who}*', `${dan} *${dan}* x`, 'ltr', `Note: <bdi dir="rtl"><em>${dan} </em>${dan}<em> x</em></bdi>`],
        ['Note: **{who}**', `${dan} **${dan}** x`, 'ltr', `Note: <bdi dir="rtl"><strong>${dan} </strong>${dan}<strong> x</strong></bdi>`],
        ['Note: **[{who}](https://docs.example.org/)**', dan, 'ltr', `Note: <bdi dir="rtl"><strong><a class="as-link" href="https://docs.example.org/" rel="noopener noreferrer">${dan}</a></strong></bdi>`],
        [messages.he.replace('{who}', '*{who}*'), 'Please *do not* delete', 'rtl', `<bdi dir="ltr"><em>Please </em>do not<em> delete</em></bdi>${messages.he.slice(5).replace('{n}', '2')}`],
        // The first letter outside of code gives the direction of the value.
        ['Note: {who}', `\`Bob\` 2 ${dan} Bob`, 'ltr', `Note: <bdi dir="rtl"><code class="as-md-inline-code" dir="ltr">Bob</code> 2 ${dan} Bob</bdi>`],
        // Each part keeps its own hidden characters.
        ['Note: {who}', `**${dan} *a\u2067b* c\u2067d**`, 'ltr', `Note: <bdi dir="rtl"><strong>${dan} <em>a<2067>b<2069></em> c<2067>d<2069></strong></bdi>`],
        ['Note: {who}', `a${turn}b **c\u2067d** \u2069e`, 'ltr', 'Note: <bdi dir="ltr">a<202e>b <strong>c<2067>d<2069></strong> e</bdi>'],
      ])('a value has one order, also with many parts: %j with %j', (message, who, dir, html) => {
        expect(htmlOf(message, who)).toBe(paragraph(dir, html));
      });

      it('a value with many parts never makes the browser look for its direction again', () => {
        // Without `dir`, a browser reads all of the text in a `bdi` again for each part that goes in.
        const late: string[] = [];
        const spies = (['appendChild', 'insertBefore'] as const).map((name) => {
          const insert = Node.prototype[name] as (this: Node, ...args: unknown[]) => Node;
          return vi.spyOn(Node.prototype, name).mockImplementation(function (this: Node, ...args: unknown[]) {
            if (this.nodeName === 'BDI' && !(this as Element).hasAttribute('dir')) late.push(name);
            return insert.apply(this, args);
          } as never);
        });
        const Tree = (who: string) => node('m', 'markdown', { text: { $msg: 'm', args: { who } } });
        const { r } = mount(Tree(`${'* '.repeat(40)}${dan}`), { messages: { m: 'Note: {who} ![{who}](https://docs.example.org/a.png)' } });
        r.update(Tree(`${'* '.repeat(50)}${dan} x`));
        for (const spy of spies) spy.mockRestore();
        expect(Array.from(r.element.querySelectorAll('bdi'), (el) => el.getAttribute('dir'))).toEqual(['rtl', 'rtl']);
        expect([late, find(r, 'bdi').childNodes.length > 20]).toEqual([[], true]);
        r.destroy();
      });

      it('two values are two parts, also with an empty one between them', () => {
        const values = { a: dan, x: '', s: ' ', b: 'Bob' };
        const html = (message: string) => {
          const { r } = mount(node('m', 'markdown', { text: { $msg: 'm', args: values } }), { messages: { m: message } });
          const { innerHTML } = find(r, '.as-markdown');
          r.destroy();
          return innerHTML;
        };
        expect(html('{a}{b} now')).toBe(paragraph('ltr', `<bdi dir="rtl">${dan}</bdi>Bob now`));
        expect(html('{a}{x}{b} now')).toBe(html('{a}{b} now'));
        expect(html('{a}{x}{b}')).toBe(paragraph('ltr', `<bdi dir="rtl">${dan}</bdi>Bob`));
        expect(html('{x}{a}{x}')).toBe(paragraph('rtl', dan));
        expect(html('{a} {x}')).toBe(paragraph('rtl', `${dan} `));
        expect(html('{a} *{s}*')).toBe(paragraph('rtl', `${dan} <em> </em>`));
      });

      it('code or a picture beside a value is not a part of it', () => {
        const code = '<code class="as-md-inline-code" dir="ltr">2</code>';
        expect(htmlOf('{who} `{n}`')).toBe(paragraph('ltr', `<bdi dir="rtl">${dan}</bdi> ${code}`));
        expect(htmlOf('{who} `{n}`', `a${turn}b`)).toBe(paragraph('ltr', `<bdi dir="ltr">a<202e>b</bdi> ${code}`));
        expect(htmlOf('- {who} `{n}`\n- Fix `{n}`')).toBe(
          `<ul class="as-md-list"><li dir="ltr"><bdi dir="rtl">${dan}</bdi> ${code}</li><li dir="ltr">Fix ${code}</li></ul>`,
        );
        for (const isSafe of [true, false]) {
          const { r } = draw('{who} ![plan](https://docs.example.org/a.png)', dan, { imagePolicy: { resolveImageUrl: () => isSafe } });
          expect([find(r, 'p').getAttribute('dir'), find(r, 'p > bdi').textContent]).toEqual(['ltr', dan]);
          r.destroy();
        }
        // The same code in the value is a part of it.
        expect(htmlOf('{who}', `${dan} \`2\``)).toBe(paragraph('rtl', `${dan} ${code}`));
      });

      it('follows the direction of the page when it has no word of its own', () => {
        const Tree = () => node('m', 'markdown', { text: { $msg: 'm', args: { a: dan, b: 'Bob' } } });
        const options = { messages: { m: '{a} / {b}' } };
        const { r } = mount(Tree(), options);
        const seen = [find(r, '.as-markdown').innerHTML];
        document.body.style.direction = 'rtl';
        r.update(Tree());
        seen.push(find(r, '.as-markdown').innerHTML);
        document.body.style.direction = '';
        expect(seen).toEqual([paragraph('ltr', `<bdi dir="rtl">${dan}</bdi> / Bob`), paragraph('rtl', `${dan} / <bdi dir="ltr">Bob</bdi>`)]);
        r.destroy();
      });

      it('and any other value is a part of the words around it', () => {
        expect(htmlOf(messages.en, 'Bob')).toBe(paragraph('ltr', 'Bob deleted 2 files'));
        expect(htmlOf(messages.only)).toBe(paragraph('rtl', dan));
        expect(htmlOf(messages.he)).toBe(paragraph('rtl', messages.he.replace('{who}', dan).replace('{n}', '2')));
        const { r } = draw(messages.en, 'Bob');
        expect(find(r, 'p').childNodes.length).toBe(1);
        r.destroy();
      });

      it('and an update gives the same as a new message', () => {
        const Tree = (who: string) => node('m', 'markdown', { text: { $msg: 'm', args: { who, n: 2 } } });
        const options = { messages: { m: '- {who} deleted **{who}**\n- {n} files of {who}' } };
        const { r } = mount(Tree('Bob'), options);
        for (const who of [dan, `Bob${turn}`, 'Bob', `${dan}\n\n# Bob`, '']) {
          r.update(Tree(who));
          const fresh = mount(Tree(who), options);
          expect(find(r, '.as-markdown').innerHTML).toBe(find(fresh.r, '.as-markdown').innerHTML);
          fresh.r.destroy();
        }
        r.destroy();
      });
    });

    it('but a text that goes back to the host has no marks', () => {
      const { r } = mount(node('f', 'field', { value: { $msg: 'en', args: { who: dan, n: 2 } } }), { messages });
      expect(find<HTMLInputElement>(r, 'input').value).toBe(`${dan} deleted 2 files`);
      r.destroy();
    });

    describe('and a selected part of it goes to the host as it is in the data', () => {
      const quote = async (type: string, props: Record<string, unknown>, part: string | null, words = messages) => {
        const sent: unknown[] = [];
        const { r } = mount(node('t', type, props, { on: { select: sends('quote') } }), {
          messages: words,
          onAction: ({ payload }) => sent.push(payload),
        });
        const leaves = document.createTreeWalker(byKey(r, 't'), 4 /* NodeFilter.SHOW_TEXT */);
        const texts: Text[] = [];
        while (leaves.nextNode()) texts.push(leaves.currentNode as Text);
        const leaf = part === null ? texts[0]! : texts.find(({ data }) => data.includes(part))!;
        const last = part === null ? texts[texts.length - 1]! : leaf;
        const start = part === null ? 0 : leaf.data.indexOf(part);
        document.getSelection()!.setBaseAndExtent(leaf, start, last, part === null ? last.length : start + part.length);
        document.dispatchEvent(new Event('selectionchange'));
        await wait(200);
        r.destroy();
        return sent;
      };
      const by = (who: string) => ({ text: { $msg: 'en', args: { who, n: 2 } } });

      it('from a message', async () => {
        expect(await quote('text', by('Bob'), 'deleted')).toEqual([{ text: 'deleted', start: 4, end: 11 }]);
        expect(await quote('text', by(dan), 'deleted')).toEqual([{ text: 'deleted', start: 3, end: 10 }]);
        expect(await quote('text', by(dan), null)).toEqual([{ text: `${dan} deleted 2 files`, start: 0, end: 18 }]);
        expect(await quote('text', by(`Bob${turn}`), 'deleted')).toEqual([{ text: 'deleted', start: 5, end: 12 }]);
      });

      it('from a value with marks of its own and with a line end', async () => {
        const who = `\u2069a\u2067b\n${turn}`;
        expect(await quote('text', by(who), 'deleted')).toEqual([{ text: 'deleted', start: 7, end: 14 }]);
        expect(await quote('text', by(who), null)).toEqual([{ text: `${who} deleted 2 files`, start: 0, end: 22 }]);
      });

      it('from a path that shows its hidden characters', async () => {
        const path = { text: `/a/${turn}gpj.sh`, role: 'mono' };
        expect(await quote('text', path, 'gpj')).toEqual([{ text: 'gpj', start: 4, end: 7 }]);
        expect(await quote('text', path, '[U+202E]gpj')).toEqual([{ text: `${turn}gpj`, start: 3, end: 7 }]);
      });

      it('from a Markdown message', async () => {
        const words = { ...messages, en: '**{who}** deleted {n} files' };
        expect(await quote('markdown', by(dan), 'deleted', words)).toEqual([{ text: 'deleted', start: 3, end: 10 }]);
      });

      it.each([
        ['Note: {who} end', `${dan}\n\nhello world`, 'world', 14],
        ['# {who}\n\nHello {who}\n\nBye all', dan, 'Bye', 10],
        ['# {who} title\n\n- item {who} x\n- item two', dan, 'item two', 17],
        ['Note: {who}', `${dan}\n- one\n- two`, 'two', 11],
        ['Note: {who} end', `${dan} **${dan}**\nlast`, 'last', 12],
      ])('from the Markdown message %j with the value %j', async (en, who, part, start) => {
        const sent = await quote('markdown', by(who), part, { ...messages, en });
        expect(sent).toEqual([{ text: part, start, end: start + part.length }]);
      });

      it('from a Markdown text with a blocked picture and with hidden characters', async () => {
        const picture = { text: `See ![${dan}](https://bad.example/a.png) now` };
        expect(await quote('markdown', picture, null)).toEqual([{ text: `See [Image blocked: ${dan}] now`, start: 0, end: 27 }]);
        const code = { text: `Run \`a${turn}b\` now` };
        expect(await quote('markdown', code, 'a[U+202E]b')).toEqual([{ text: `a${turn}b`, start: 4, end: 7 }]);
        expect(await quote('markdown', code, 'now')).toEqual([{ text: 'now', start: 8, end: 11 }]);
      });

      it('also when the selection touches the element beside it, but not with text of that one', async () => {
        const sent: unknown[] = [];
        const { r } = mount(
          node('root', 'stack', {}, {
            children: [text('before'), node('a', 'text', { text: 'Hello all' }, { on: { select: sends('quote') } }), text('after')],
          }),
          { onAction: ({ payload }) => sent.push(payload) },
        );
        const [before, el, after] = ['before', 'a', 'after'].map((key) => byKey(r, key)) as [Element, Element, Element];
        const select = async (...range: [Node, number, Node, number]) => {
          document.getSelection()!.setBaseAndExtent(...range);
          document.dispatchEvent(new Event('selectionchange'));
          await wait(200);
          return sent.splice(0);
        };
        // A press three times on a text ends at the start of the next one.
        expect(await select(el.firstChild!, 0, after, 0)).toEqual([{ text: 'Hello all', start: 0, end: 9 }]);
        expect(await select(before.firstChild!, 6, el.firstChild!, 5)).toEqual([{ text: 'Hello', start: 0, end: 5 }]);
        expect(await select(el.firstChild!, 6, after.firstChild!, 1)).toEqual([]);
        expect(await select(before.firstChild!, 5, el.firstChild!, 5)).toEqual([]);
        r.destroy();
      });
    });

    it('and the title of a cut path shows the same text as the path', () => {
      const { r } = mount(node('x', 'text', { text: `/etc/${turn}gpj.sh`, role: 'mono', lines: 1 }));
      const { textContent, title } = find(r, '.as-text');
      expect([textContent, title]).toEqual(['/etc/[U+202E]gpj.sh', '/etc/[U+202E]gpj.sh']);
      r.destroy();
    });
  });

  it('a text keeps its line breaks when its field changes to one line and back', () => {
    const value = 'line one\nline two';
    const Field = (multiline: boolean) =>
      node('f', 'field', { value, multiline }, { name: 'Note', on: { submit: sends('save') } });
    const sent: unknown[] = [];
    const { r } = mount(Field(true), { onAction: ({ payload }) => sent.push(payload) });
    const box = () => find<HTMLTextAreaElement>(r, 'input, textarea');
    r.update(Field(false));
    expect(box().value).toBe('line oneline two');
    r.update(Field(true));
    expect(box().value).toBe(value);
    keyDown(box(), 'Enter', { ctrlKey: true });
    expect(sent).toEqual([value]);

    r.update(Field(false));
    input(box(), `${box().value}!`); // Now the person changed the text that has one line.
    r.update(Field(true));
    expect(box().value).toBe('line oneline two!');
    r.destroy();
  });

  it('a card that a person can press is a button in a feed too', () => {
    const Card = (key: string, on: Resolved['on'] = {}) => node(key, 'card', {}, { on, children: [text(`${key}-t`)] });
    const { r } = mount(
      node('l', 'list', { role: 'feed' }, { children: [Card('plain'), Card('open', { press: sends('open') })] }),
    );
    expect(['plain', 'open'].map((key) => byKey(r, key).getAttribute('role'))).toEqual(['article', 'button']);
    r.destroy();
  });

  it('the label of a pin goes to the side of the picture that has more space', () => {
    const pin = (id: string, x: number, y: number) => ({ id, label: id, place: { kind: 'region', shape: { kind: 'point', x, y } } });
    const whole = { id: 'whole', label: 'whole', place: { kind: 'whole' } };
    const Picture = (marks: unknown[]) => node('i', 'image', { asset: 'a.png', alt: 'A', marks });
    const { r } = mount(Picture([pin('start', 0.1, 0.2), pin('end', 0.95, 0.95), whole]));
    const read = () =>
      Array.from(r.element.querySelectorAll<HTMLElement>('.as-image-mark'), (el) => [
        el.title, el.hasAttribute('data-as-to-left'), el.hasAttribute('data-as-to-top'),
      ]);
    expect(read()).toEqual([['start', false, false], ['end', true, true], ['whole', false, false]]);
    r.update(Picture([pin('start', 0.9, 0.2), pin('end', 0.5, 0.5)]));
    expect(read()).toEqual([['start', true, false], ['end', false, false]]);
    r.destroy();
  });

  it('a message that has no text here is reported one time, and its source never shows', () => {
    const Tree = () =>
      node('root', 'stack', {}, {
        children: ['plural', 'none', 'empty'].map((key) => node(key, 'text', { text: { $msg: key, args: { n: 2 } } })),
      });
    const messages = { plural: '{n, plural, one {# file} other {# files}}', empty: '' };
    const { r, reports } = mount(Tree(), { messages });
    r.update(Tree());
    expect(r.element.querySelector('.as-stack')!.textContent).toBe('');
    expect(reports).toEqual(['unsupported_feature:message.format:plural', 'unknown_message:none']);
    r.setOptions({ resolveMessage: (key) => ({ plural: '2 files', none: '' })[key] });
    r.update(Tree());
    expect(r.element.querySelector('.as-stack')!.textContent).toBe('2 files');
    expect(reports).toHaveLength(2);
    r.destroy();
  });

  it('a state that no list has shows its own text and tone, also with a known kind', () => {
    const { r, reports } = mount(
      node('s', 'status', { kind: 'activity', value: 'reviewing', text: 'In review', tone: 'info' }),
    );
    const el = byKey(r, 's');
    expect([el.getAttribute('aria-label'), el.getAttribute('data-as-tone')]).toEqual(['In review', 'info']);
    expect([find(r, '.as-diagnostic-badge').hidden, reports]).toEqual([true, []]);
    r.update(node('s', 'status', { kind: 'activity', value: 'reviewing' }));
    expect(reports).toEqual(['unknown_status:reviewing']);
    r.destroy();
  });

  it('a blocked poster, blocked captions and a blocked picture of an actor are reported one time', () => {
    const bad = 'https://bad.example/';
    const Tree = (at: string) =>
      node('root', 'stack', {}, {
        children: [
          node('v', 'media', { kind: 'video', asset: 'a.mp4', poster: `${bad}p${at}`, captions: `${bad}c` }),
          node('a', 'avatar', { actor: { kind: 'human', name: 'Ada', avatar: `${bad}a` } }),
          node('b', 'avatar', { actor: { kind: 'human', name: 'Bo' } }),
        ],
      });
    const { r, reports } = mount(Tree('1'));
    r.update(Tree('1'));
    const first = ['p1', 'c', 'a'].map((name) => `blocked_image:${bad}${name}`);
    expect(reports).toEqual(first);
    r.update(Tree('2'));
    expect(reports).toEqual([...first, `blocked_image:${bad}p2`]);
    r.destroy();
  });

  it('the fields of a row are on the row of the table, and plain rows lose them again', () => {
    const columns = [{ id: 'a', label: 'A' }];
    const row = node('r', 'card', { from: 'wide', tone: 'warning' }, {
      name: 'First', description: 'Late', write: 'saving', announce: true, children: [text('c')],
    });
    const { r } = mount(node('t', 'table', { columns }, { children: [row, { ...text('own'), props: { text: 'x', upTo: 'medium' } }] }));
    const read = (index: number) => {
      const el = find(r, 'tbody').children[index]!;
      const names = ['data-as-from', 'data-as-up-to', 'data-as-tone', 'aria-label', 'aria-description', 'data-as-write', 'aria-live'];
      return names.map((name) => el.getAttribute(name));
    };
    expect(read(0)).toEqual(['wide', null, 'warning', 'First', 'Late', 'saving', 'polite']);
    expect(read(1)).toEqual([null, 'medium', null, null, null, null, null]);
    expect(r.element.querySelectorAll('tr[data-as-key]')).toHaveLength(0);
    r.update(node('t', 'table', { columns, rows: [{ id: 'r', cells: { a: 'x' } }] }));
    expect(read(0)).toEqual([null, null, null, null, null, null, null]);
    r.destroy();
  });

  it('paper shows all of the content, and forced colours show each state', () => {
    const rules = css.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');
    const blockOf = (query: string): string => {
      const start = rules.indexOf(`@media ${query} {`);
      expect(start).toBeGreaterThan(-1);
      return rules.slice(start, rules.indexOf('} }', start));
    };
    for (const name of [
      '.as-table-wrap', '.as-code-pre[data-as-lines]', '.as-code-pre[data-as-wrap="false"]',
      '.as-overlay-panel[data-as-overlay-kind="dialog"]', '.as-stack[data-as-scroll="true"]',
    ]) {
      expect(blockOf('print')).toContain(name);
    }
    for (const name of [
      '.as-card[data-as-selected="true"]', '.as-tab[aria-selected="true"]', '.as-image-mark[data-as-selected="true"]',
      '.as-progress-track', '.as-progress-fill', '.as-progress-failed', '.as-progress-limit',
    ]) {
      expect(blockOf('(forced-colors: active)')).toContain(name);
    }
  });

  it('the states of a button, a sorted column and each part that stays or scrolls have a look', () => {
    const rules = css.replace(/\s+/g, ' ');
    for (const rule of [
      '.as-button[aria-pressed="true"] { box-shadow:',
      '.as-button[aria-current="true"] { border-inline-start:',
      '.as-button[aria-busy="true"]::before {',
      '.as-table-sortable[aria-sort="ascending"]::after {',
      '.as-table-sortable[aria-sort="descending"]::after {',
      '.as-stack[data-as-scroll="true"] > * { flex-shrink: 0; }',
      '.as-table thead th { position: sticky; inset-block-start: 0;',
      '.as-table tr > :first-child { position: sticky; inset-inline-start: 0;',
      ':where(.as-surface [data-as-stick]) { background-color:',
      '.as-progress-track:dir(rtl) {',
    ]) {
      expect(rules).toContain(rule);
    }
    // A column that can be one letter wide never makes the table scroll.
    expect(rules).toMatch(/\.as-table :is\(th, td\), \.as-table :is\(th, td\) \* \{ overflow-wrap: break-word; word-break: normal; \}/);
    // `scroll` is a row, also when the document gives no direction.
    const { r } = mount(node('s', 'stack', { scroll: true }, { children: [text('a')] }));
    expect(byKey(r, 's').getAttribute('data-as-direction')).toBe('row');
    r.destroy();
  });
});
