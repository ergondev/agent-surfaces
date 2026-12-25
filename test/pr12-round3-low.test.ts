// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountSurface } from '../src/web/index.js';
import {
  byKey,
  change,
  countListeners,
  find,
  focusedKey,
  input,
  keyDown,
  node,
  pointerDown,
  sends,
  tap,
  useTestClock,
  wait,
} from './web-helpers.js';

const base = { surfaceId: 's', actionSwapCooldownMs: 0 };

beforeEach(useTestClock);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('lang');
});

describe('PR #12 round 3: Low findings', () => {
  describe('L23: a refused choice does not stay on the screen', () => {
    it('a select shows the value of the host again', () => {
      const Select = (type: string) =>
        node(
          's',
          'select',
          { options: [{ id: 'staging', label: 'Staging' }, { id: 'live', label: 'Live' }], value: ['staging'] },
          { on: { change: [{ type }] } },
        );
      const sent: string[] = [];
      const r = mountSurface(document.body, Select('deploy'), { ...base, onAction: ({ type }) => sent.push(type) });
      const select = find<HTMLSelectElement>(r, 'select');
      select.focus();
      pointerDown(select);
      r.update(Select('delete'));
      select.value = 'live';
      change(select);
      expect(sent).toEqual([]);
      expect(select.value).toBe('staging');
      r.destroy();
    });

    it('a slider shows the value of the host again', () => {
      const Slider = (type: string) =>
        node('s', 'slider', { value: 10, min: 0, max: 100, unit: '%' }, { on: { commit: [{ type }] } });
      const sent: string[] = [];
      const r = mountSurface(document.body, Slider('dim'), { ...base, onAction: ({ type }) => sent.push(type) });
      const slider = find<HTMLInputElement>(r, 'input');
      slider.focus();
      pointerDown(slider);
      input(slider, '90');
      r.update(Slider('off'));
      change(slider);
      expect(sent).toEqual([]);
      expect(slider.value).toBe('10');
      expect(find(r, '.as-slider-value').textContent).toBe('10 %');
      r.destroy();
    });

    it('a select and a slider that the host does not change go back, also with the focus', () => {
      const Tree = () =>
        node('root', 'stack', {}, {
          children: [
            node(
              'env',
              'select',
              { options: [{ id: 'staging', label: 'Staging' }, { id: 'live', label: 'Live' }], value: ['staging'] },
              { on: { change: [{ type: 'set_env' }] } },
            ),
            node('level', 'slider', { value: 10, min: 0, max: 100 }, { on: { commit: [{ type: 'set_level' }] } }),
          ],
        });
      const r = mountSurface(document.body, Tree(), base);
      const select = find<HTMLSelectElement>(r, 'select');
      select.focus();
      select.value = 'live';
      change(select);
      r.update(Tree());
      expect(select.value).toBe('staging');
      const slider = find<HTMLInputElement>(r, 'input');
      slider.focus();
      slider.value = '90';
      change(slider);
      r.update(Tree());
      expect(slider.value).toBe('10');
      r.destroy();
    });
  });

  it('L24: the listeners of tabs, options, marks and links do not grow with each update', () => {
    const listeners = countListeners();
    const Tree = (i: number) =>
      node('root', 'stack', {}, {
        children: [
          node('tabs', 'tabs', { items: [{ id: `t${i}`, label: 'Tab' }], active: `t${i}` }),
          node('plan', 'select', { view: 'list', options: [{ id: `o${i}`, label: 'Plan' }] }),
          node('link', 'link', { label: 'Docs', href: i % 2 ? 'https://docs.example.org/' : 'javascript:1' }),
          node('table', 'table', { columns: [{ id: `c${i}`, label: 'A', sortable: true }], rows: [{ id: `r${i}`, cells: {} }] }),
          node('picture', 'image', {
            asset: 'https://img.example.org/a.png',
            alt: 'A',
            marks: [{ id: `m${i}`, label: '1', place: { kind: 'whole' } }],
          }),
        ],
      });
    const r = mountSurface(document.body, Tree(0), {
      ...base,
      imagePolicy: { allowedImageOrigins: ['https://img.example.org'] },
    });
    r.update(Tree(1));
    const settled = listeners.count();
    expect(settled).toBeGreaterThan(0);
    for (let i = 2; i < 500; i++) r.update(Tree(i));
    expect(listeners.count()).toBe(settled);
    r.destroy();
    expect(listeners.count()).toBe(0);
    listeners.stop();
  }, 30_000);

  describe('L25: Escape in a field of a dialog', () => {
    const mountDialog = () => {
      const events: string[] = [];
      const local = (path: string) => [{ set: [{ path, value: false }] }];
      const tree = node('dialog', 'overlay', { kind: 'dialog', open: true }, {
        on: { close: local('/open') },
        children: [
          node('anchor', 'text', { text: 'Anchor' }),
          node('name', 'field', { value: '' }, { name: 'Name', on: { cancel: local('/editing') } }),
          node('note', 'field', { value: '' }, { name: 'Note' }),
        ],
      });
      const r = mountSurface(document.body, tree, {
        ...base,
        onEvent: ({ nodeKey, eventName }) => events.push(`${nodeKey}:${eventName}`),
      });
      return { r, events };
    };

    it('cancels the field and leaves the dialog open', () => {
      const { r, events } = mountDialog();
      const hostKeys: string[] = [];
      const onHostKey = (ev: KeyboardEvent) => hostKeys.push(ev.key);
      document.addEventListener('keydown', onHostKey);
      keyDown(find(r, '[data-as-key="name"] input'), 'Escape');
      document.removeEventListener('keydown', onHostKey);
      expect(events).toEqual(['name:cancel']);
      expect(hostKeys).toEqual([]);
      r.destroy();
    });

    it('closes the dialog from a field with no `cancel`', () => {
      const { r, events } = mountDialog();
      keyDown(find(r, '[data-as-key="note"] input'), 'Escape');
      expect(events).toEqual(['dialog:close']);
      r.destroy();
    });

    it('does nothing while an input method is open', () => {
      const { r, events } = mountDialog();
      keyDown(find(r, '[data-as-key="name"] input'), 'Escape', { isComposing: true });
      keyDown(find(r, '[data-as-key="note"] input'), 'Escape', { isComposing: true });
      expect(events).toEqual([]);
      r.destroy();
    });
  });

  it('L26: a jump of the clock on the wall does not end or extend the wait after a swap', async () => {
    const Button = (type: string) => node('b', 'button', { label: type }, { on: { press: [{ type }] } });
    const sent: string[] = [];
    const r = mountSurface(document.body, Button('approve'), {
      surfaceId: 's',
      onAction: ({ type }) => sent.push(type),
    });
    const now = Date.now();
    r.update(Button('delete'));
    vi.spyOn(Date, 'now').mockReturnValue(now + 3_600_000);
    tap(find(r, 'button'));
    expect(sent).toEqual([]);
    await wait(300);
    vi.spyOn(Date, 'now').mockReturnValue(now - 3_600_000);
    tap(find(r, 'button'));
    expect(sent).toEqual(['delete']);
    r.destroy();
  });

  it('L27: a new value that arrives with a change of `multiline` shows at once', () => {
    const Field = (value: string, multiline: boolean) => node('f', 'field', { value, multiline }, { name: 'Note' });
    const r = mountSurface(document.body, Field('old', false), base);
    r.update(Field('new\nline', true));
    expect(find<HTMLTextAreaElement>(r, 'textarea').value).toBe('new\nline');
    r.update(Field('short', false));
    expect(find<HTMLInputElement>(r, 'input').value).toBe('short');

    // The draft of the person still wins.
    const field = find<HTMLInputElement>(r, 'input');
    field.focus();
    input(field, 'my draft');
    r.update(Field('from the host', true));
    expect(find<HTMLTextAreaElement>(r, 'textarea').value).toBe('my draft');
    expect(document.activeElement).toBe(find(r, 'textarea'));
    r.destroy();
  });

  it('L28: a field with `focus` gets the focus of a dialog that opens, not the first button', () => {
    const Dialog = (open: boolean) =>
      node('dialog', 'overlay', { kind: 'dialog', open }, {
        children: [
          node('anchor', 'button', { label: 'Rename' }),
          node('close', 'button', { label: 'Close' }),
          node('name', 'field', { value: '', focus: true }, { name: 'Name' }),
        ],
      });
    const r = mountSurface(document.body, Dialog(false), base);
    byKey(r, 'anchor').focus();
    for (let i = 0; i < 2; i++) {
      r.update(Dialog(true));
      expect(focusedKey()).toBe('name');
      r.update(Dialog(false));
      expect(focusedKey()).toBe('anchor');
    }
    r.destroy();
  });

  it('L29: a time is readable, and `datetime` keeps the exact moment', async () => {
    const today = (hour: number, minute: number, second = 0) =>
      new Date(2026, 11, 25, hour, minute, second).toISOString();
    vi.setSystemTime(today(10, 0));
    document.documentElement.lang = 'en-GB';
    const show = (props: Record<string, unknown>) => {
      const r = mountSurface(document.body, node('t', 'time', props), base);
      const el = find<HTMLTimeElement>(r, 'time');
      const seen = [el.textContent, el.getAttribute('datetime')];
      r.destroy();
      return seen;
    };
    const at = today(9, 55);
    expect(show({ at })).toEqual(['25 Dec 2026, 09:55', at]);
    expect(show({ at: '2026-12-31' })).toEqual(['31 Dec 2026', '2026-12-31']);
    expect(show({ at, style: 'relative' })).toEqual(['5 minutes ago', at]);
    expect(show({ until: today(12, 30) })).toEqual(['2h 30m', today(12, 30)]);
    expect(show({ at: 'next week' })[0]).toBe('next week');

    // A clock runs without a new tree of the host, and it stops with the surface. A screen reader
    // reads a moment that it must announce, but never a clock that changes each second.
    const Clock = (props: Record<string, unknown>) => node('t', 'time', props, { announce: true });
    const r = mountSurface(document.body, Clock({ since: today(9, 59, 50) }), base);
    const clock = find(r, 'time');
    expect([clock.textContent, clock.getAttribute('aria-live')]).toEqual(['10s', 'off']);
    await wait(5_000);
    expect(clock.textContent).toBe('15s');
    r.update(Clock({ at }));
    expect(clock.getAttribute('aria-live')).toBe('polite');
    r.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('L30: rows that share an id, or have none, all stay on the screen', () => {
    const Table = (last: string) =>
      node('t', 'table', {
        columns: [{ id: 'a', label: 'A' }],
        rows: [{ cells: { a: 'one' } }, { cells: { a: 'two' } }, { id: 'x', cells: { a: 'three' } }, { id: 'x', cells: { a: last } }],
      });
    const shown = () => Array.from(r.element.querySelectorAll('tbody tr'), (row) => row.textContent);
    const r = mountSurface(document.body, Table('four'), base);
    const rows = Array.from(r.element.querySelectorAll('tbody tr'));
    r.update(Table('four'));
    expect(shown()).toEqual(['one', 'two', 'three', 'four']);
    r.update(Table('five'));
    expect(shown()).toEqual(['one', 'two', 'three', 'five']);
    expect(Array.from(r.element.querySelectorAll('tbody tr'))).toEqual(rows);
    r.destroy();
  });

  it('L31: the first draw shows that a tree is not complete, and sends nothing to the host', () => {
    const tree = node('b', 'button', { label: 'Approve' }, { on: { press: [{ type: 'approve' }] } });
    for (const mount of [
      (options: typeof base) => mountSurface(document.body, tree, options, { complete: false }),
      (options: typeof base) => mountSurface(document.body, tree, { ...options, complete: false }),
    ]) {
      const sent: string[] = [];
      const codes: string[] = [];
      const r = mount({
        ...base,
        ...{
          onAction: ({ type }: { type: string }) => sent.push(type),
          onDiagnostic: ({ code }: { code: string }) => codes.push(code),
        },
      });
      expect(find(r, '.as-incomplete-banner').hidden).toBe(false);
      expect(codes).toEqual(['incomplete_surface']);
      tap(find(r, 'button'));
      expect(sent).toEqual([]);
      r.update(tree, { complete: true });
      expect(find(r, '.as-incomplete-banner').hidden).toBe(true);
      tap(find(r, 'button'));
      expect(sent).toEqual(['approve']);
      r.destroy();
    }
  });

  it('L32: a column with the name of an object method shows no source code', () => {
    const columns = ['constructor', 'toString', '__proto__'].map((id) => ({ id, label: id }));
    const r = mountSurface(document.body, node('t', 'table', { columns, rows: [{ id: 'r', cells: {} }] }), base);
    expect(Array.from(r.element.querySelectorAll('tbody th, tbody td'), (cell) => cell.textContent)).toEqual(['', '', '']);
    r.destroy();
  });

  it('L33: on a TV, left and right change a slider, and up and down leave it', () => {
    const tree = node('root', 'stack', {}, {
      children: [
        node('before', 'button', { label: 'Before' }),
        node('level', 'slider', { value: 1, min: 0, max: 9 }, { on: { commit: sends('set') } }),
        node('after', 'button', { label: 'After' }),
      ],
    });
    const r = mountSurface(document.body, tree, { ...base, device: 'tv' });
    const slider = find<HTMLInputElement>(r, 'input');
    slider.focus();
    for (const key of ['ArrowLeft', 'ArrowRight']) {
      expect(keyDown(slider, key).defaultPrevented).toBe(false); // The browser changes the value.
      expect(document.activeElement).toBe(slider);
    }
    keyDown(slider, 'ArrowDown');
    expect(focusedKey()).toBe('after');
    slider.focus();
    keyDown(slider, 'ArrowUp');
    expect(focusedKey()).toBe('before');
    r.destroy();
  });
});
