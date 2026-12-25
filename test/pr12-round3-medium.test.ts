// @vitest-environment happy-dom
import { act, createElement, startTransition, Suspense, use, useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Resolved } from '../src/runtime/surface.js';
import {
  mountSurface,
  renderSafeMarkdown,
  resolveSafeLinkUrl,
  resolveSafeMediaUrl,
  type WebRendererOptions,
} from '../src/web/index.js';
import { SurfaceRenderer } from '../src/react/index.js';
import {
  byKey,
  change,
  find,
  focusedKey,
  input,
  keyDown,
  mountDocument,
  node,
  permutations,
  pointerDown,
  pointerUp,
  sends,
  tap,
  useTestClock,
  wait,
} from './web-helpers.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const base = { surfaceId: 's', actionSwapCooldownMs: 0 };
const images = { allowedImageOrigins: ['https://img.example.org'] };
const picture = 'https://img.example.org/a.png';

/** Mount a tree and record what the host hears. */
const mountAndRecord = (tree: Resolved, options: Partial<WebRendererOptions> = {}) => {
  const events: [string, string, unknown][] = [];
  const reports: string[] = [];
  const r = mountSurface(document.body, tree, {
    ...base,
    imagePolicy: images,
    onEvent: ({ nodeKey, eventName, value }) => events.push([nodeKey, eventName, value]),
    onDiagnostic: ({ code, detail }) => reports.push(`${code}:${detail}`),
    ...options,
  });
  return { r, events, reports };
};

