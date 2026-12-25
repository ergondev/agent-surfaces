// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountSurface } from '../src/web/index.js';
import {
  byKey,
  change,
  find,
  focusedKey,
  input,
  keyDown,
  mountDocument,
  node,
  pointerDown,
  pointerUp,
  pressEnter,
  sends,
  tap,
  typeText,
  useTestClock,
  wait,
} from './web-helpers.js';

const css = readFileSync(
  resolvePath(dirname(fileURLToPath(import.meta.url)), '../src/web/primitives.css'),
  'utf8',
);
const base = { surfaceId: 's', actionSwapCooldownMs: 0 };

/** A message box with a draft in the local state. `submit` and the button send the draft. */
const composer = {
  root: { type: 'stack', children: ['draft', 'send'] },
  draft: {
    type: 'field',
    name: 'Message',
    props: { value: { $bind: '/local/draft', else: '' } },
    on: {
      change: { set: { '/local/draft': { $event: '/value' } } },
      submit: [
        { type: 'send', payload: { text: { $bind: '/local/draft', else: '' } } },
        { set: { '/local/draft': '' } },
      ],
    },
  },
  send: {
    type: 'button',
    props: { label: 'Send' },
    on: {
      press: [
        { type: 'send', payload: { text: { $bind: '/local/draft', else: '' } } },
        { set: { '/local/draft': '' } },
      ],
    },
  },
};

