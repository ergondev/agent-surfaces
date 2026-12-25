// @vitest-environment happy-dom
/** Where the focus goes in a draw, in an overlay and with the keyboard. */
import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Resolved } from '../src/runtime/surface.js';
import { mountSurface, type SurfaceWebRenderer, type WebRendererOptions } from '../src/web/index.js';
import {
  byKey,
  change,
  find,
  focusedKey,
  input,
  keyDown,
  mountDocument,
  node,
  sends,
  tap,
  useTestClock,
} from './web-helpers.js';

const css = readFileSync(
  resolvePath(dirname(fileURLToPath(import.meta.url)), '../src/web/primitives.css'),
  'utf8',
);

/** An action that only changes the local state. */
const local = [{ set: [{ path: '/local/x', value: true }] }];
const button = (key: string, props: Record<string, unknown> = {}, extras: Partial<Resolved> = {}) =>
  node(key, 'button', { label: key, ...props }, extras);
const text = (key: string, extras: Partial<Resolved> = {}) => node(key, 'text', { text: key }, extras);
const field = (key: string, props: Record<string, unknown> = {}, extras: Partial<Resolved> = {}) =>
  node(key, 'field', { value: '', ...props }, { name: key, ...extras });
const stack = (children: Resolved[], key = 'root') => node(key, 'stack', {}, { children });
const list = (key: string, props: Record<string, unknown>, children: Resolved[], on?: Resolved['on']) =>
  node(key, 'list', props, { children, ...(on && { on }) });
const overlay = (key: string, kind: string, open: boolean, children: Resolved[], on: object = { close: local }) =>
  node(key, 'overlay', { kind, open }, { children, on: on as NonNullable<Resolved['on']> });

const mount = (tree: Resolved, options: Partial<WebRendererOptions> = {}) => {
  const events: string[] = [];
  const r = mountSurface(document.body, tree, {
    surfaceId: 's',
    actionSwapCooldownMs: 0,
    onEvent: ({ nodeKey, eventName }) => events.push(`${nodeKey}:${eventName}`),
    ...options,
  });
  return { r, events };
};

/** Focus the control of a node like a person does. */
const focusOn = (r: SurfaceWebRenderer, key: string): HTMLElement => {
  const el = byKey(r, key);
  const control = el.querySelector<HTMLElement>('input, textarea, a') ?? el;
  control.focus();
  return control;
};
const press = (key: string, init: KeyboardEventInit = {}) =>
  keyDown(document.activeElement ?? document.body, key, init);
/** The keys of the elements that these key presses reach. */
const walk = (...keys: string[]) =>
  keys.map((key) => {
    press(key);
    return focusedKey();
  });

beforeEach(useTestClock);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  document.body.removeAttribute('style');
});