beforeEach(useTestClock);
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('PR #12 round 3: Medium findings', () => {
  it('M9: a web address with no host is not a link', () => {
    for (const href of [
      'https:/settings/delete?confirm=1',
      'https:settings/delete',
      'http:/a',
      'HTTPS:/a',
      'https:///a',
      'https:',
      '//example.org/a',
    ]) {
      expect(resolveSafeLinkUrl(href), href).toBeNull();
    }
    expect(resolveSafeLinkUrl(' HTTPS://Docs.Example.org/a/../b ')).toBe('https://docs.example.org/b');
    expect(resolveSafeLinkUrl('mailto:help@example.org')).toBe('mailto:help@example.org');

    const { r, reports } = mountAndRecord(
      node('root', 'stack', {}, {
        children: [
          node('link', 'link', { label: 'Delete', href: 'https:/settings/delete' }),
          node('text', 'markdown', { text: '[Delete](https:/settings/delete)' }),
        ],
      }),
    );
    expect(r.element.querySelector('a')).toBeNull();
    expect(reports).toEqual(['unsafe_url:https:/settings/delete', 'unsafe_url:https:/settings/delete']);
    r.destroy();
  });

  it('M10: each Markdown block states the direction of its own text', () => {
    // `dir="auto"` looks the same, but a browser reads the text of such a block again for each child
    // that it gets, and for each child when it moves. So 32,000 characters of `* ` took 13 seconds.
    const container = document.createElement('div');
    container.setAttribute('dir', 'auto');
    document.body.append(container);
    const directionOf = (source: string) => {
      renderSafeMarkdown(document, container, source, {});
      expect(container.querySelector('[dir="auto"]'), source).toBeNull();
      expect(container.getAttribute('dir')).toBe('auto');
      return container.querySelector('p, li, h2, blockquote')!.getAttribute('dir');
    };
    for (const [text, direction] of [
      ['Hello', 'ltr'],
      ['שלום world', 'rtl'],
      ['مرحبا world', 'rtl'],
      ['12 (34) - مرحبا', 'rtl'],
      ['world שלום', 'ltr'],
      ['`npm test` מריץ', 'rtl'], // Code has its own direction, so it does not decide.
      ['**שלום** world', 'rtl'],
      ['[1](https://a.example/) * 2 * 3', 'ltr'],
      ['𐤀𐤁 Phoenician', 'rtl'],
      ['日本語', 'ltr'],
    ]) {
      for (const mark of ['', '- ', '1. ', '# ', '> ']) {
        expect(directionOf(mark + text), mark + text).toBe(direction);
      }
    }
    directionOf('* '.repeat(16_000)); // The first mark starts the list, and the others are pairs.
    expect(container.querySelectorAll('em').length).toBe(7_999);
  }, 30_000);

  it('M11: the content of a template goes away when its root is hidden, and comes back', () => {
    const { r, data, redraw } = mountDocument(
      { root: { type: 'secret-card', props: { show: { $bind: '/server/show' } } } },
      {
        data: { server: { show: true } },
        components: { 'secret-card': [1] },
        templates: {
          'secret-card@1': {
            roots: { card: 'card' },
            nodes: {
              card: { type: 'card', when: { value: { $bind: '/props/show' } }, children: ['text'] },
              text: { type: 'text', props: { text: 'Salary 90000' } },
            },
          },
        },
      },
    );
    const text = () => find(r, '.as-surface-root').textContent;
    expect(text()).toBe('Salary 90000');
    data.server = { show: false };
    redraw();
    expect(text()).toBe('');
    data.server = { show: true };
    redraw();
    expect(text()).toBe('Salary 90000');
    r.destroy();
  });

  describe('M12: the wait after a swap', () => {
    const Button = (type: string) => node('x', 'button', { label: type }, { on: { press: [{ type }] } });
    const mount = (tree: Resolved | null) => {
      const sent: string[] = [];
      const r = mountSurface(document.body, tree, { surfaceId: 's', onAction: ({ type }) => sent.push(type) });
      return { r, sent };
    };

    it.each([1, 2, 5])('survives %i draws without the control', async (absent) => {
      const { r, sent } = mount(Button('approve'));
      for (let i = 0; i < absent; i++) r.update(null);
      r.update(Button('delete'));
      await wait(20);
      tap(find(r, 'button'));
      expect(sent).toEqual([]);
      await wait(300);
      tap(find(r, 'button'));
      expect(sent).toEqual(['delete']);
      r.destroy();
    });

    it('starts again when a control comes back with another action in the middle of it', async () => {
      const { r, sent } = mount(Button('approve'));
      r.update(null);
      await wait(200);
      r.update(Button('delete'));
      await wait(200);
      tap(find(r, 'button'));
      expect(sent).toEqual([]);
      r.destroy();
    });

    it('holds when another kind of control takes the place', async () => {
      const card = node('x', 'card', {}, { on: { press: [{ type: 'approve' }] }, children: [node('t', 'text', { text: 'Approve' })] });
      const { r, sent } = mount(card);
      pointerDown(byKey(r, 'x'));
      r.update(Button('delete'));
      await wait(20);
      pointerUp(find(r, 'button'));
      tap(find(r, 'button'));
      expect(sent).toEqual([]);
      await wait(300);
      tap(find(r, 'button'));
      expect(sent).toEqual(['delete']);
      r.destroy();
    });

    it('does not hold a control that comes back with the same action', () => {
      const { r, sent } = mount(Button('approve'));
      r.update(null);
      r.update(Button('approve'));
      tap(find(r, 'button'));
      expect(sent).toEqual(['approve']);
      r.destroy();
    });
  });

  it('M13: a label belongs to its own field for any row id', () => {
    const ids = ['Иван', 'Олег', 'a.b', 'a_b', 'a b', 'a-b', 'a_2e_b', '日本', '😀', '😁', 'A', 'a'];
    const r = mountSurface(
      document.body,
      node('root', 'stack', {}, {
        children: ids.map((id) => node(`amount[rows:${id}]`, 'field', { value: id }, { name: `Amount of ${id}` })),
      }),
      base,
    );
    const labels = Array.from(r.element.querySelectorAll('label'));
    const fields = labels.map((label) => document.getElementById(label.htmlFor) as HTMLInputElement);
    expect(fields.map(({ value }) => value)).toEqual(ids);
    expect(new Set(fields).size).toBe(ids.length);
    r.destroy();

    // Two parts never run into each other: tab `b` of `a-1` and tab `1-b` of `a`.
    const Tabs = (key: string, id: string) =>
      node(key, 'tabs', { items: [{ id, label: id }], active: id }, { children: [node(`${key}-${id}`, 'text', { text: id })] });
    const other = mountSurface(document.body, node('root', 'stack', {}, { children: [Tabs('a-1', 'b'), Tabs('a', '1-b')] }), base);
    const domIds = Array.from(other.element.querySelectorAll('[id]'), (el) => el.id);
    expect(new Set(domIds).size).toBe(domIds.length);
    other.destroy();
  });

  describe('M14: a menu with no value', () => {
    const Menu = (value?: string[]) =>
      node('menu', 'select', { options: [{ id: 'delete', label: 'Delete' }, { id: 'keep', label: 'Keep' }], value, label: 'Action' }, {
        on: { change: sends('choose') },
      });

    for (const [name, value] of [['missing', undefined], ['empty', []], ['unknown', ['gone']]] as const) {
      it(`shows no choice when the value is ${name}, and the first option can be picked`, () => {
        const { r, events } = mountAndRecord(Menu(value as string[] | undefined));
        const select = find<HTMLSelectElement>(r, 'select');
        const shown = select.selectedOptions[0]!;
        expect(shown.textContent).toBe('Action');
        expect([shown.value, shown.disabled, shown.hidden]).toEqual(['', true, true]);
        select.value = 'delete';
        change(select);
        expect(events).toEqual([['menu', 'change', ['delete']]]);
        r.update(Menu(['delete']));
        expect(Array.from(select.options, (option) => option.value)).toEqual(['delete', 'keep']);
        expect(select.value).toBe('delete');
        r.update(Menu([]));
        expect(select.selectedOptions[0]!.textContent).toBe('Action');
        r.destroy();
      });
    }
  });

  describe('M15: the focus stays in the topmost dialog', () => {
    const Dialog = (key: string, children: Resolved[]) =>
      node(key, 'overlay', { kind: 'dialog', open: true }, {
        children: [node(`${key}-anchor`, 'button', { label: 'Open' }), ...children],
      });
    const press = (key: string, init: KeyboardEventInit = {}) =>
      keyDown(document.activeElement ?? document.body, key, init);

    it('Shift+Tab after a click on the text of a dialog', () => {
      const { r } = mountAndRecord(
        node('root', 'stack', {}, {
          children: [
            node('behind', 'button', { label: 'Behind' }),
            Dialog('d', [node('text', 'text', { text: 'Are you sure?' }), node('no', 'button', { label: 'No' }), node('yes', 'button', { label: 'Yes' })]),
          ],
        }),
      );
      find(r, '.as-overlay-panel').focus(); // The browser does this for a click on the text.
      expect(press('Tab', { shiftKey: true }).defaultPrevented).toBe(true);
      expect(focusedKey()).toBe('yes');
      expect(press('Tab').defaultPrevented).toBe(true);
      expect(focusedKey()).toBe('no');
      press('Tab', { shiftKey: true });
      expect(focusedKey()).toBe('yes');
      r.destroy();
    });

    it('Tab in a dialog with one button inside another dialog', () => {
      const { r } = mountAndRecord(
        Dialog('outer', [node('save', 'button', { label: 'Save' }), Dialog('inner', [node('ok', 'button', { label: 'OK' })])]),
      );
      expect(focusedKey()).toBe('ok');
      for (const shiftKey of [false, true]) {
        expect(press('Tab', { shiftKey }).defaultPrevented).toBe(true);
        expect(focusedKey()).toBe('ok');
      }
      r.destroy();
    });

    it('the arrow keys of a TV never reach a button behind the dialog', () => {
      const { r, events } = mountAndRecord(
        node('root', 'stack', {}, {
          children: [
            node('behind', 'button', { label: 'Behind' }, { on: { press: [{ type: 'behind' }] } }),
            Dialog('d', [node('no', 'button', { label: 'No' }), node('yes', 'button', { label: 'Yes' })]),
          ],
        }),
        { device: 'tv' },
      );
      const visited = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].map((key) => {
        press(key);
        return focusedKey();
      });
      expect(visited).toEqual(['yes', 'no', 'yes', 'no', 'yes', 'no', 'yes']);
      expect(find(r, '.as-surface-root').hasAttribute('inert')).toBe(true);
      expect(events).toEqual([]);
      r.destroy();
    });
  });

  describe('M16: a new order keeps the focus', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const field = (id: string) => node(`field-${id}`, 'field', { value: '' }, { name: id });
    const columns = [{ id: 'name', label: 'Name' }, { id: 'note', label: 'Note' }];
    const shapes: Record<string, { tree: (order: string[]) => Resolved; target: (id: string) => string }> = {
      tabs: {
        tree: (order) => node('t', 'tabs', { items: order.map((id) => ({ id, label: id })), active: 'a' }),
        target: (id) => `[data-as-tab-id="${id}"]`,
      },
      segments: {
        tree: (order) => node('s', 'select', { view: 'segments', options: order.map((id) => ({ id, label: id })), value: ['a'] }),
        target: (id) => `[data-as-option-id="${id}"]`,
      },
      'table rows': {
        tree: (order) => node('t', 'table', { columns, rows: order.map((id) => ({ id, cells: { name: id } })) }, { on: { press: sends('open') } }),
        target: (id) => `tr[data-as-row-id="${id}"] th`,
      },
      'fields in table rows': {
        tree: (order) =>
          node('t', 'table', { columns }, {
            children: order.map((id, at) => node(`row-${id}`, 'stack', {}, { row: { id, at }, children: [node(`name-${id}`, 'text', { text: id }), field(id)] })),
          }),
        target: (id) => `[data-as-key="field-${id}"] input`,
      },
      'image marks': {
        tree: (order) =>
          node('i', 'image', { asset: picture, alt: 'A', marks: order.map((id) => ({ id, label: id, selected: id === order[0], place: { kind: 'whole' } })) }),
        target: (id) => `[data-as-mark-id="${id}"]`,
      },
      'rows of a list': {
        tree: (order) => node('l', 'list', {}, { children: order.map((id, at) => ({ ...field(id), row: { id, at } })) }),
        target: (id) => `[data-as-key="field-${id}"] input`,
      },
    };

    for (const [name, { tree, target }] of Object.entries(shapes)) {
      it(`${name}: every order, with the focus on every item`, () => {
        const { r } = mountAndRecord(tree(ids));
        const blurred = vi.fn();
        for (const id of ids) {
          const focused = find(r, target(id));
          focused.focus();
          focused.addEventListener('blur', blurred);
          for (const order of permutations(ids)) {
            r.update(tree(order));
            expect(find(r, target(id)), `${id} in ${order}`).toBe(focused);
            expect(document.activeElement, `${id} in ${order}`).toBe(focused);
            const all = Array.from(r.element.querySelectorAll(order.map(target).join()));
            expect(all).toEqual(order.map((other) => find(r, target(other))));
          }
          focused.removeEventListener('blur', blurred);
        }
        expect(blurred).not.toHaveBeenCalled();
        r.destroy();
      });
    }

    it('columns of a table with fields, also when another column becomes the first one', () => {
      const Table = (order: string[]) =>
        node('t', 'table', { columns: order.map((id) => ({ id, label: id })) }, {
          children: [node('row', 'stack', {}, { row: { id: 'r', at: 0 }, children: order.map(field) })],
        });
      const { r } = mountAndRecord(Table(ids));
      const focused = find<HTMLInputElement>(r, '[data-as-key="field-c"] input');
      focused.focus();
      input(focused, 'draft');
      for (const order of permutations(ids)) {
        r.update(Table(order));
        expect(find(r, '[data-as-key="field-c"] input')).toBe(focused);
        expect(document.activeElement, String(order)).toBe(focused);
        expect(focused.value).toBe('draft');
      }
      r.destroy();
    });
  });

  it('M17: a part of a video stops one time at its end, and plays again from its start', () => {
    const { r } = mountAndRecord(node('m', 'media', { kind: 'video', asset: 'https://img.example.org/a.mp4', range: { start: 1_000, end: 2_000 } }));
    const video = find<HTMLVideoElement>(r, 'video');
    let time = 1;
    const seeks: number[] = [];
    // A browser stops at the frame beside the wanted time, and each seek sends `timeupdate` again.
    Object.defineProperty(video, 'currentTime', {
      get: () => time,
      set: (to: number) => {
        seeks.push(to);
        time = to + 0.004;
        setTimeout(() => video.dispatchEvent(new Event('timeupdate')), 1);
      },
    });
    const pause = vi.spyOn(video, 'pause').mockImplementation(() => {});
    time = 2.03;
    video.dispatchEvent(new Event('timeupdate'));
    vi.advanceTimersByTime(2_500);
    expect(seeks).toEqual([2]);
    expect(pause).toHaveBeenCalledTimes(1);
    video.dispatchEvent(new Event('play'));
    expect(seeks).toEqual([2, 1]);
    r.destroy();
  });

  it('M18: a sparkline shows a single spike at any place in a long series', () => {
    for (const at of [0, 1, 2_503, 4_997, 4_999]) {
      for (const spike of [1_000, -1_000]) {
        const values = Array.from({ length: 5_000 }, (_, i) => (i === at ? spike : 10));
        const { r } = mountAndRecord(node('s', 'sparkline', { values }));
        const points = find(r, 'polyline').getAttribute('points')!.split(' ').map((point) => point.split(',').map(Number));
        expect(points.length).toBeLessThanOrEqual(600);
        const heights = points.map(([, y]) => y!);
        expect(Math.max(...heights) - Math.min(...heights)).toBe(16);
        const peak = points.find(([, y]) => y === (spike > 0 ? 4 : 20))!;
        expect(Math.abs(peak[0]! - (at / 4_999) * 100)).toBeLessThan(0.1);
        r.destroy();
      }
    }
  });

  it('M19: a text from the messages shows in badges, cells, units, code and names', () => {
    const { r } = mountDocument(
      {
        root: { type: 'stack', children: ['badge', 'table', 'progress', 'slider', 'code', 'avatar'] },
        badge: { type: 'badge', props: { value: { $msg: 'state.new', args: { count: 3 } } } },
        table: { type: 'table', props: { columns: [{ id: 'a/b', label: 'A' }, { id: 'n', label: 'N' }], rows: [{ id: 'r', cells: { 'a/b': { $msg: 'cell' }, n: 0 } }] } },
        progress: { type: 'progress', props: { done: 1, total: 2, unit: { $msg: 'unit' } } },
        slider: { type: 'slider', props: { value: 4, min: 0, max: 9, unit: { $msg: 'unit' } } },
        code: { type: 'code', props: { text: { $msg: 'cell' } } },
        avatar: { type: 'avatar', props: { actor: { kind: 'human', name: { $msg: 'cell' } } } },
      },
      { renderer: { messages: { 'state.new': '{count} new', cell: 'Translated', unit: 'files' } } },
    );
    const text = (selector: string) => find(r, selector).textContent;
    expect(text('.as-badge-text')).toBe('3 new');
    expect(Array.from(r.element.querySelectorAll('tbody th, tbody td'), (cell) => cell.textContent)).toEqual(['Translated', '0']);
    expect(text('.as-progress-label')).toBe('1 of 2 files');
    expect(text('.as-slider-value')).toBe('4 files');
    expect(text('.as-code-content')).toBe('Translated');
    expect(text('.as-avatar-name')).toBe('Translated');
    r.destroy();
  });

  describe('M20: every part of the contract works, or the host hears that it does not', () => {
    it('an image to press, with the pointer and with the keyboard', () => {
      const { r, events } = mountAndRecord(
        node('i', 'image', { asset: picture, alt: 'Plan', marks: [{ id: 'm', label: '1', place: { kind: 'whole' } }] }, {
          on: { press: [{ type: 'open' }], mark: sends('mark') },
        }),
      );
      const button = find(r, '[role="button"]');
      expect([button.getAttribute('tabindex'), button.getAttribute('aria-label')]).toEqual(['0', 'Plan']);
      tap(find(r, 'img'));
      keyDown(button, 'Enter');
      const mark = find(r, '.as-image-mark');
      expect(button.contains(mark)).toBe(false); // A screen reader does not find a button in a button.
      tap(mark);
      expect(events).toEqual([['i', 'press', null], ['i', 'press', null], ['i', 'mark', 'm']]);
      r.destroy();
    });

    it('a combobox: the arrow keys move, Enter picks and Escape cancels', () => {
      const { r, events } = mountAndRecord(
        node('box', 'group', { combobox: true }, {
          on: { cancel: [{ set: [{ path: '/open', value: false }] }] },
          children: [
            node('search', 'field', { value: '' }, { name: 'Search', on: { submit: sends('search') } }),
            node('list', 'list', { role: 'options', selection: 'one' }, {
              on: { select: sends('pick') },
              children: ['a', 'b', 'c'].map((id, at) => node(id, 'text', { text: id }, { row: { id, at } })),
            }),
          ],
        }),
      );
      const field = find<HTMLInputElement>(r, 'input');
      field.focus();
      expect([field.getAttribute('role'), field.getAttribute('aria-expanded')]).toEqual(['combobox', 'true']);
      const active = () => document.getElementById(field.getAttribute('aria-activedescendant') ?? '')?.textContent;
      const visited = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp'].map((key) => {
        keyDown(field, key);
        return active();
      });
      expect(visited).toEqual(['a', 'b', 'c', 'a', 'c']);
      expect(document.activeElement).toBe(field);
      keyDown(field, 'Enter');
      keyDown(field, 'Enter', { repeat: true });
      keyDown(field, 'Escape');
      expect(events).toEqual([['list', 'select', ['c']], ['box', 'cancel', null]]);
      r.destroy();
    });

    it('a text and a Markdown text tell what the person selected, in code points', async () => {
      const on = { select: sends('quote') };
      const { r, events } = mountAndRecord(
        node('root', 'stack', {}, {
          children: [node('text', 'text', { text: '😀 hello world' }, { on }), node('md', 'markdown', { text: 'some **bold** text' }, { on })],
        }),
      );
      const select = async (from: [Node, number], to: [Node, number]) => {
        const range = document.createRange();
        range.setStart(...from);
        range.setEnd(...to);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        await wait(200);
      };
      const text = byKey(r, 'text').firstChild!;
      pointerDown(byKey(r, 'text'));
      await select([text, 3], [text, 6]); // The pointer rests here, but it is still down.
      await select([text, 3], [text, 8]);
      expect(events).toEqual([]);
      pointerUp(byKey(r, 'text'));
      await wait(200);
      const paragraph = find(r, '.as-markdown p');
      await select([paragraph.firstChild!, 5], [paragraph.lastChild!, 5]);
      expect(events).toEqual([
        ['text', 'select', { text: 'hello', start: 2, end: 7 }],
        ['md', 'select', { text: 'bold text', start: 5, end: 14 }],
      ]);
      r.destroy();
    });

    const branch = (id: string, open: boolean, children: Resolved[], inner: 'tree' | 'stack') =>
      node(id, 'disclosure', { open, expandable: children.length > 0 }, {
        row: { id, at: 0 },
        on: { change: [{ set: [{ path: `/open/${id}`, value: true }] }] },
        children: [node(`${id}-name`, 'text', { text: id }), node(`${id}-rows`, inner === 'tree' ? 'list' : 'stack', inner === 'tree' ? { role: 'tree' } : {}, { children })],
      });

    for (const inner of ['tree', 'stack'] as const) {
      it(`a tree with rows on three levels in a ${inner}: levels and arrow keys`, () => {
        const { r } = mountAndRecord(
          node('tree', 'list', { role: 'tree' }, {
            children: [branch('src', true, [branch('web', true, [branch('dom', false, [], inner)], inner), branch('core', false, [branch('model', false, [], inner)], inner)], inner), branch('test', false, [], inner)],
          }),
        );
        const rows = ['src', 'web', 'dom', 'core', 'model', 'test'].map((id) => byKey(r, id));
        expect(rows.map((row) => [row.getAttribute('role'), row.getAttribute('aria-level'), row.getAttribute('aria-expanded')])).toEqual([
          ['treeitem', '1', 'true'], ['treeitem', '2', 'true'], ['treeitem', '3', null],
          ['treeitem', '2', 'false'], ['treeitem', '3', null], ['treeitem', '1', null],
        ]);
        expect(rows.filter((row) => row.getAttribute('tabindex') === '0')).toEqual([rows[0]]);
        rows[0]!.focus();
        const go = (...keys: string[]) => keys.map((key) => {
          keyDown(document.activeElement!, key);
          return document.activeElement!.getAttribute('data-as-key');
        });
        expect(go('ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp')).toEqual(['web', 'dom', 'core', 'test', 'src', 'test', 'core']);
        // Right opens a row and then goes into it. Left goes out of it and then closes it.
        expect(go('ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'End', 'Home', 'm')).toEqual(['core', 'model', 'core', 'core', 'src', 'test', 'src', 'src']);
        expect(byKey(r, 'core').getAttribute('aria-expanded')).toBe('false');
        r.destroy();
      });
    }

    it('the focus goes into a menu that opens, and back to its button', () => {
      const Menu = (open: boolean) =>
        node('menu', 'overlay', { kind: 'menu', open }, {
          on: { close: [{ set: [{ path: '/open', value: false }] }] },
          children: [
            node('more', 'button', { label: 'More' }),
            node('items', 'list', { role: 'menu' }, { children: ['copy', 'move'].map((id) => node(id, 'button', { label: id })) }),
          ],
        });
      const { r, events } = mountAndRecord(Menu(false));
      byKey(r, 'more').focus();
      r.update(Menu(true));
      expect(focusedKey()).toBe('copy');
      keyDown(document.activeElement!, 'ArrowDown');
      expect(focusedKey()).toBe('move');
      keyDown(document.activeElement!, 'Escape');
      expect(events).toEqual([['menu', 'close', null]]);
      r.update(Menu(false));
      expect(focusedKey()).toBe('more');
      r.destroy();
    });

    it('a diff marks its lines and the changed words, and keeps its exact text', () => {
      const text = '--- a/x\n+++ b/x\n@@ -1,3 +1,2 @@\n-const limit = 10;\n+const limit = 20;\n same\n--- not a file';
      const { r } = mountAndRecord(node('c', 'code', { text, language: 'diff', lines: 3 }));
      const lines = Array.from(r.element.querySelectorAll('.as-diff-line'));
      expect(lines.map((line) => line.getAttribute('data-as-diff'))).toEqual(['header', 'header', 'header', 'removed', 'added', 'same', 'removed']);
      expect(Array.from(r.element.querySelectorAll('.as-diff-word'), (word) => word.textContent)).toEqual(['10', '20']);
      expect(lines[4]!.getAttribute('aria-label')).toBe('Added line');
      expect(find(r, 'code').textContent).toBe(text);
      expect(find(r, 'pre').getAttribute('data-as-lines')).toBe('3');
      r.destroy();
    });

    it('shows attention, activity and the descriptions of options', () => {
      const { r, reports } = mountAndRecord(
        node('root', 'stack', {}, {
          children: [
            node('status', 'status', { kind: 'activity', value: 'working', attention: 'input' }),
            node('calm', 'status', { kind: 'activity', value: 'working', attention: 'none' }),
            node('actor', 'avatar', { actor: { kind: 'agent', name: 'Ada' }, activity: 'working' }),
            node('cards', 'select', { view: 'cards', options: [{ id: 'pro', label: 'Pro', description: 'Costs 500 per run', icon: 'cost' }] }),
            node('menu', 'select', { options: [{ id: 'pro', label: 'Pro', description: 'Costs 500 per run' }], value: ['pro'] }),
          ],
        }),
      );
      const visible = (key: string, part: string) => {
        const el = find(r, `[data-as-key="${key}"] ${part}`);
        return el.hidden ? null : el.textContent;
      };
      expect(visible('status', '.as-status-attention')).toMatch(/input/i);
      expect(byKey(r, 'status').getAttribute('aria-label')).toMatch(/working.*input/i);
      expect(visible('calm', '.as-status-attention')).toBeNull();
      expect(visible('actor', '.as-avatar-activity')).toMatch(/working/i);
      expect(visible('cards', '.as-select-option-description')).toBe('Costs 500 per run');
      expect(r.element.querySelector('[data-as-key="cards"] svg')).not.toBeNull();
      expect(find(r, 'option').textContent).toBe('Pro: Costs 500 per run');
      expect(reports).toEqual([]);
      r.destroy();
    });

    it('a row with `expandable: false` does not open', () => {
      const { r, events } = mountAndRecord(
        node('d', 'disclosure', { expandable: false, open: true }, {
          on: { change: sends('toggle') },
          children: [node('head', 'text', { text: 'Head' }), node('rest', 'text', { text: 'Rest' })],
        }),
      );
      const summary = find(r, '.as-disclosure-summary');
      tap(summary);
      keyDown(summary, 'Enter');
      expect(events).toEqual([]);
      expect(['role', 'tabindex', 'aria-expanded'].map((name) => summary.getAttribute(name))).toEqual([null, null, null]);
      expect(find(r, '.as-disclosure-content').hidden).toBe(true);
      r.destroy();
    });

    it('reports one time what this renderer does not do yet', () => {
      const place = (kind: string) => ({ kind: 'region', shape: { kind } });
      const tree = node('root', 'stack', {}, {
        children: [
          node('list', 'list', { movable: true, dragGroup: 'work' }, { rows: 50, children: [node('row', 'text', { text: 'Row' })] }),
          node('button', 'button', { label: 'Attach', pick: { many: true } }, { first: true, on: { pick: sends('attach') } }),
          node('plain', 'button', { label: 'Plain' }, { children: [node('extra', 'text', { text: 'Extra' })] }),
          node('field', 'field', { value: '', rich: true, mentions: [{ id: 'a', kind: 'human', name: 'Ada' }] }, { name: 'Note' }),
          node('code', 'code', { text: 'ls', ansi: true, copyable: true }),
          node('menu', 'select', { options: [{ id: 'a', label: 'A', icon: 'add', asset: picture }], icon: 'add', iconOnly: true, value: ['a'] }),
          node('image', 'image', { asset: picture, alt: 'A', region: { kind: 'polygon', points: [] }, marks: [
            { id: 'm1', label: '1', place: place('mask') },
            { id: 'm2', label: '2', place: { kind: 'element', elementId: 'x' } },
          ] }),
          node('table', 'table', { columns: [{ id: 'a', label: 'A' }] }, {
            children: [node('cells', 'stack', {}, { on: { press: sends('row') }, children: [node('cell', 'text', { text: 'A' })] })],
          }),
          node('card', 'card', {}, { on: { swipe: sends('swipe') }, writes: [{ at: '/tone', write: 'saving' }] }),
        ],
      });
      const { r, reports } = mountAndRecord(tree);
      r.update(tree);
      expect(reports.map((report) => report.replace('unsupported_feature:', '')).sort()).toEqual([
        'button.children', 'button.on.pick', 'button.pick', 'card.on.swipe', 'code.ansi', 'code.copyable',
        'field.mentions', 'field.rich', 'image.mark.place.element', 'image.mark.place.shape.mask', 'image.region.polygon',
        'list.dragGroup', 'list.movable.pointer', 'list.window', 'node.first', 'node.writes',
        'select.icon', 'select.iconOnly', 'select.options.asset', 'select.options.icon', 'table.row.on',
      ]);
      r.destroy();
    });
  });

  it('M21: an asset id with a colon goes to the host, and only a safe web address comes back', () => {
    const asked: string[] = [];
    const answers: Record<string, string> = {
      'asset:screen-1': picture,
      'media:clip/2': 'https://cdn.example.org/clip.mp4',
      'asset:script': 'javascript:alert(1)',
      'asset:inline': 'data:image/png;base64,AAAA',
      'asset:relative': '/private/a.png',
    };
    const policy = {
      resolveAssetUrl: (id: string) => {
        asked.push(id);
        return answers[id];
      },
    };
    expect(Object.keys(answers).map((id) => resolveSafeMediaUrl(id, policy))).toEqual([picture, 'https://cdn.example.org/clip.mp4', null, null, null]);
    expect(asked).toEqual(Object.keys(answers));
    for (const active of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'blob:https://a.example/1', 'file:///etc/passwd']) {
      expect(resolveSafeMediaUrl(active, { resolveAssetUrl: () => picture }), active).toBeNull();
    }
    expect(resolveSafeMediaUrl('asset:screen-1', images)).toBeNull();

    const { r } = mountAndRecord(node('i', 'image', { asset: 'asset:screen-1', alt: 'Screen' }), { imagePolicy: policy });
    expect(find(r, 'img').getAttribute('src')).toBe(picture);
    r.destroy();
  });

  it('M22: a press during a React transition goes to the callback of the surface on the screen', async () => {
    vi.useRealTimers();
    const sent: string[] = [];
    const never = new Promise<void>(() => {});
    let open: (thread: string) => void = () => {};
    const Loader = ({ thread }: { thread: string }): null => {
      if (thread === 'B') use(never);
      return null;
    };
    const App = (): ReactElement => {
      const [thread, setThread] = useState('A');
      open = setThread;
      return createElement(
        Suspense,
        { fallback: null },
        createElement(SurfaceRenderer, {
          surfaceId: 'panel',
          tree: node('b', 'button', { label: `Approve ${thread}` }, { on: { press: [{ type: 'approve' }] } }),
          onAction: ({ type }) => sent.push(`${thread}:${type}`),
        }),
        createElement(Loader, { thread }),
      );
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await act(async () => startTransition(() => open('B')));
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('Approve A');
    tap(button);
    expect(sent).toEqual(['A:approve']);
    await act(async () => root.unmount());
  });
});