beforeEach(useTestClock);
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('PR #12 round 3: High findings', () => {
  describe('H1: typed text and slider values reach the host', () => {
    for (const pause of [20, 40, 80]) {
      for (const answerAfter of [undefined, 10]) {
        it(`sends the whole draft with Enter at ${pause} ms per key, host answers ${answerAfter ? `after ${answerAfter} ms` : 'at once'}`, async () => {
          const { r, sent, diagnostics } = mountDocument(composer, { actions: ['send'], answerAfter });
          const field = find<HTMLInputElement>(r, 'input');
          field.focus();
          await typeText(field, 'Ship it on Friday', pause);
          keyDown(field, 'Enter');
          expect(sent).toEqual([{ type: 'send', payload: { text: 'Ship it on Friday' } }]);
          expect(diagnostics).toEqual([]);
          r.destroy();
        });
      }
    }

    it('sends the whole draft with the button right after the last key', async () => {
      const { r, sent } = mountDocument(composer, { actions: ['send'] });
      const field = find<HTMLInputElement>(r, 'input');
      field.focus();
      await typeText(field, 'Looks good', 40);
      tap(byKey(r, 'send'));
      expect(sent).toEqual([{ type: 'send', payload: { text: 'Looks good' } }]);
      r.destroy();
    });

    describe('when the host draws the last keys after the press', () => {
      /** Type a text in 340 ms and stay `answerAfter` ms ahead of the host. */
      const typeAhead = async (answerAfter: number) => {
        const host = mountDocument(composer, { actions: ['send'], answerAfter });
        const field = find<HTMLInputElement>(host.r, 'input');
        field.focus();
        await typeText(field, 'Ship it on Frida', 20);
        await typeText(field, 'y', 0);
        return { ...host, field };
      };
      const whole = [{ type: 'send', payload: { text: 'Ship it on Friday' } }];

      for (const answerAfter of [30, 100, 400]) {
        it(`Enter, two times, and the answers come after ${answerAfter} ms`, async () => {
          const { r, sent, field, data } = await typeAhead(answerAfter);
          keyDown(field, 'Enter');
          keyDown(field, 'Enter');
          // A draw of an older key showed where the action holds the draft. With no such draw, the
          // press waits for the first one.
          expect(sent).toEqual(answerAfter < 340 ? whole : []);
          await wait(answerAfter);
          expect(sent).toEqual(whole);
          expect(field.value).toBe('');
          await wait(1_000);
          expect(sent).toEqual(whole);
          expect([field.value, data.local]).toEqual(['', { draft: '' }]);
          r.destroy();
        });

        it(`the button, and the answers come after ${answerAfter} ms`, async () => {
          const { r, sent, field } = await typeAhead(answerAfter);
          tap(byKey(r, 'send'));
          await wait(1_000);
          expect(sent).toEqual(whole);
          expect(field.value).toBe('');
          r.destroy();
        });
      }

      it('sends nothing when the person types on before the first answer, and says so', async () => {
        const { r, sent, field, diagnostics } = await typeAhead(400);
        keyDown(field, 'Enter');
        await typeText(field, '!', 1_000);
        expect(sent).toEqual([]);
        expect(field.value).toBe('Ship it on Friday!');
        expect(diagnostics.map(({ code }) => code)).toEqual(['action_swapped']);
        keyDown(field, 'Enter');
        expect(sent).toEqual([{ type: 'send', payload: { text: 'Ship it on Friday!' } }]);
        r.destroy();
      });

      it('goes on when the person types in a field that the press does not send', async () => {
        const nodes = {
          ...composer,
          root: { type: 'stack', children: ['draft', 'send', 'search'] },
          search: {
            type: 'field',
            name: 'Search',
            props: { value: { $bind: '/local/search', else: '' } },
            on: { change: { set: { '/local/search': { $event: '/value' } } } },
          },
        };
        const { r, sent } = mountDocument(nodes, { actions: ['send'], answerAfter: 100 });
        await typeText(find<HTMLInputElement>(r, 'input'), 'hello', 0);
        tap(byKey(r, 'send'));
        await typeText(find<HTMLInputElement>(r, '[data-as-key="search"] input'), 'x', 500);
        expect(sent).toEqual([{ type: 'send', payload: { text: 'hello' } }]);
        r.destroy();
      });

      it('sends nothing when another action or a lock comes with the last keys', async () => {
        for (const change of [{ locked: true, reason: 'The agent works.' }, { action: 'delete' }, null]) {
          const Tree = (value: string, next: typeof change | undefined) =>
            node('root', 'stack', {}, {
              children: [
                node('f', 'field', { value }, {
                  name: 'Note',
                  on: { change: [{ set: [{ path: '/draft', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }] },
                }),
                ...(next === null
                  ? []
                  : [
                      node('b', 'button', { label: 'Go', ...(next && 'locked' in next ? next : {}) }, {
                        on: { press: [{ type: next && 'action' in next ? 'delete' : 'save', payload: { text: value } }] },
                      }),
                    ]),
              ],
            });
          const sent: string[] = [];
          const codes: string[] = [];
          const r = mountSurface(document.body, Tree('a', undefined), {
            surfaceId: 's',
            onAction: ({ type }) => sent.push(type),
            onDiagnostic: ({ code }) => codes.push(code),
          });
          input(find<HTMLInputElement>(r, 'input'), 'ab');
          tap(byKey(r, 'b'));
          r.update(Tree('ab', change));
          await wait(2_000);
          expect(sent).toEqual([]);
          expect(codes).toEqual(['action_swapped']);
          r.destroy();
        }
      });

      it('a host that does not draw in time gets no empty message, and the text stays', async () => {
        const { r, sent, field, diagnostics } = await typeAhead(60_000);
        keyDown(field, 'Enter');
        await wait(1_100);
        expect(sent).toEqual([]);
        expect(field.value).toBe('Ship it on Friday');
        expect(diagnostics.map(({ code }) => code)).toEqual(['press_problem']);
        r.destroy();
      });

      it('a press that takes no text away goes out also when the host never draws again', async () => {
        const nodes = { ...composer, send: { type: 'button', props: { label: 'Stop' }, on: { press: { type: 'stop', payload: { why: '' } } } } };
        const { r, sent } = mountDocument(nodes, { actions: ['send', 'stop'], answerAfter: 60_000 });
        await typeText(find<HTMLInputElement>(r, 'input'), 'hello', 20);
        tap(byKey(r, 'send'));
        await wait(1_100);
        expect(sent).toEqual([{ type: 'stop', payload: { why: '' } }]);
        r.destroy();
      });

      it('a surface that goes away takes its waiting press with it', async () => {
        const { r, sent, field } = await typeAhead(60_000);
        keyDown(field, 'Enter');
        r.destroy();
        await wait(5_000);
        expect(sent).toEqual([]);
      });

      it('sends the text of a host that refuses the last letter, after the time for its answer', async () => {
        const Field = () =>
          node('f', 'field', { value: 'abc' }, {
            name: 'Code',
            on: {
              change: [{ set: [{ path: '/code', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }],
              submit: [{ type: 'save', payload: { code: 'abc' } }],
            },
          });
        const sent: unknown[] = [];
        const r = mountSurface(document.body, Field(), { ...base, onAction: ({ payload }) => sent.push(payload) });
        const field = find<HTMLInputElement>(r, 'input');
        field.focus();
        input(field, 'abcd');
        r.update(Field()); // This code can have only three letters.
        keyDown(field, 'Enter');
        await wait(1_000);
        expect(sent).toEqual([{ code: 'abc' }]);
        r.destroy();
      });

      it('a slider commits its last value', async () => {
        const nodes = {
          root: {
            type: 'slider',
            name: 'Level',
            props: { value: { $bind: '/local/level', else: 10 }, min: 0, max: 100 },
            on: {
              change: { set: { '/local/level': { $event: '/value' } } },
              commit: { type: 'set_level', payload: { level: { $bind: '/local/level', else: 10 } } },
            },
          },
        };
        const { r, sent } = mountDocument(nodes, { actions: ['set_level'], answerAfter: 60 });
        const slider = find<HTMLInputElement>(r, 'input');
        pointerDown(slider);
        for (const value of ['20', '35', '60']) {
          input(slider, value);
          await wait(20);
        }
        change(slider);
        await wait(500);
        expect(sent).toEqual([{ type: 'set_level', payload: { level: 60 } }]);
        expect(slider.value).toBe('60');
        r.destroy();
      });
    });

    it('stores each key when the `change` action holds a copy of the draft', async () => {
      const nodes = {
        root: {
          type: 'field',
          name: 'Note',
          props: { value: { $bind: '/local/draft', else: '' } },
          on: {
            change: {
              set: {
                '/local/draft': { $event: '/value' },
                '/local/previous': { $bind: '/local/draft', else: '' },
              },
            },
          },
        },
      };
      const { r, data } = mountDocument(nodes);
      const field = find<HTMLInputElement>(r, 'input');
      field.focus();
      await typeText(field, 'every key counts', 80);
      expect(data.local).toEqual({ draft: 'every key counts', previous: 'every key count' });
      r.destroy();
    });

    for (const cooldown of [0, 250]) {
      it(`commits a slider value that \`change\` stored, with a wait of ${cooldown} ms`, () => {
        const nodes = {
          root: {
            type: 'slider',
            name: 'Level',
            props: { value: { $bind: '/local/level', else: 10 }, min: 0, max: 100 },
            on: {
              change: { set: { '/local/level': { $event: '/value' } } },
              commit: { type: 'set_level', payload: { level: { $bind: '/local/level', else: 10 } } },
            },
          },
        };
        const { r, sent, diagnostics } = mountDocument(nodes, {
          actions: ['set_level'],
          renderer: { actionSwapCooldownMs: cooldown },
        });
        const slider = find<HTMLInputElement>(r, 'input');
        pointerDown(slider);
        for (const value of ['20', '35', '60']) input(slider, value);
        change(slider);
        expect(sent).toEqual([{ type: 'set_level', payload: { level: 60 } }]);
        expect(diagnostics).toEqual([]);
        expect(slider.value).toBe('60');
        r.destroy();
      });
    }
  });

  describe('H2: a sent message leaves the box and goes out one time', () => {
    for (const answerAfter of [undefined, 60]) {
      it(`Enter two times sends once, host answers ${answerAfter ? `after ${answerAfter} ms` : 'at once'}`, async () => {
        const { r, sent, data } = mountDocument(composer, { actions: ['send'], answerAfter });
        const field = find<HTMLInputElement>(r, 'input');
        field.focus();
        await typeText(field, 'hello', 80);
        keyDown(field, 'Enter');
        expect(field.value).toBe('');
        keyDown(field, 'Enter');
        tap(byKey(r, 'send'));
        await wait(100);
        expect(sent).toEqual([{ type: 'send', payload: { text: 'hello' } }]);
        expect(field.value).toBe('');
        expect(document.activeElement).toBe(field);
        expect(data.local).toEqual({ draft: '' });

        // The next message starts with an empty box, and an old answer never writes over it.
        await typeText(field, 'next', 20);
        await wait(100);
        expect(field.value).toBe('next');
        expect(data.local).toEqual({ draft: 'next' });
        r.destroy();
      });
    }

    it('shows a new text of the host in the focused field, unless the person typed after it', () => {
      const Field = (value: string) => node('f', 'field', { value }, { name: 'Title' });
      const r = mountSurface(document.body, Field('one'), base);
      const field = find<HTMLInputElement>(r, 'input');
      field.focus();
      r.update(Field('two'));
      expect(field.value).toBe('two');
      input(field, 'two and more');
      r.update(Field('three'));
      expect(field.value).toBe('two and more');
      r.destroy();
    });

    it('puts a refused draft back into the box', async () => {
      const { r, data, redraw } = mountDocument(composer, { actions: ['send'] });
      const field = find<HTMLInputElement>(r, 'input');
      field.focus();
      await typeText(field, 'hello', 40);
      keyDown(field, 'Enter');
      expect(field.value).toBe('');
      data.local = { draft: 'hello' }; // The host refused the message (rule 6).
      redraw();
      expect(field.value).toBe('hello');
      r.destroy();
    });
  });

  describe('H3: a table press reaches the row and the column under the pointer', () => {
    it('a table with no action inside a cell never presses the outer row', () => {
      const sent: unknown[] = [];
      const inner = node('inner', 'table', {
        columns: [{ id: 'c', label: 'C' }, { id: 'd', label: 'D' }],
        rows: [{ id: 'invoice-77', cells: { c: 'Invoice', d: '€20' } }],
      });
      const tree = node(
        'outer',
        'table',
        { columns: [{ id: 'name', label: 'Name' }, { id: 'bills', label: 'Bills' }] },
        {
          on: { press: sends('delete_account') },
          children: [
            node('row', 'stack', {}, {
              row: { id: 'account-1', at: 0 },
              children: [node('name', 'text', { text: 'Ada' }), inner],
            }),
          ],
        },
      );
      const r = mountSurface(document.body, tree, {
        ...base,
        onAction: ({ type, payload }) => sent.push([type, payload]),
      });
      const cell = find(r, '[data-as-row-id="invoice-77"] td');
      tap(cell);
      keyDown(cell, 'Enter');
      expect(sent).toEqual([]);
      tap(byKey(r, 'name'));
      expect(sent).toEqual([['delete_account', { row: 'account-1', column: 'name' }]]);
      r.destroy();
    });

    it('sends nothing when the columns change places between the press and the release', () => {
      const sent: unknown[] = [];
      const codes: string[] = [];
      const Table = (columns: string[]) =>
        node(
          'table',
          'table',
          { columns: ['name', ...columns].map((id) => ({ id, label: id })) },
          {
            on: { press: sends('run') },
            children: [
              node('row', 'stack', {}, {
                row: { id: 'r1', at: 0 },
                children: ['name', ...columns].map((id) => node(`cell-${id}`, 'text', { text: id })),
              }),
            ],
          },
        );
      const r = mountSurface(document.body, Table(['keep', 'delete']), {
        ...base,
        onAction: ({ payload }) => sent.push(payload),
        onDiagnostic: ({ code }) => codes.push(code),
      });
      const cellAt = (index: number) => find(r, 'tbody tr').children[index]!;
      pointerDown(cellAt(1));
      r.update(Table(['delete', 'keep']));
      pointerUp(cellAt(1));
      expect(sent).toEqual([]);
      expect(codes).toEqual(['action_swapped']);
      r.destroy();
    });

    it('sorts nothing when another heading moves under the pointer', () => {
      const sent: unknown[] = [];
      const Table = (ids: string[]) =>
        node('t', 'table', { columns: ids.map((id) => ({ id, label: id, sortable: true })), rows: [] }, { on: { sort: sends('sort') } });
      const r = mountSurface(document.body, Table(['a', 'b']), { ...base, onAction: ({ payload }) => sent.push(payload) });
      const headAt = (index: number) => find(r, 'thead tr').children[index]!;
      pointerDown(headAt(0));
      r.update(Table(['b', 'a']));
      pointerUp(headAt(0));
      expect(sent).toEqual([]);
      tap(headAt(0));
      expect(sent).toEqual([{ column: 'b', direction: 'up' }]);
      r.destroy();
    });

    it('sends nothing when another row moves under the pointer', () => {
      const sent: unknown[] = [];
      const Table = (ids: string[]) =>
        node(
          'table',
          'table',
          { columns: [{ id: 'name', label: 'Name' }], rows: ids.map((id) => ({ id, cells: { name: id } })) },
          { on: { press: sends('open') } },
        );
      const r = mountSurface(document.body, Table(['a', 'b']), {
        ...base,
        onAction: ({ payload }) => sent.push(payload),
      });
      const cellOfRow = (index: number) => find(r, 'tbody').children[index]!.children[0]!;
      pointerDown(cellOfRow(0));
      r.update(Table(['b', 'a']));
      pointerUp(cellOfRow(0));
      expect(sent).toEqual([]);
      r.destroy();
    });
  });

  describe('H4: a held Enter key sends one action', () => {
    it('does not repeat a button, and does not send the action that took its place', () => {
      const sent: string[] = [];
      const Button = (type: string) =>
        node('b', 'button', { label: type }, { on: { press: [{ type }] } });
      const r = mountSurface(document.body, Button('approve'), {
        ...base,
        onAction: ({ type }) => sent.push(type),
      });
      const button = find<HTMLButtonElement>(r, 'button');
      pressEnter(button);
      for (let i = 0; i < 5; i++) pressEnter(button, { repeat: true });
      r.update(Button('delete'));
      for (let i = 0; i < 5; i++) pressEnter(button, { repeat: true });
      expect(sent).toEqual(['approve']);
      r.destroy();
    });

    it('a held Space key does not press a button again, and it still types in a field', () => {
      const tree = node('root', 'stack', {}, {
        children: [
          node('b', 'button', { label: 'Pay' }, { on: { press: [{ type: 'pay' }] } }),
          node('f', 'field', { value: '', multiline: true }, { name: 'Note' }),
        ],
      });
      const r = mountSurface(document.body, tree, base);
      const repeat = (el: Element) => keyDown(el, ' ', { repeat: true }).defaultPrevented;
      expect(keyDown(byKey(r, 'b'), ' ').defaultPrevented).toBe(false);
      expect([repeat(byKey(r, 'b')), repeat(find(r, 'textarea'))]).toEqual([true, false]);
      r.destroy();
    });

    it('does not repeat a link, a tab, an option, an image mark or a copy button', () => {
      const opened: string[] = [];
      const copied: string[] = [];
      const sent: string[] = [];
      const tree = node('root', 'stack', {}, {
        children: [
          node('link', 'link', { label: 'Docs', href: 'https://docs.example.org/' }),
          node('tabs', 'tabs', { items: [{ id: 'a', label: 'A' }], active: 'a' }, { on: { change: [{ type: 'tab' }] } }),
          node('plan', 'select', { view: 'cards', options: [{ id: 'pro', label: 'Pro' }] }, { on: { change: [{ type: 'plan' }] } }),
          node(
            'picture',
            'image',
            { asset: 'https://img.example.org/a.png', alt: 'A', marks: [{ id: 'm', label: '1', place: { kind: 'region', shape: { kind: 'point', x: 0.5, y: 0.5 } } }] },
            { on: { mark: [{ type: 'mark' }] } },
          ),
          node('code', 'code', { text: 'ls', copyable: true }),
        ],
      });
      const r = mountSurface(document.body, tree, {
        ...base,
        imagePolicy: { allowedImageOrigins: ['https://img.example.org'] },
        onOpenLink: (href) => opened.push(href),
        onCopy: (text) => copied.push(text),
        onAction: ({ type }) => sent.push(type),
      });
      for (const selector of ['a', '[role="tab"]', '[role="radio"]', '.as-image-mark', '.as-code-copy']) {
        const control = find(r, selector);
        pressEnter(control);
        for (let i = 0; i < 3; i++) expect(pressEnter(control, { repeat: true }).defaultPrevented).toBe(true);
      }
      expect(opened).toEqual(['https://docs.example.org/']);
      expect(copied).toEqual(['ls']);
      expect(sent).toEqual(['tab', 'plan', 'mark']);
      r.destroy();
    });
  });

  describe('H5: a live update leaves the keyboard with the host', () => {
    const outside = () => {
      const composerOfHost = document.createElement('input');
      document.body.append(composerOfHost);
      return composerOfHost;
    };

    it('a new field with `focus` does not take the focus from an input of the host', () => {
      const hostInput = outside();
      const Tree = (withField: boolean) =>
        node('root', 'stack', {}, {
          children: withField ? [node('f', 'field', { value: '', focus: true }, { name: 'Reason' })] : [],
        });
      const r = mountSurface(document.body, Tree(false), base);
      hostInput.focus();
      r.update(Tree(true));
      expect(document.activeElement).toBe(hostInput);
      // It asked one time. It does not ask again when the person leaves the input of the host.
      hostInput.blur();
      r.update(Tree(true));
      expect(document.activeElement).toBe(document.body);
      r.destroy();
    });

    it('a new surface with an open dialog leaves the focus in a text field of the host', () => {
      const hostInput = outside();
      hostInput.focus();
      const children = [node('a', 'text', { text: 'Anchor' }), node('ok', 'button', { label: 'OK' })];
      const r = mountSurface(document.body, node('o', 'overlay', { kind: 'dialog', open: true }, { children }), base);
      expect(document.activeElement).toBe(hostInput);
      r.destroy();
    });

    it('a new surface takes the focus from a button of the host only for a dialog', () => {
      const opener = document.createElement('button');
      document.body.append(opener);
      const Field = node('f', 'field', { value: '', focus: true }, { name: 'Reason' });
      const Dialog = node('o', 'overlay', { kind: 'dialog', open: true }, {
        children: [node('a', 'text', { text: 'Anchor' }), Field],
      });
      for (const [tree, expected] of [[Field, null], [Dialog, 'f']] as const) {
        opener.focus();
        const r = mountSurface(document.body, tree, base);
        expect(focusedKey()).toBe(expected);
        r.destroy();
        expect(document.activeElement).toBe(opener);
      }
    });

    it('a dialog that the host opens or closes does not move the focus from an input of the host', () => {
      const opener = document.createElement('button');
      document.body.append(opener);
      const hostInput = outside();
      const Tree = (open: boolean) =>
        node('o', 'overlay', { kind: 'dialog', open }, {
          children: [node('a', 'text', { text: 'Anchor' }), node('ok', 'button', { label: 'OK' })],
        });
      opener.focus();
      const r = mountSurface(document.body, Tree(true), base);
      expect(focusedKey()).toBe('ok');
      hostInput.focus();
      r.update(Tree(false));
      expect(document.activeElement).toBe(hostInput);
      r.update(Tree(true));
      expect(document.activeElement).toBe(hostInput);
      r.destroy();
      expect(document.activeElement).toBe(hostInput);
    });
  });

  describe('H6: an overlay stays inside the frame of the surface', () => {
    it('draws each panel in a layer of the surface that can grow, and never over the page', () => {
      expect(css).not.toMatch(/position:\s*fixed/);
      const rule = (selector: string) =>
        css.slice(css.indexOf(`\n${selector} {`)).split('}')[0] ?? '';
      expect(rule('.as-surface')).toMatch(/isolation: isolate;[\s\S]*overflow: clip;/);
      expect(rule('.as-surface-root')).toContain('grid-area: 2 / 1;');
      expect(rule('.as-overlay-layer')).toContain('grid-area: 2 / 1;');
      expect(rule('.as-overlay-panel')).not.toContain('position:');

      for (const kind of ['dialog', 'menu', 'popover', 'hint']) {
        const tree = node('o', 'overlay', { kind, open: true }, {
          children: [node('a', 'text', { text: 'Anchor' }), node('t', 'text', { text: 'Content' })],
        });
        const r = mountSurface(document.body, tree, base);
        const panel = find(r, '.as-overlay-panel');
        expect(panel.hidden).toBe(false);
        expect(panel.parentElement!.className).toBe('as-overlay-layer');
        expect(panel.parentElement!.parentElement).toBe(r.element);
        // Only a dialog takes the content below it out of reach.
        expect(find(r, '.as-surface-root').hasAttribute('inert')).toBe(kind === 'dialog');
        r.destroy();
      }
    });
  });

  describe('H7: one press sends one action', () => {
    const mountAndRecord = (tree: ReturnType<typeof node>) => {
      const sent: unknown[] = [];
      const r = mountSurface(document.body, tree, {
        ...base,
        onAction: ({ type, payload }) => sent.push(payload == null ? type : [type, payload]),
      });
      return { r, sent };
    };

    for (const role of ['list', 'tree', 'menu', 'feed', 'options']) {
      it(`a row to select inside a card to press, role ${role}`, () => {
        const row = node('row', 'stack', {}, {
          row: { id: 'r1', at: 0 },
          children: [node('text', 'text', { text: 'Row' })],
        });
        const list = node('list', 'list', { role, selection: 'one', selected: [] }, {
          on: { select: sends('pick_row') },
          children: [row],
        });
        const { r, sent } = mountAndRecord(
          node('card', 'card', {}, { on: { press: [{ type: 'open_card' }] }, children: [list] }),
        );
        tap(byKey(r, 'text'));
        expect(sent.splice(0)).toEqual([['pick_row', ['r1']]]);
        keyDown(byKey(r, 'row'), 'Enter');
        expect(sent).toEqual([['pick_row', ['r1']]]);
        r.destroy();
      });
    }

    it('a file in a tree inside the row of a folder', () => {
      const file = node('file', 'text', { text: 'a.ts' }, { row: { id: 'src/a.ts', at: 0 } });
      const tree = (key: string, type: string, children: ReturnType<typeof node>[]) =>
        node(key, 'list', { role: 'tree', selection: 'one', selected: [] }, { on: { select: sends(type) }, children });
      const folder = node('folder', 'stack', {}, {
        row: { id: 'src', at: 0 },
        children: [node('name', 'text', { text: 'src' }), tree('inner', 'pick_file', [file])],
      });
      const { r, sent } = mountAndRecord(tree('outer', 'pick_folder', [folder]));
      tap(byKey(r, 'file'));
      expect(sent.splice(0)).toEqual([['pick_file', ['src/a.ts']]]);
      tap(byKey(r, 'name'));
      expect(sent).toEqual([['pick_folder', ['src']]]);
      r.destroy();
    });

    it('a file that lies directly in the open part of a folder', () => {
      const item = (id: string, children: ReturnType<typeof node>[]) =>
        node(id, 'disclosure', { open: true, expandable: children.length > 0 }, {
          row: { id, at: 0 },
          children: [node(`${id}-name`, 'text', { text: id }), node(`${id}-kids`, 'stack', {}, { children })],
        });
      const { r, sent } = mountAndRecord(
        node('tree', 'list', { role: 'tree', selection: 'one', selected: [] }, {
          on: { select: sends('pick') },
          children: [item('src', [item('a.ts', [])])],
        }),
      );
      tap(byKey(r, 'a.ts-name'));
      expect(sent).toEqual([['pick', ['a.ts']]]);
      r.destroy();
    });

    it('a text in an open dialog inside a card to press', () => {
      const dialog = node('dialog', 'overlay', { kind: 'dialog', open: true }, {
        children: [node('anchor', 'text', { text: 'Anchor' }), node('text', 'text', { text: 'Are you sure?' })],
      });
      const { r, sent } = mountAndRecord(
        node('card', 'card', {}, { on: { press: [{ type: 'archive_card' }] }, children: [dialog] }),
      );
      tap(byKey(r, 'text'));
      keyDown(find(r, '.as-overlay-panel'), 'Enter');
      expect(sent).toEqual([]);
      r.destroy();
    });
  });

  describe('H8: a refused pick is never a part of the next one', () => {
    const List = (type: string) =>
      node('list', 'list', { role: 'options', selection: 'many', selected: [] }, {
        on: { select: sends(type) },
        children: ['a', 'b', 'c'].map((id, at) => node(id, 'text', { text: id }, { row: { id, at } })),
      });

    it('after another action took the place of the first one', () => {
      const sent: unknown[] = [];
      const r = mountSurface(document.body, List('archive'), {
        ...base,
        onAction: ({ payload }) => sent.push(payload),
      });
      pointerDown(byKey(r, 'a'));
      r.update(List('delete'));
      pointerUp(byKey(r, 'a'));
      expect(sent).toEqual([]);
      tap(byKey(r, 'b'));
      expect(sent).toEqual([['b']]);
      tap(byKey(r, 'c'));
      expect(sent).toEqual([['b'], ['b', 'c']]);
      r.destroy();
    });

    it('after a press in the wait that follows a swap', async () => {
      const sent: unknown[] = [];
      const r = mountSurface(document.body, List('archive'), {
        surfaceId: 's',
        onAction: ({ payload }) => sent.push(payload),
      });
      r.update(List('delete'));
      await wait(20);
      tap(byKey(r, 'a'));
      await wait(300);
      tap(byKey(r, 'b'));
      expect(sent).toEqual([['b']]);
      r.destroy();
    });
  });
});