describe('PR #12 round 3: focus and keyboard', () => {
  describe('an overlay that opens in a live update', () => {
    it('leaves the keyboard in the field of a combobox, so no letter is lost', () => {
      const { r, data } = mountDocument({
        root: { type: 'group', name: 'Find', props: { combobox: true }, children: ['query', 'results'] },
        query: {
          type: 'field',
          name: 'Query',
          props: { value: { $bind: '/local/q', else: '' } },
          on: { change: { set: { '/local/q': { $event: '/value' }, '/local/open': true } } },
        },
        results: {
          type: 'overlay',
          props: { kind: 'popover', open: { $bind: '/local/open', else: false } },
          children: ['title', 'rows'],
        },
        title: { type: 'text', props: { text: 'Results' } },
        rows: { type: 'list', props: { role: 'options' }, children: ['r1', 'r2'] },
        r1: { type: 'button', props: { label: 'One' } },
        r2: { type: 'button', props: { label: 'Two' } },
      });
      const query = find<HTMLInputElement>(r, 'input');
      query.focus();
      for (const letter of 'abc') {
        expect(document.activeElement).toBe(query);
        input(query, query.value + letter);
      }
      expect(data.local).toMatchObject({ q: 'abc', open: true });
      expect(find(r, '.as-overlay-panel').hidden).toBe(false);
      r.destroy();
    });

    it('takes the focus from a button, but not from a field that the person types in', () => {
      const Tree = (open: boolean) =>
        stack([field('f'), button('b'), overlay('p', 'popover', open, [text('t'), button('inside')])]);
      const { r } = mount(Tree(false));
      for (const [from, to] of [['f', 'f'], ['b', 'inside']] as const) {
        focusOn(r, from);
        r.update(Tree(true));
        expect(focusedKey()).toBe(to);
        r.update(Tree(false));
        expect(focusedKey()).toBe(from);
      }
      r.destroy();
    });

    it('stays below an open dialog and out of reach when its place is behind the dialog', () => {
      const Tree = (open: boolean) =>
        stack([
          button('opener'),
          overlay('p', 'popover', open, [text('t'), button('inside')]),
          overlay('d', 'dialog', true, [text('dt'), field('f'), overlay('m', 'menu', open, [button('more'), button('item')])]),
        ]);
      const { r } = mount(Tree(false));
      focusOn(r, 'f');
      r.update(Tree(true));
      expect(focusedKey()).toBe('f');
      const panels = Object.fromEntries(
        Array.from(r.element.querySelectorAll<HTMLElement>('.as-overlay-panel'), (panel) => [
          panel.dataset.asOverlayKind,
          panel,
        ]),
      );
      const depth = (kind: string) => Number(panels[kind]!.style.zIndex);
      expect(depth('popover')).toBeLessThan(depth('dialog'));
      expect(depth('dialog')).toBeLessThan(depth('menu'));
      expect(panels.popover!.hasAttribute('inert')).toBe(true);
      expect(panels.menu!.hasAttribute('inert')).toBe(false);
      r.destroy();
    });
  });

  describe('the focus after something goes away', () => {
    for (const kind of ['menu', 'dialog']) {
      it(`goes to a field with \`focus\` that appears when a ${kind} closes`, () => {
        const Tree = (isRenaming: boolean) =>
          stack([
            overlay('o', kind, !isRenaming, [button('more'), button('rename')]),
            ...(isRenaming ? [field('name', { focus: true })] : []),
          ]);
        const { r } = mount(Tree(false));
        focusOn(r, 'rename');
        r.update(Tree(true));
        expect(focusedKey()).toBe('name');
        r.destroy();
      });
    }

    it('stays in the dialog when the step with the focused button is replaced', () => {
      const Step = (children: Resolved[]) => stack([overlay('d', 'dialog', true, [text('t'), ...children])]);
      const { r, events } = mount(Step([button('next')]));
      expect(focusedKey()).toBe('next');
      r.update(Step([button('back'), button('done')]));
      expect(focusedKey()).toBe('back');
      press('Escape');
      expect(events).toEqual(['d:close']);
      r.destroy();
    });

    it('goes back to the opener when a dialog and a menu inside it go away together', () => {
      const Tree = (isOpen: boolean, isMenuOpen: boolean) =>
        stack([
          button('open'),
          ...(isOpen ? [overlay('d', 'dialog', true, [text('t'), overlay('m', 'menu', isMenuOpen, [button('more'), button('item')])])] : []),
        ]);
      const { r } = mount(Tree(false, false));
      focusOn(r, 'open');
      r.update(Tree(true, false));
      r.update(Tree(true, true));
      expect(focusedKey()).toBe('item');
      r.update(Tree(false, false));
      expect(focusedKey()).toBe('open');
      r.destroy();

      const opener = document.createElement('button');
      document.body.append(opener);
      opener.focus();
      const other = mount(Tree(true, false)).r;
      other.update(Tree(true, true));
      expect(focusedKey()).toBe('item');
      other.destroy();
      expect(document.activeElement).toBe(opener);
    });

    it('goes back to the first opener when one dialog replaced another one', () => {
      const Tree = (dialogs: Resolved[]) => stack([button('open'), ...dialogs]);
      const Dialog = (key: string, inside: string) => overlay(key, 'dialog', true, [text(`${key}-t`), button(inside)]);
      const { r } = mount(Tree([]));
      focusOn(r, 'open');
      const seen = [[Dialog('d1', 'next')], [Dialog('d2', 'done')], []].map((dialogs) => {
        r.update(Tree(dialogs));
        return focusedKey();
      });
      expect(seen).toEqual(['next', 'done', 'open']);
      r.destroy();
    });
  });

  describe('the focus after one update that closes a panel and removes its content', () => {
    for (const kind of ['dialog', 'menu', 'popover']) {
      it(`goes back to the opener of a ${kind}`, () => {
        const Tree = (isOpen: boolean) =>
          stack([button('open'), overlay('o', kind, isOpen, [text('anchor'), ...(isOpen ? [button('ok')] : [])])]);
        const { r } = mount(Tree(false));
        focusOn(r, 'open');
        r.update(Tree(true));
        expect(focusedKey()).toBe('ok');
        r.update(Tree(false));
        expect(focusedKey()).toBe('open');
        r.destroy();
      });
    }

    it('goes back to the first opener after a row of dialogs', () => {
      const Step = (key: string, isOpen: boolean) =>
        overlay(key, 'dialog', isOpen, [text(`${key} text`), ...(isOpen ? [button(`${key} next`)] : [])]);
      const Tree = (step: number) => stack([button('open'), ...[1, 2, 3].map((at) => Step(`d${at}`, at === step))]);
      const { r } = mount(Tree(0));
      focusOn(r, 'open');
      const seen = [1, 2, 3, 0].map((step) => {
        r.update(Tree(step));
        return focusedKey();
      });
      expect(seen).toEqual(['d1 next', 'd2 next', 'd3 next', 'open']);
      r.destroy();
    });
  });

  for (const kind of ['dialog', 'popover']) {
    it(`a control in a ${kind} keeps the focus when a new element takes its place`, () => {
      const Tree = (multiline: boolean, columns: string[]) =>
        stack([
          overlay('o', kind, true, [
            text('anchor'),
            button('cancel'),
            field('note', { value: 'abc', multiline }),
            node('table', 'table', {
              columns: columns.map((id) => ({ id, label: id })),
              rows: [{ id: 'r', cells: { a: 'cell a', b: 'cell b' } }],
            }, { on: { press: sends('open') } }),
          ]),
        ]);
      const { r } = mount(Tree(false, ['a', 'b']));
      (focusOn(r, 'note') as HTMLInputElement).setSelectionRange(1, 1);
      r.update(Tree(true, ['a', 'b']));
      const area = find<HTMLTextAreaElement>(r, 'textarea');
      expect(document.activeElement).toBe(area);
      expect(area.selectionStart).toBe(1);

      find(r, 'tbody tr').querySelector<HTMLElement>(':scope > *')!.focus();
      expect(document.activeElement!.textContent).toBe('cell a');
      r.update(Tree(true, ['b', 'a']));
      expect(document.activeElement!.textContent).toBe('cell a');
      r.destroy();
    });
  }

  describe('a child that moves out of a list or out of tabs', () => {
    it('loses the marks of a row, so the Tab key and a press reach it again', () => {
      const rows = () => [button('one'), button('two')];
      const before = list('x', { role: 'menu', selection: 'one', selected: [] }, rows(), { select: sends('pick') });
      const { r, events } = mount(before);
      r.update(stack(rows(), 'x'));
      for (const key of ['one', 'two']) {
        const el = byKey(r, key);
        expect(['role', 'tabindex', 'aria-selected', 'data-as-row-id', 'data-as-selectable'].map((name) => el.getAttribute(name))).toEqual([null, null, null, null, null]);
      }

      const on = { press: [{ type: 'open' }] };
      const Tree = (isInCard: boolean) =>
        stack([
          list('l', { selection: 'one', selected: [] }, isInCard ? [text('one')] : [text('one'), text('two')], { select: sends('pick') }),
          node('card', 'card', {}, { on, children: isInCard ? [text('two')] : [] }),
        ]);
      r.update(Tree(false));
      r.update(Tree(true));
      tap(byKey(r, 'two'));
      expect(events).toEqual(['card:press']);
      r.destroy();
    });

    it('the tree around a list that is no tree any more keeps one stop of the Tab key', () => {
      const Tree = (role: string) =>
        list('t', { role: 'tree' }, [list('in', { role }, [button('a'), button('b')]), button('c')]);
      const { r } = mount(Tree('tree'));
      focusOn(r, 'a');
      r.update(Tree('tree'));
      byKey(r, 'a').blur();
      r.update(Tree('menu'));
      expect(['in', 'c'].filter((key) => byKey(r, key).getAttribute('tabindex') === '0')).toHaveLength(1);
      r.destroy();
    });

    it('a row that a tree opened has the marks of its new place', () => {
      const inner = node('r2', 'disclosure', {}, { row: { id: 'r2', at: 1 }, children: [text('t2')] });
      const outer = (children: Resolved[]) =>
        node('r1', 'disclosure', { open: true }, { row: { id: 'r1', at: 0 }, children: [text('t1'), ...children] });
      const { r } = mount(stack([list('l', { role: 'tree' }, [outer([inner])])]));
      const contentRole = () => find(r, '[data-as-key="r1"] > .as-disclosure-content').getAttribute('role');
      expect(contentRole()).toBe('group');
      r.update(stack([list('l', { role: 'list' }, [outer([inner])])]));
      expect(contentRole()).toBe(null);

      const tabs = node('x', 'tabs', { items: [{ id: 'one', label: 'One' }], active: 'one' }, { children: [inner] });
      r.update(stack([list('l', { role: 'tree' }, [outer([inner])])]));
      r.update(stack([list('l', { role: 'tree' }, [outer([])]), tabs]));
      expect(byKey(r, 'r2').getAttribute('role')).toBe('tabpanel');
      r.destroy();
    });

    it('a card gets back its own role and its stop of the Tab key', () => {
      const card = () => node('card', 'card', {}, { on: { press: [{ type: 'open' }] }, children: [text('t')] });
      const progress = () => node('p', 'progress', { done: 1, total: 2 });
      const { r } = mount(list('l', {}, [text('first'), card(), progress()]));
      expect(byKey(r, 'card').getAttribute('tabindex')).toBe('-1');
      r.update(stack([card(), progress()]));
      expect([byKey(r, 'card').getAttribute('role'), byKey(r, 'card').getAttribute('tabindex')]).toEqual(['button', '0']);
      expect(byKey(r, 'p').getAttribute('role')).toBe('progressbar');
      r.destroy();
    });

    it('a part of a closed tab is visible again', () => {
      const parts = () => [text('one'), text('two')];
      const items = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
      const tabs = (children: Resolved[]) => node('x', 'tabs', { items, active: 'a' }, { children });
      const isPlain = (key: string) => {
        const el = byKey(r, key);
        return !el.hidden && !el.hasAttribute('role') && !el.hasAttribute('aria-labelledby') && !el.id;
      };
      const { r } = mount(tabs(parts()));
      expect(byKey(r, 'two').hidden).toBe(true);
      r.update(stack(parts(), 'x'));
      expect([isPlain('one'), isPlain('two')]).toEqual([true, true]);

      r.update(stack([tabs(parts())]));
      r.update(stack([tabs([text('one')]), text('two')]));
      expect([byKey(r, 'one').getAttribute('role'), isPlain('two')]).toEqual(['tabpanel', true]);
      r.destroy();
    });
  });

  describe('the keys of a list', () => {
    it('go past a locked row, and Tab still enters the list', () => {
      const Menu = (locked: string) =>
        list('l', { role: 'menu' }, ['a', 'b', 'c'].map((key) => button(key, { locked: key === locked })));
      const { r } = mount(Menu('b'));
      const stops = () => ['a', 'b', 'c'].filter((key) => byKey(r, key).getAttribute('tabindex') === '0');
      focusOn(r, 'a');
      expect(walk('ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'b')).toEqual(['c', 'a', 'c', 'a', 'c', 'c']);
      expect(stops()).toEqual(['c']);
      (document.activeElement as HTMLElement).blur();
      r.update(Menu('c'));
      expect(stops()).toEqual(['a']);
      r.update(Menu('a'));
      expect(stops()).toEqual(['b']);
      r.destroy();

      const Overlay = (open: boolean) =>
        overlay('m', 'menu', open, [button('more'), list('l', { role: 'menu' }, [button('a', { locked: true }), button('b')])]);
      const menu = mount(Overlay(false)).r;
      focusOn(menu, 'more');
      menu.update(Overlay(true));
      expect(focusedKey()).toBe('b');
      menu.destroy();
    });

    it('gives the Tab key another row when the focused one is locked or hidden', () => {
      const stops = (r: SurfaceWebRenderer) =>
        Array.from(r.element.querySelectorAll('[data-as-row-id][tabindex="0"]'), (el) => el.getAttribute('data-as-key'));
      const Menu = (isLocked: boolean) =>
        list('l', { role: 'menu' }, [button('a', { locked: isLocked }), button('b'), button('c')]);
      const menu = mount(Menu(false)).r;
      focusOn(menu, 'a');
      menu.update(Menu(true));
      expect(stops(menu)).toEqual(['b']);
      menu.destroy();

      const Tree = (isOpen: boolean) =>
        list('l', { role: 'tree' }, [
          node('folder', 'disclosure', { open: isOpen }, {
            children: [text('name'), list('files', { role: 'tree' }, [button('file 1'), button('file 2')])],
          }),
          button('other'),
        ]);
      const tree = mount(Tree(true)).r;
      focusOn(tree, 'file 2');
      tree.update(Tree(true));
      expect(stops(tree)).toEqual(['file 2']);
      tree.update(Tree(false));
      expect(stops(tree)).toEqual(['folder']);
      tree.destroy();
    });

    it('go past a toggle, because a toggle does not use the arrow keys', () => {
      const toggle = node('t', 'toggle', { label: 'Alerts', on: false }, { on: { change: local } });
      const menu = mount(stack([overlay('m', 'menu', true, [button('more'), button('a'), toggle, button('b')])])).r;
      focusOn(menu, 'a');
      expect(walk('ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp')).toEqual(['t', 'b', 't', 'a']);
      menu.destroy();

      const rows = mount(list('l', { role: 'menu' }, [button('a'), toggle, button('b')])).r;
      for (const [key, next] of [['ArrowDown', 'b'], ['ArrowUp', 'a']] as const) {
        focusOn(rows, 't'); // For example after a click on it.
        expect(walk(key)).toEqual([next]);
      }
      rows.destroy();
    });

    it('left closes a row of a tree and moves the focus from a control inside it to the row', () => {
      const row = node('r1', 'disclosure', { open: true }, {
        row: { id: 'r1', at: 0 },
        children: [text('name'), button('inside')],
      });
      const { r } = mount(list('l', { role: 'tree' }, [row]));
      focusOn(r, 'inside');
      press('ArrowLeft');
      expect(document.activeElement).toBe(byKey(r, 'r1'));
      expect(byKey(r, 'r1').getAttribute('aria-expanded')).toBe('false');
      r.destroy();
    });

    it('Enter on a row of a menu opens the link in it', () => {
      const opened: string[] = [];
      const { r } = mount(
        list('l', { role: 'menu' }, [button('a'), node('docs', 'link', { label: 'Docs', href: 'https://docs.example.org/' })]),
        { onOpenLink: (href) => opened.push(href) },
      );
      focusOn(r, 'a');
      expect(walk('ArrowDown')).toEqual(['docs']);
      press('Enter');
      press('Enter', { repeat: true });
      expect(opened).toEqual(['https://docs.example.org/']);
      r.destroy();
    });

    it('a press on the label of a toggle that is a row changes only the toggle', () => {
      const toggle = (on?: Resolved['on']) => node('t', 'toggle', { label: 'Alerts', on: false }, on ? { on } : {});
      const Tree = (on?: Resolved['on']) => list('l', { selection: 'one', selected: [] }, [toggle(on)], { select: sends('pick') });
      const { r, events } = mount(Tree({ change: sends('set') }));
      tap(find(r, '.as-toggle-label'));
      expect(events).toEqual(['t:change']);
      r.update(Tree()); // A toggle that cannot change is only the content of the row.
      tap(find(r, '.as-toggle-label'));
      expect(events).toEqual(['t:change', 'l:select']);
      r.destroy();
    });
  });

  it('in a text from right to left, the right arrow key goes to the element on the right', () => {
    document.body.style.direction = 'rtl';
    const items = ['a', 'b', 'c'].map((id) => ({ id, label: id }));
    const row = (id: string, children: Resolved[] = []) =>
      node(id, 'disclosure', { open: false }, { row: { id, at: 0 }, children: [text(`${id}-t`), ...children] });
    const { r } = mount(
      stack([
        node('tabs', 'tabs', { items, active: 'b' }),
        node('table', 'table', { columns: items, rows: [{ id: 'r', cells: {} }] }, { on: { press: sends('open') } }),
        list('tree', { role: 'tree' }, [row('folder', [text('file')])]),
      ]),
    );
    const go = (selector: string, attribute: string, key: string) => {
      find(r, selector).focus();
      press(key);
      return document.activeElement!.getAttribute(attribute);
    };
    expect(go('[data-as-tab-id="b"]', 'data-as-tab-id', 'ArrowRight')).toBe('a');
    expect(go('[data-as-tab-id="b"]', 'data-as-tab-id', 'ArrowLeft')).toBe('c');
    expect(go('tbody [data-as-col-id="b"]', 'data-as-col-id', 'ArrowRight')).toBe('a');
    expect(go('tbody [data-as-col-id="b"]', 'data-as-col-id', 'ArrowLeft')).toBe('c');
    expect(go('[data-as-key="folder"]', 'aria-expanded', 'ArrowRight')).toBe('false');
    expect(go('[data-as-key="folder"]', 'aria-expanded', 'ArrowLeft')).toBe('true');
    r.destroy();
  });

  describe('the Tab key', () => {
    /** The browser moves the focus when nobody stops the key. It follows the order of the document. */
    const browserTab = (shiftKey = false) => {
      const active = document.activeElement!;
      if (press('Tab', { shiftKey }).defaultPrevented) return focusedKey();
      const stops = Array.from(document.querySelectorAll<HTMLElement>('button, [data-as-scroll-stop]')).filter(
        (el) => !el.closest('[hidden], [inert]'),
      );
      const bit = shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
      const beside = stops.filter((el) => active.compareDocumentPosition(el) & bit && !el.contains(active));
      (shiftKey ? beside.pop() : beside[0])?.focus();
      vi.advanceTimersByTime(1);
      return focusedKey();
    };

    it('goes from an anchor into its panel and out of it, also for a panel in a panel', () => {
      const inner = overlay('q', 'popover', true, [button('p2'), button('q1')]);
      const { r } = mount(
        stack([button('a'), overlay('p', 'popover', true, [button('anchor'), button('p1'), inner, button('p3')]), button('b'), button('c')]),
      );
      focusOn(r, 'a');
      const order = ['anchor', 'p1', 'p2', 'q1', 'p3', 'b', 'c'];
      expect(order.map(() => browserTab())).toEqual(order);
      const back = [...order.slice(0, -1).reverse(), 'a'];
      expect(back.map(() => browserTab(true))).toEqual(back);
      r.destroy();
    });

    it('goes on after a panel that holds only a text', () => {
      const Tree = (open: boolean) =>
        stack([button('a'), overlay('p', 'popover', open, [button('anchor'), text('note')]), button('b')]);
      const { r } = mount(Tree(false));
      for (const [shiftKey, to] of [[false, 'b'], [true, 'anchor']] as const) {
        r.update(Tree(false));
        focusOn(r, 'anchor');
        r.update(Tree(true));
        expect(document.activeElement).toBe(find(r, '.as-overlay-panel'));
        expect(browserTab(shiftKey)).toBe(to);
      }
      r.destroy();
    });

    it('stays in the topmost dialog, with the menu that opens from it', () => {
      const { r } = mount(
        stack([button('behind'), overlay('d', 'dialog', true, [text('t'), overlay('m', 'popover', true, [button('more'), button('item')]), button('ok')])]),
      );
      focusOn(r, 'ok');
      expect([browserTab(), browserTab(), browserTab(), browserTab()]).toEqual(['more', 'item', 'ok', 'more']);
      r.destroy();
    });

    describe('in a part that scrolls', () => {
      /** The test browser has no layout. */
      const setSize = (el: Element, content: number, area = 100) => {
        for (const [name, value] of Object.entries({ scroll: content, client: area })) {
          for (const side of ['Width', 'Height']) {
            Object.defineProperty(el, `${name}${side}`, { configurable: true, value });
          }
        }
      };
      const code = node('code', 'code', { text: 'one\ntwo\nthree', lines: 2 });
      const row = { id: 'r', cells: { a: 'x' } };
      const Table = (key: string, on: Resolved['on'] = {}) =>
        node(key, 'table', { columns: [{ id: 'a', label: 'A' }], rows: [row] }, { name: key, on });
      const lanes = (key: string, child: Resolved) => node(key, 'stack', { scroll: true }, { children: [child] });
      const areas = '.as-code-pre, .as-table-wrap, .as-stack[data-as-scroll]';
      const marksOf = (el: Element) => ['tabindex', 'role', 'aria-label'].map((name) => el.getAttribute(name));

      it('stops there, so the arrow keys can scroll it, also in a dialog', () => {
        const children = [text('title'), code, Table('plan'), lanes('lanes', text('x')), button('ok')];
        const { r } = mount(stack([overlay('d', 'dialog', true, children)]));
        const parts = Array.from(r.element.querySelectorAll(areas));
        focusOn(r, 'ok');
        expect(browserTab()).toBe('ok'); // Nothing scrolls yet.
        for (const el of parts) setSize(el, 300);
        expect([browserTab(), browserTab(), browserTab(), browserTab()]).toEqual(['code', 'plan', 'lanes', 'ok']);
        expect(parts.map(marksOf)).toEqual([['0', 'group', 'Code'], ['0', 'group', 'plan'], ['0', 'group', null]]);
        for (const el of parts) setSize(el, 100);
        expect(browserTab()).toBe('ok');
        expect(parts.map(marksOf)).toEqual(Array(3).fill([null, null, null]));
        r.destroy();
      });

      it('does not stop there when a control in it has the focus of the keyboard', () => {
        const children = [Table('plan', { press: local }), lanes('lanes', button('b')), button('ok')];
        const { r } = mount(stack([overlay('d', 'dialog', true, [text('title'), ...children])]));
        const parts = Array.from(r.element.querySelectorAll(areas));
        for (const el of parts) setSize(el, 300);
        focusOn(r, 'ok');
        press('Tab');
        expect(parts.map((el) => el.hasAttribute('tabindex'))).toEqual([false, false]);
        r.destroy();
      });

      it('scrolls to the end with the arrow keys of a TV, and then goes on', () => {
        const { r } = mount(stack([button('a'), code, button('b')]), { device: 'tv' });
        const area = find(r, '.as-code-pre');
        setSize(area, 300);
        focusOn(r, 'a');
        expect(walk('ArrowDown')).toEqual(['code']);
        expect(press('ArrowDown').defaultPrevented).toBe(false); // The browser scrolls the area now.
        expect(focusedKey()).toBe('code');
        area.scrollTop = 200;
        expect(walk('ArrowDown')).toEqual(['b']);
        r.destroy();
      });

      const wide = node('code', 'code', { text: 'one two three', wrap: false });
      const columns = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];

      it.each([
        ['a card', node('card', 'card', {}, { children: [wide], on: { press: sends('open') } })],
        ['a list', list('rows', { selection: 'one' }, [stack([wide], 'row1'), text('row2')], { select: sends('pick') })],
        ['a table', node('t', 'table', { columns }, { children: [stack([wide, text('x')], 'row1')], on: { press: sends('open') } })],
        ['a menu', overlay('m', 'menu', true, [button('anchor'), wide, button('item')])],
        ['a TV', stack([wide, button('b')]), 'tv'],
      ] as const)('keeps the keys that scroll it, in %s', (_, tree, device: WebRendererOptions['device'] = 'default') => {
        const { r, events } = mount(tree, { device });
        const area = find(r, '.as-code-pre');
        setSize(area, 300);
        press('Tab');
        area.focus();
        for (const key of [' ', 'Enter', 'Home', 'End', 'PageDown', 'PageUp', 'ArrowRight', 'ArrowDown']) {
          expect([key, press(key).defaultPrevented, document.activeElement === area]).toEqual([key, false, true]);
        }
        expect(press(' ', { repeat: true }).defaultPrevented).toBe(false);
        area.scrollTop = area.scrollLeft = 200;
        press('ArrowRight');
        press('ArrowDown');
        expect(events).toEqual([]);
        r.destroy();
      });

      it('is no stop behind a dialog when it holds a control', () => {
        const Tree = (ids: string[], open: boolean) => {
          const rows = ids.map((id) => stack([text(`name ${id}`), button(`del${id}`)], `row${id}`));
          const confirm = overlay('confirm', 'dialog', open, [text('Sure?'), button('yes'), button('no')]);
          return stack([overlay('d', 'dialog', true, [text('Plan'), node('t', 'table', { columns }, { children: rows }), confirm, button('done')])]);
        };
        const { r } = mount(Tree(['1', '2'], false));
        setSize(find(r, '.as-table-wrap'), 300);
        focusOn(r, 'del1');
        r.update(Tree(['1', '2'], true));
        press('Tab');
        expect(marksOf(find(r, '.as-table-wrap'))).toEqual([null, null, null]);
        r.update(Tree(['2'], false));
        expect(focusedKey()).toBe('del2');
        r.destroy();
      });

      it('gets the focus back when a dialog above it closes', () => {
        const Tree = (open: boolean) => stack([code, overlay('d', 'dialog', open, [text('t'), button('ok')])]);
        const { r } = mount(Tree(false));
        const area = find(r, '.as-code-pre');
        setSize(area, 300);
        press('Tab');
        area.focus();
        r.update(Tree(true));
        expect([focusedKey(), browserTab()]).toEqual(['ok', 'ok']);
        r.update(Tree(false));
        expect(document.activeElement).toBe(area);
        r.destroy();
      });

      it('loses its marks when it moves into a list', () => {
        for (const part of [Table('part'), lanes('part', text('x'))]) {
          const Tree = (isRow: boolean) =>
            stack([isRow ? list('rows', { role: 'options', selection: 'one' }, [part, text('next')], { select: local }) : part, button('b')]);
          const { r } = mount(Tree(false));
          setSize(byKey(r, 'part'), 300);
          focusOn(r, 'b');
          press('Tab');
          expect(byKey(r, 'part').getAttribute('role')).toBe('group');
          r.update(Tree(true));
          const read = (at: SurfaceWebRenderer) =>
            ['role', 'aria-label', 'data-as-scroll-stop'].map((name) => byKey(at, 'part').getAttribute(name));
          const fresh = mount(Tree(true));
          expect(read(r)).toEqual(read(fresh.r));
          fresh.r.destroy();
          focusOn(r, 'part');
          expect(walk('ArrowDown')).toEqual(['next']);
          r.destroy();
        }
      });

      it('stays a stop when a part in it scrolls too', () => {
        const { r } = mount(stack([button('a'), lanes('lanes', stack([code, text('t')], 'lane')), button('z')]));
        const parts = [byKey(r, 'lanes'), find(r, '.as-code-pre')];
        for (const el of parts) setSize(el, 300);
        focusOn(r, 'a');
        for (let i = 0; i < 3; i++) {
          press('Tab');
          expect(parts.map((el) => el.getAttribute('tabindex'))).toEqual(['0', '0']);
        }
        r.destroy();
      });

      it('ends at a part of a pixel, on each side', () => {
        for (const [direction, key, end] of [['ltr', 'ArrowRight', 199.6], ['rtl', 'ArrowLeft', -199.6]] as const) {
          document.body.style.direction = direction;
          const { r } = mount(stack([button('a'), lanes('lanes', text('x')), button('z')]), { device: 'tv' });
          const area = byKey(r, 'lanes');
          setSize(area, 300);
          focusOn(r, 'a');
          expect(walk('ArrowDown')).toEqual(['lanes']);
          Object.defineProperty(area, 'scrollLeft', { configurable: true, value: end });
          expect(walk(key)).toEqual(['z']);
          r.destroy();
        }
      });

      it('keeps its stop in a new draw, and has none any more after the end of the surface', () => {
        const Tree = (label: string) => stack([node('t', 'text', { text: label }), lanes('lanes', text('x')), button('b')]);
        const { r } = mount(Tree('one'));
        const area = byKey(r, 'lanes');
        setSize(area, 300);
        focusOn(r, 'b');
        press('Tab');
        r.update(Tree('two'));
        expect(marksOf(area)).toEqual(['0', 'group', null]);
        setSize(area, 100);
        r.update(Tree('three'));
        expect(marksOf(area)).toEqual([null, null, null]);
        r.destroy();
        setSize(area, 300);
        document.body.append(area);
        keyDown(document.body, 'Tab');
        expect(area.hasAttribute('tabindex')).toBe(false);
      });
    });

    describe('beside a control that is gone', () => {
      it('goes on from the field that its own commit removed', () => {
        const Tree = (isEdit: boolean) => {
          const edit = isEdit ? [field('edit', {}, { on: { commit: sends('rename') } })] : [];
          return stack([
            button('first'),
            overlay('p', 'popover', true, [text('Task'), button('color'), ...edit, button('done')]),
            button('last'),
          ]);
        };
        for (const [shiftKey, to] of [[false, 'done'], [true, 'color']] as const) {
          const { r } = mount(Tree(true), { onAction: () => r.update(Tree(false)) });
          const box = focusOn(r, 'edit') as HTMLInputElement;
          input(box, 'new');
          expect(press('Tab', { shiftKey }).defaultPrevented).toBe(false);
          change(box); // The browser sends it while the focus moves, and the field goes away.
          byKey(r, to).focus();
          expect(focusedKey()).toBe(to);
          r.destroy();
        }
      });

      it('goes on from the place where nothing has the focus any more', () => {
        const panel = overlay('p', 'popover', true, [button('anchor'), button('inner')]);
        const { r } = mount(stack([button('first'), panel, button('middle'), button('next'), button('last')]));
        for (const [shiftKey, to] of [[false, 'next'], [true, 'anchor']] as const) {
          focusOn(r, 'middle').blur(); // The host locked it, or the person pressed on a text beside it.
          expect(press('Tab', { shiftKey }).defaultPrevented).toBe(false);
          byKey(r, to).focus();
          expect(focusedKey()).toBe(to);
          vi.advanceTimersByTime(1);
        }
        r.destroy();
      });
    });

    describe('from another part of the page', () => {
      const hostButton = () => document.body.appendChild(document.createElement('button'));
      const Tree = (kind: string) =>
        stack([
          overlay('p', kind, true, [text('anchor'), button('p1'), button('p2')]),
          button('a'),
          overlay('q', 'popover', true, [button('more'), button('q1')]),
          button('b'),
        ]);

      it('comes in at the first and at the last control in reading order', () => {
        const before = hostButton();
        const { r } = mount(Tree('popover'));
        const after = hostButton();
        before.focus();
        expect(browserTab()).toBe('p1');
        after.focus();
        expect(browserTab(true)).toBe('b');
        r.destroy();
      });

      it('comes in at the first and at the last control of an open dialog', () => {
        const before = hostButton();
        const inner = overlay('m', 'popover', true, [button('more'), button('item')]);
        const { r } = mount(stack([button('behind'), overlay('d', 'dialog', true, [text('t'), inner, button('ok')])]));
        const after = hostButton();
        before.focus();
        expect(browserTab()).toBe('more');
        after.focus();
        expect(browserTab(true)).toBe('ok');
        r.destroy();
      });

      it('leaves any other focus where it is', () => {
        const { r } = mount(Tree('popover'));
        const after = hostButton();
        after.focus();
        byKey(r, 'q1').focus(); // The host moves the focus itself.
        expect(focusedKey()).toBe('q1');
        after.focus();
        after.addEventListener('keydown', (ev) => ev.preventDefault());
        browserTab(true); // The host keeps this key.
        vi.advanceTimersByTime(1);
        byKey(r, 'q1').focus(); // The pointer.
        expect(focusedKey()).toBe('q1');
        r.destroy();
      });

      it('leaves the focus that the host sets in its own answer to the key', () => {
        const { r } = mount(Tree('popover'));
        const after = hostButton();
        after.addEventListener('keydown', (ev) => {
          ev.preventDefault();
          byKey(r, 'q1').focus();
        });
        after.focus();
        browserTab(true); // In the document, `q1` is the last one.
        expect(focusedKey()).toBe('q1');
        r.destroy();
      });
    });

    it('gives the arrow keys of a TV the same order', () => {
      const { r } = mount(
        stack([button('a'), overlay('p', 'popover', true, [button('anchor'), button('p1')]), button('b')]),
        { device: 'tv' },
      );
      focusOn(r, 'a');
      expect(walk('ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown')).toEqual(['anchor', 'p1', 'b', 'a']);
      r.destroy();
    });
  });

  describe('the Escape key', () => {
    it('ends one thing for each press, also when the key stays down', () => {
      const Tree = (open: boolean) =>
        node('g', 'group', {}, {
          on: { cancel: local },
          children: [button('open'), overlay('d', 'dialog', open, [text('t'), field('f', {}, { on: { cancel: local } })])],
        });
      const { r, events } = mount(Tree(false));
      focusOn(r, 'open');
      r.update(Tree(true));
      focusOn(r, 'f');
      press('Escape');
      press('Escape', { repeat: true });
      expect(events.splice(0)).toEqual(['f:cancel']);
      find(r, '.as-overlay-panel').focus();
      press('Escape');
      r.update(Tree(false));
      expect(focusedKey()).toBe('open');
      for (let i = 0; i < 3; i++) press('Escape', { repeat: true });
      expect(events.splice(0)).toEqual(['d:close']);
      press('Escape');
      expect(events).toEqual(['g:cancel']);
      r.destroy();
    });

    it('goes past an overlay that nothing can close', () => {
      for (const kind of ['hint', 'popover', 'menu']) {
        const { r, events } = mount(
          stack([overlay('d', 'dialog', true, [text('t'), overlay('i', kind, true, [button('b'), text('note')], {})])]),
        );
        focusOn(r, 'b');
        press('Escape');
        expect(events, kind).toEqual(['d:close']);
        r.destroy();
      }
    });

    it('goes from the rows in a panel to the combobox around the field', () => {
      const { r, events } = mount(
        node('g', 'group', { combobox: true }, {
          on: { cancel: local },
          children: [overlay('p', 'popover', true, [field('f'), list('l', { role: 'options' }, [button('r1')])], {})],
        }),
      );
      for (const key of ['f', 'r1']) {
        focusOn(r, key);
        press('Escape');
        expect(events.splice(0)).toEqual(['g:cancel']);
      }
      r.destroy();
    });
  });

  it('a combobox never shows two active rows', () => {
    const Tree = (locked: boolean, combobox = true) =>
      node('g', 'group', { combobox }, {
        children: [field('f'), list('l', { role: 'options' }, [button('a', { locked }), button('b')])],
      });
    const { r } = mount(Tree(false));
    const active = () => ['a', 'b'].filter((key) => byKey(r, key).hasAttribute('data-as-active'));
    focusOn(r, 'f');
    press('ArrowDown');
    expect(active()).toEqual(['a']);
    r.update(Tree(true));
    press('ArrowDown');
    expect(active()).toEqual(['b']);
    r.update(Tree(true, false));
    expect(active()).toEqual([]);
    r.destroy();
  });

  it('a combobox tells at once if its rows are on the screen', () => {
    const Tree = (open: boolean, combobox = true) =>
      node('g', 'group', { combobox }, {
        children: [overlay('p', 'popover', open, [field('f'), list('l', { role: 'options' }, [button('r1', { locked: true }), button('r2')])])],
      });
    const { r } = mount(Tree(false));
    const control = focusOn(r, 'f');
    const state = () => ['aria-expanded', 'aria-controls', 'aria-activedescendant'].map((name) => control.getAttribute(name));
    expect(state()).toEqual(['false', null, null]);
    r.update(Tree(true));
    expect(state()).toEqual(['true', byKey(r, 'l').id, null]);
    press('ArrowDown'); // A locked row cannot be picked.
    expect(state()).toEqual(['true', byKey(r, 'l').id, byKey(r, 'r2').id]);
    r.update(Tree(false));
    expect(state()).toEqual(['false', null, null]);
    r.update(Tree(false, false));
    expect([control.getAttribute('role'), ...state()]).toEqual([null, null, null, null]);
    r.destroy();
  });

  describe('a surface that gets another size', () => {
    /** `fire` tells all observers that still observe something about a new size. */
    const stubObservers = () => {
      const active = new Set<() => void>();
      vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly run: () => void) {}
        observe() { active.add(this.run); }
        unobserve() {}
        disconnect() { active.delete(this.run); }
      });
      return { active, fire: () => [...active].forEach((run) => run()) };
    };
    /** The stylesheet hides a part of a narrow surface (`from: 'medium'`). */
    const show = (r: SurfaceWebRenderer, key: string, isWide: boolean) => {
      byKey(r, key).style.display = isWide ? '' : 'none';
    };

    it('shows an open dialog again when the surface gets wide', () => {
      const { active, fire } = stubObservers();
      const { r } = mount(stack([overlay('d', 'dialog', true, [text('t'), button('ok')])]));
      const panel = find(r, '.as-overlay-panel');
      const seen = [false, true].map((isWide) => {
        show(r, 'd', isWide);
        fire();
        return panel.hidden;
      });
      expect(seen).toEqual([true, false]);
      r.destroy();
      expect(active.size).toBe(0);
    });

    it('does not move the focus in the next live update', () => {
      const { fire } = stubObservers();
      const Tree = () =>
        stack([overlay('h', 'hint', true, [text('a'), text('note')]), overlay('d', 'dialog', true, [text('t'), button('first'), field('f')])]);
      const { r } = mount(Tree());
      for (const isWide of [false, true]) {
        show(r, 'd', isWide);
        fire();
      }
      focusOn(r, 'f');
      r.update(Tree());
      expect(focusedKey()).toBe('f');
      r.destroy();
    });

    it('keeps a panel beside its anchor when something around the surface scrolls', () => {
      const { r } = mount(stack([overlay('p', 'popover', true, [button('anchor'), text('note')])]));
      const panel = find(r, '.as-overlay-panel');
      const place = byKey(r, 'p');
      place.getBoundingClientRect = () => ({ left: 0, right: 50, top: 300, bottom: 320 }) as DOMRect;
      document.dispatchEvent(new Event('scroll'));
      // This DOM has no layout, so there is no space below, and the panel goes above its anchor.
      expect(panel.style.margin).toMatch(/^296px/);
      r.destroy();
      place.getBoundingClientRect = () => {
        throw new Error('The surface is gone, so nothing listens any more.');
      };
      document.dispatchEvent(new Event('scroll'));
    });
  });

  it('in forced colours, the mark of a selected element does not hide the focus ring', () => {
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'), css.indexOf('@media (prefers-reduced-motion'));
    const before = forced.slice(0, forced.indexOf('outline: 2px solid Highlight;'));
    const marked = before.slice(before.lastIndexOf('*/')).split('{')[0]!.split(/,\n/);
    expect(marked.length).toBeGreaterThan(4);
    for (const selector of marked) expect(selector).toContain(':focus-visible)');
    // Some rings are inside, because the part around them cuts the outside. So only the colour changes.
    expect(forced).toMatch(/\.as-surface :focus-visible \{\s*outline-color: Highlight;\s*\}/);
  });
});
