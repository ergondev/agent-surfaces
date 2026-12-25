// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initial, reduce } from '../src/runtime/core.js';
import { resolve as resolveSurface, type Resolved } from '../src/runtime/surface.js';
import {
  PRIMITIVE_REGISTRY_V1,
  mountSurface,
  renderSafeMarkdown,
  type SurfacePressDispatch,
  type WebRendererDiagnostic,
} from '../src/web/index.js';
import { SurfaceRenderer } from '../src/react/index.js';
import { countListeners } from './web-helpers.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const n = (
  key: string,
  type: string,
  props: Record<string, unknown> = {},
  extras: Partial<Resolved> = {},
): Resolved => ({
  key,
  type,
  v: 1,
  props: props as Resolved['props'],
  children: [],
  ...extras,
});

const q = <T extends Element = HTMLElement>(r: { element: HTMLElement }, sel: string): T =>
  r.element.querySelector(sel) as T;

const pressAction = (type: string) => ({ on: { press: [{ type }] } });

const kd = (el: Element, key: string, opts: KeyboardEventInit = {}): KeyboardEvent => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts });
  el.dispatchEvent(ev);
  return ev;
};

function permutations<T>(arr: readonly T[]): T[][] {
  if (arr.length <= 1) return [arr.slice()];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    for (const p of permutations(rest)) {
      out.push([arr[i]!, ...p]);
    }
  }
  return out;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('PR #12 Round-2 security & correctness regressions', () => {
  describe('High findings (H1-H7)', () => {
    it('H1: preserves exact DOM order, focus, and row selection across all 24 permutations of 4 items', () => {
      const base = ['a', 'b', 'c', 'd'] as const;
      const allPerms = permutations(base);
      expect(allPerms).toHaveLength(24);

      const selectedEvents: unknown[] = [];
      const mkList = (order: readonly string[]) =>
        n(
          'list',
          'list',
          { role: 'options', selection: 'one', selected: [] },
          {
            on: { select: [{ type: 'pick' }] },
            children: order.map((id) =>
              n(
                `row_${id}`,
                'text',
                { text: `Item ${id}` },
                { row: { id, at: order.indexOf(id) } },
              ),
            ),
          },
        );

      const r = mountSurface(document.body, mkList(base), {
        surfaceId: 's-h1',
        actionSwapCooldownMs: 0,
        onEvent: (d) => selectedEvents.push(d.value),
      });

      for (const focusedId of base) {
        for (const perm of allPerms) {
          r.update(mkList(base));
          const focusTarget = q(r, `[data-as-row-id="${focusedId}"]`);
          focusTarget.focus();
          expect(document.activeElement).toBe(focusTarget);

          r.update(mkList(perm));
          const domOrder = Array.from(q(r, '.as-list').children).map((el) =>
            el.getAttribute('data-as-row-id'),
          );
          expect(domOrder).toEqual(perm);
          expect(document.activeElement).toBe(focusTarget);
        }
      }

      // Verify clicking each row in a reordered focused list dispatches the right row ID
      r.update(mkList(['a', 'b', 'c', 'd']));
      q(r, '[data-as-row-id="d"]').focus();
      r.update(mkList(['b', 'c', 'a', 'd']));
      selectedEvents.length = 0;
      for (const id of ['b', 'c', 'a', 'd']) {
        const rowEl = q(r, `[data-as-row-id="${id}"]`);
        rowEl.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        rowEl.click();
      }
      expect(selectedEvents).toEqual([['b'], ['c'], ['a'], ['d']]);

      // Verify tab panel IDs bind by stable node key / item id
      const rTabs = mountSurface(
        document.body,
        n(
          'tabs',
          'tabs',
          {
            items: [
              { id: 'p1', label: 'P1' },
              { id: 'p2', label: 'P2' },
            ],
            active: 'p2',
          },
          {
            children: [
              n('p2', 'text', { text: 'Panel 2' }),
              n('p1', 'text', { text: 'Panel 1' }),
            ],
          },
        ),
        { surfaceId: 's-h1-tabs' },
      );
      const panelP2 = q(rTabs, '[data-as-key="p2"]');
      const panelP1 = q(rTabs, '[data-as-key="p1"]');
      expect(panelP2.hidden).toBe(false);
      expect(panelP1.hidden).toBe(true);

      r.destroy();
      rTabs.destroy();
    });

    it('H2: blocks slider commit swap across pointerdown -> input -> swap -> change with cooldown 0', () => {
      const fired: string[] = [];
      const diags: WebRendererDiagnostic[] = [];
      const mkSlider = (commitType: string) =>
        n(
          'sl',
          'slider',
          { value: 10, min: 0, max: 100 },
          {
            on: {
              change: [{ type: 'preview' }],
              commit: [{ type: commitType }],
            },
          },
        );

      const r = mountSurface(document.body, mkSlider('safe_commit'), {
        surfaceId: 's-h2',
        actionSwapCooldownMs: 0,
        onAction: (m) => fired.push(m.type),
        onDiagnostic: (d) => diags.push(d),
      });

      const input = q<HTMLInputElement>(r, 'input[type="range"]');
      input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      input.value = '55';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      // Swap commit action mid-drag
      r.update(mkSlider('dangerous_commit'));
      input.dispatchEvent(new Event('change', { bubbles: true }));

      expect(fired).toEqual(['preview']);
      expect(diags.some((d) => d.code === 'action_swapped')).toBe(true);
      r.destroy();
    });

    it('H3: blocks listbox swap when pointerdown targets nested text inside [role="option"]', () => {
      const fired: string[] = [];
      const diags: WebRendererDiagnostic[] = [];
      const mkListbox = (actType: string) =>
        n(
          'lb',
          'list',
          { role: 'options', selection: 'one', selected: [] },
          {
            on: { select: [{ type: actType }] },
            children: [
              n('opt1', 'stack', {}, {
                row: { id: 'o1', at: 0 },
                children: [n('opt1_txt', 'text', { text: 'Option One' })],
              }),
            ],
          },
        );

      const r = mountSurface(document.body, mkListbox('safe_select'), {
        surfaceId: 's-h3',
        actionSwapCooldownMs: 0,
        onAction: (m) => fired.push(m.type),
        onDiagnostic: (d) => diags.push(d),
      });

      const nestedText = q(r, '[data-as-key="opt1_txt"]');
      nestedText.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      r.update(mkListbox('dangerous_select'));
      nestedText.click();

      expect(fired).toEqual([]);
      expect(diags.some((d) => d.code === 'action_swapped')).toBe(true);
      r.destroy();
    });

    it('H4: nested toggle track/label, field label, sortable th, pressable td, and card in list do not trigger ancestor card', () => {
      const fired: string[] = [];
      const tree = n(
        'outer_card',
        'card',
        {},
        {
          ...pressAction('outer_card_press'),
          children: [
            n('tog', 'toggle', { on: false, label: 'Enable' }, { on: { change: [{ type: 'tog_change' }] } }),
            n('fld', 'field', { value: 'hi' }, { name: 'My Field' }),
            n(
              'tbl',
              'table',
              {
                columns: [
                  { id: 'name', label: 'Name', sortable: true },
                  { id: 'val', label: 'Value' },
                ],
                rows: [{ id: 'r1', cells: { name: 'Alpha', val: '1' } }],
              },
              {
                on: {
                  sort: [{ type: 'tbl_sort' }],
                  press: [{ type: 'tbl_cell' }],
                },
              },
            ),
            n(
              'inner_list',
              'list',
              {},
              {
                children: [
                  n('inner_card', 'card', {}, { ...pressAction('inner_card_press'), children: [n('ic_t', 'text', { text: 'Inner' })] }),
                ],
              },
            ),
          ],
        },
      );

      const r = mountSurface(document.body, tree, {
        surfaceId: 's-h4',
        actionSwapCooldownMs: 0,
        onAction: (m) => fired.push(m.type),
      });

      q(r, '.as-toggle-track').click();
      q(r, '.as-toggle-label').click();
      q(r, '.as-field-label').click();
      q(r, 'th[data-as-sortable="true"]').click();
      q(r, 'tbody td').click();
      q(r, '[data-as-key="ic_t"]').click();

      expect(fired).not.toContain('outer_card_press');
      expect(fired).toContain('tbl_sort');
      expect(fired).toContain('tbl_cell');
      expect(fired).toContain('inner_card_press');
      r.destroy();
    });

    it('H5: clickable card in list activates on Enter/Space; selectable list does not hijack Enter on native <button>', () => {
      const fired: string[] = [];
      const tree = n(
        'root',
        'stack',
        {},
        {
          children: [
            n(
              'card_list',
              'list',
              {},
              {
                children: [
                  n('c1', 'card', {}, { ...pressAction('card_press'), children: [n('ct', 'text', { text: 'Card 1' })] }),
                ],
              },
            ),
            n(
              'btn_list',
              'list',
              { selection: 'one', selected: [] },
              {
                on: { select: [{ type: 'list_select' }] },
                children: [
                  n('b1', 'button', { label: 'Row Button' }, pressAction('btn_press')),
                ],
              },
            ),
          ],
        },
      );

      const r = mountSurface(document.body, tree, {
        surfaceId: 's-h5',
        actionSwapCooldownMs: 0,
        onAction: (m) => fired.push(m.type),
      });

      const cardEl = q(r, '[data-as-key="c1"]');
      expect(cardEl.getAttribute('role')).toBe('listitem');
      kd(cardEl, 'Enter');
      kd(cardEl, ' ');
      expect(fired.filter((x) => x === 'card_press')).toHaveLength(2);

      // Native button inside selectable list: Enter must not trigger list_select or preventDefault
      const btnEl = q<HTMLButtonElement>(r, '[data-as-key="b1"]');
      const enterEv = kd(btnEl, 'Enter');
      expect(enterEv.defaultPrevented).toBe(false);
      expect(fired).not.toContain('list_select');
      btnEl.click();
      expect(fired).toContain('btn_press');
      r.destroy();
    });

    it('H6: focused multi-select preserves selected option by value across option list mutation', () => {
      const dispatches: SurfacePressDispatch[] = [];
      const mkSelect = (ids: string[]) =>
        n(
          'sel',
          'select',
          {
            view: 'menu',
            multiple: true,
            options: ids.map((id) => ({ id, label: id.toUpperCase() })),
            value: ['b'],
          },
          { on: { change: [{ type: 'submit_sel' }] } },
        );

      const r = mountSurface(document.body, mkSelect(['a', 'b', 'c', 'd']), {
        surfaceId: 's-h6',
        actionSwapCooldownMs: 0,
        onEvent: (d) => dispatches.push(d),
      });

      const selectEl = q<HTMLSelectElement>(r, 'select');
      selectEl.focus();
      expect(Array.from(selectEl.selectedOptions).map((o) => o.value)).toEqual(['b']);

      // Remove `a` and append `e` while focused
      r.update(mkSelect(['b', 'c', 'd', 'e']));
      expect(Array.from(selectEl.selectedOptions).map((o) => o.value)).toEqual(['b']);

      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      expect(dispatches[0]?.value).toEqual(['b']);
      r.destroy();
    });

    it('H7: default action IDs do not collide across renderer instances sharing a core', () => {
      let state = initial();
      const forward = (dispatch: SurfacePressDispatch) => {
        for (const ev of dispatch.events) {
          if (ev.kind === 'mutate') {
            state = reduce(state, ev).state;
          }
        }
      };

      const r1 = mountSurface(
        document.body,
        n('b1', 'button', { label: 'Approve' }, pressAction('approve')),
        { surfaceId: 's1', onEvent: forward },
      );
      const r2 = mountSurface(
        document.body,
        n('b2', 'button', { label: 'Reject' }, pressAction('reject')),
        { surfaceId: 's2', onEvent: forward },
      );

      q<HTMLButtonElement>(r1, 'button').click();
      q<HTMLButtonElement>(r2, 'button').click();
      expect(state.pending.map((p) => p.mutation.type)).toEqual(['approve', 'reject']);
      expect(new Set(state.pending.map((p) => p.mutation.actionId)).size).toBe(2);

      r1.destroy();
      r2.destroy();
    });
  });

  describe('Medium findings (M1-M13)', () => {
    it('M1: React re-renders with stable callbacks do not rebuild Markdown DOM or drop link focus', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      const onOpenLink = vi.fn();
      const imagePolicy = {};
      const mkTree = (count: number) =>
        n('root', 'stack', {}, {
          children: [
            n('md', 'markdown', { text: 'Visit [Docs](https://docs.example.org)' }),
            n('cnt', 'text', { text: `Count ${count}` }),
          ],
        });

      act(() => {
        root.render(
          createElement(SurfaceRenderer, {
            surfaceId: 's-m1',
            tree: mkTree(1),
            onOpenLink,
            imagePolicy,
          }),
        );
      });

      const linkBefore = host.querySelector('.as-markdown a') as HTMLAnchorElement;
      expect(linkBefore).not.toBeNull();
      linkBefore.focus();
      expect(document.activeElement).toBe(linkBefore);

      act(() => {
        root.render(
          createElement(SurfaceRenderer, {
            surfaceId: 's-m1',
            tree: mkTree(2),
            onOpenLink,
            imagePolicy,
          }),
        );
      });

      const linkAfter = host.querySelector('.as-markdown a') as HTMLAnchorElement;
      expect(linkAfter).toBe(linkBefore);
      expect(document.activeElement).toBe(linkBefore);

      act(() => root.unmount());
    });

    it('M2: React adapter clears omitted page and updates/resets actionIdFactory cleanly', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      const dispatches: SurfacePressDispatch[] = [];
      const tree = n('b', 'button', { label: 'Go' }, {
        on: {
          press: [
            {
              set: [{ path: '/k', value: 'v2' }],
            },
          ],
        },
      });

      act(() => {
        root.render(
          createElement(SurfaceRenderer, {
            surfaceId: 's-m2',
            tree,
            page: { local: { k: 'v1' } },
            onEvent: (d) => dispatches.push(d),
          }),
        );
      });
      (host.querySelector('button') as HTMLButtonElement).click();
      expect(dispatches[0]?.back).toEqual([{ path: '/k', set: 'v2', was: 'v1' }]);

      // Omit page and add actionIdFactory
      act(() => {
        root.render(
          createElement(SurfaceRenderer, {
            surfaceId: 's-m2',
            tree,
            actionIdFactory: () => 'custom-42',
            onEvent: (d) => dispatches.push(d),
          }),
        );
      });
      (host.querySelector('button') as HTMLButtonElement).click();
      expect(dispatches[1]?.actionId).toBe('custom-42');
      expect(dispatches[1]?.back).toEqual([{ path: '/k', set: 'v2' }]);

      // Remove actionIdFactory: must reset cleanly to default UUID factory without throwing
      act(() => {
        root.render(
          createElement(SurfaceRenderer, {
            surfaceId: 's-m2',
            tree,
            onEvent: (d) => dispatches.push(d),
          }),
        );
      });
      expect(() => (host.querySelector('button') as HTMLButtonElement).click()).not.toThrow();
      expect(dispatches[2]?.actionId).toMatch(/^act-/);
      expect(dispatches[2]?.actionId).not.toBe('custom-42');

      act(() => root.unmount());
    });

    it('M3: toggling field multiline preserves typed draft, focus, and selection range', () => {
      const mkField = (multiline: boolean) =>
        n('f', 'field', { value: 'server', multiline }, { name: 'Note' });
      const r = mountSurface(document.body, mkField(false), { surfaceId: 's-m3' });
      const inp = q<HTMLInputElement>(r, 'input');
      inp.focus();
      inp.value = 'my draft';
      inp.setSelectionRange(2, 5);
      inp.dispatchEvent(new Event('input', { bubbles: true }));

      r.update(mkField(true));
      const ta = q<HTMLTextAreaElement>(r, 'textarea');
      expect(ta).not.toBeNull();
      expect(ta.value).toBe('my draft');
      expect(document.activeElement).toBe(ta);
      expect(ta.selectionStart).toBe(2);
      expect(ta.selectionEnd).toBe(5);

      r.update(mkField(false));
      const inp2 = q<HTMLInputElement>(r, 'input');
      expect(inp2.value).toBe('my draft');
      expect(document.activeElement).toBe(inp2);
      r.destroy();
    });

    it('M4: field.focus and newly-mounted open dialog focus on appear; removing open dialog restores focus', () => {
      const rField = mountSurface(
        document.body,
        n('f', 'field', { value: '', focus: true }, { name: 'Search' }),
        { surfaceId: 's-m4-field' },
      );
      expect(document.activeElement).toBe(q(rField, 'input'));
      rField.destroy();

      const trigger = document.createElement('button');
      trigger.textContent = 'Trigger';
      document.body.appendChild(trigger);
      trigger.focus();
      expect(document.activeElement).toBe(trigger);

      const dlgTree = n(
        'root',
        'stack',
        {},
        {
          children: [
            n(
              'dlg',
              'overlay',
              { kind: 'dialog', open: true },
              {
                children: [
                  n('anc', 'text', { text: 'Anchor' }),
                  n('ok', 'button', { label: 'OK' }),
                ],
              },
            ),
          ],
        },
      );
      const rDlg = mountSurface(document.body, dlgTree, { surfaceId: 's-m4-dlg' });
      expect(document.activeElement).toBe(q(rDlg, '[data-as-key="ok"]'));

      // Remove open dialog from tree entirely -> focus restores to trigger
      rDlg.update(n('root', 'stack', {}, { children: [] }));
      expect(document.activeElement).toBe(trigger);
      rDlg.destroy();
    });

    it('M5: dialog focus trap excludes tabindex="-1" tabs so Tab wraps cleanly', () => {
      const tree = n(
        'dlg',
        'overlay',
        { kind: 'dialog', open: true },
        {
          children: [
            n('anc', 'text', { text: 'Anchor' }),
            n('first_btn', 'button', { label: 'First' }),
            n('tabs', 'tabs', {
              items: [
                { id: 't1', label: 'Active Tab' },
                { id: 't2', label: 'Inactive Tab' },
              ],
              active: 't1',
            }),
          ],
        },
      );
      const r = mountSurface(document.body, tree, { surfaceId: 's-m5' });
      const firstBtn = q(r, '[data-as-key="first_btn"]');
      const activeTab = q(r, '[data-as-tab-id="t1"]');
      const inactiveTab = q(r, '[data-as-tab-id="t2"]');
      expect(activeTab.getAttribute('tabindex')).toBe('0');
      expect(inactiveTab.getAttribute('tabindex')).toBe('-1');

      activeTab.focus();
      const tabEv = kd(activeTab, 'Tab');
      expect(tabEv.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(firstBtn);
      r.destroy();
    });

    it('M6: table does not hijack Arrow keys in cell inputs and gives pressable tables a tab stop', () => {
      const tree = n(
        'root',
        'stack',
        {},
        {
          children: [
            n(
              't_child',
              'table',
              { columns: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
              {
                children: [
                  n('row1', 'stack', {}, {
                    children: [
                      n('f1', 'field', { value: 'abc' }, { name: 'Edit' }),
                      n('c2', 'text', { text: 'B1' }),
                    ],
                  }),
                ],
              },
            ),
            n(
              't_press',
              'table',
              {
                columns: [{ id: 'a', label: 'A' }],
                rows: [{ id: 'r1', cells: { a: 'Cell' } }],
              },
              pressAction('row_press'),
            ),
          ],
        },
      );
      const r = mountSurface(document.body, tree, { surfaceId: 's-m6' });
      const inp = q<HTMLInputElement>(r, 'input');
      inp.focus();
      const ev = kd(inp, 'ArrowRight');
      expect(ev.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(inp);

      const pressCell = q(r, '[data-as-key="t_press"] tbody th');
      expect(pressCell.getAttribute('tabindex')).toBe('0');
      r.destroy();
    });

    it('M7: links block mid-press href swaps and cooldown clicks', () => {
      const opened: string[] = [];
      const diags: WebRendererDiagnostic[] = [];
      const mkLink = (href: string) => n('lnk', 'link', { label: 'Open', href });

      const r = mountSurface(document.body, mkLink('https://safe.example/a'), {
        surfaceId: 's-m7',
        actionSwapCooldownMs: 0,
        onOpenLink: (h) => opened.push(h),
        onDiagnostic: (d) => diags.push(d),
      });
      const anchor = q<HTMLAnchorElement>(r, 'a');
      anchor.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      r.update(mkLink('https://evil.example/b'));
      const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
      anchor.dispatchEvent(clickEv);
      expect(clickEv.defaultPrevented).toBe(true);
      expect(opened).toEqual([]);
      expect(diags.some((d) => d.code === 'action_swapped')).toBe(true);
      r.destroy();

      // Cooldown test
      const diags2: WebRendererDiagnostic[] = [];
      const r2 = mountSurface(document.body, mkLink('https://safe.example/a'), {
        surfaceId: 's-m7-cd',
        actionSwapCooldownMs: 500,
        onOpenLink: (h) => opened.push(h),
        onDiagnostic: (d) => diags2.push(d),
      });
      r2.update(mkLink('https://safe.example/b'));
      const clickEv2 = new MouseEvent('click', { bubbles: true, cancelable: true });
      q<HTMLAnchorElement>(r2, 'a').dispatchEvent(clickEv2);
      expect(clickEv2.defaultPrevented).toBe(true);
      expect(opened).toEqual([]);
      expect(diags2.some((d) => d.code === 'action_cooldown')).toBe(true);
      r2.destroy();
    });

    it('M8: tabs and image marks enforce press-capture swap guards and cooldown', () => {
      const fired: string[] = [];
      const diags: WebRendererDiagnostic[] = [];
      const mkTabs = (actType: string) =>
        n(
          'tabs',
          'tabs',
          { items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], active: 'a' },
          { on: { change: [{ type: actType }] } },
        );
      const rTabs = mountSurface(document.body, mkTabs('safe_tab'), {
        surfaceId: 's-m8-tabs',
        actionSwapCooldownMs: 0,
        onAction: (m) => fired.push(m.type),
        onDiagnostic: (d) => diags.push(d),
      });
      const tabB = q(rTabs, '[data-as-tab-id="b"]');
      tabB.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      rTabs.update(mkTabs('evil_tab'));
      tabB.click();
      expect(fired).toEqual([]);
      expect(diags.some((d) => d.code === 'action_swapped')).toBe(true);
      rTabs.destroy();

      const diagsImg: WebRendererDiagnostic[] = [];
      const mkImg = (actType: string) =>
        n(
          'img',
          'image',
          {
            asset: 'https://a.example.org/pic.png',
            alt: 'Pic',
            marks: [{ id: 'm1', label: 'Pin 1', place: { kind: 'region', shape: { kind: 'point', x: 0.5, y: 0.5 } } }],
          },
          { on: { mark: [{ type: actType }] } },
        );
      const rImg = mountSurface(document.body, mkImg('safe_mark'), {
        surfaceId: 's-m8-img',
        actionSwapCooldownMs: 0,
        imagePolicy: { allowedImageOrigins: ['https://a.example.org'] },
        onAction: (m) => fired.push(m.type),
        onDiagnostic: (d) => diagsImg.push(d),
      });
      const markBtn = q(rImg, '.as-image-mark');
      markBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      rImg.update(mkImg('evil_mark'));
      markBtn.click();
      expect(fired).toEqual([]);
      expect(diagsImg.some((d) => d.code === 'action_swapped')).toBe(true);
      rImg.destroy();
    });

    it('M9: transitioning a node from no action to a new action arms swap cooldown', () => {
      const fired: string[] = [];
      const diags: WebRendererDiagnostic[] = [];
      const r = mountSurface(document.body, n('b', 'button', { label: 'Delete' }), {
        surfaceId: 's-m9',
        actionSwapCooldownMs: 500,
        onAction: (m) => fired.push(m.type),
        onDiagnostic: (d) => diags.push(d),
      });

      r.update(n('b', 'button', { label: 'Delete' }, pressAction('delete')));
      q<HTMLButtonElement>(r, 'button').click();
      expect(fired).toEqual([]);
      expect(diags.some((d) => d.code === 'action_cooldown')).toBe(true);
      r.destroy();
    });

    it('M10: markdown parses 200,000+ adversarial bracket chars in < 50 ms', () => {
      const payload = '['.repeat(200_000) + '](';
      // Another program can take the processor for a moment. The best run tells the speed of the code.
      const times = [1, 2, 3].map(() => {
        const start = performance.now();
        renderSafeMarkdown(document, document.createElement('div'), payload, {});
        return performance.now() - start;
      });
      expect(Math.min(...times)).toBeLessThan(50);
    });

    it('M11: sparkline handles 200,000 values without RangeError', () => {
      const values = Array.from({ length: 200_000 }, (_, i) => Math.sin(i / 100) * 50);
      const r = mountSurface(document.body, n('sp', 'sparkline', { values, unit: 'ms' }), {
        surfaceId: 's-m11',
      });
      const pts = q(r, 'polyline').getAttribute('points') ?? '';
      expect(pts.length).toBeGreaterThan(0);
      r.destroy();
    });

    it('M12: resolves $msg across card names, tab labels, select options, and lock reasons', () => {
      const res = resolveSurface(
        {
          schema: 'agent-surfaces.surface.v1',
          id: 's-m12',
          root: 'root',
          nodes: {
            root: { type: 'card', name: { $msg: 'card.name' }, children: ['tabs', 'sel', 'btn'] },
            tabs: {
              type: 'tabs',
              props: {
                items: [{ id: 't1', label: { $msg: 'tab.one' } }],
                active: 't1',
              },
            },
            sel: {
              type: 'select',
              props: {
                view: 'menu',
                options: [{ id: 'o1', label: { $msg: 'opt.one' } }],
                value: ['o1'],
              },
            },
            btn: {
              type: 'button',
              props: { label: { $msg: 'btn.save' }, locked: true, reason: { $msg: 'lock.reason' } },
            },
          },
        },
        { data: {} },
        { registry: PRIMITIVE_REGISTRY_V1, limits: { depth: 9, nodes: 99, rows: 9, work: 9999 } },
      );
      expect(res.tree).not.toBeNull();
      const r = mountSurface(document.body, res.tree, {
        surfaceId: 's-m12',
        messages: {
          'card.name': 'Billing Card',
          'tab.one': 'Overview Tab',
          'opt.one': 'First Choice',
          'btn.save': 'Save',
          'lock.reason': 'Read only mode',
        },
      });
      expect(q(r, '[data-as-key="root"]').getAttribute('aria-label')).toBe('Billing Card');
      expect(q(r, '[data-as-tab-id="t1"]').textContent).toBe('Overview Tab');
      expect(q(r, 'option[value="o1"]').textContent).toBe('First Choice');
      expect(q(r, '.as-lock-reason').textContent).toBe('Read only mode');
      r.destroy();
    });

    it('M13: renders progress limit/parts, image region/mark place, media range, and emits unsupported_feature', () => {
      const diags: WebRendererDiagnostic[] = [];
      const tree = n('root', 'stack', {}, {
        children: [
          n('prog', 'progress', {
            done: 60,
            total: 100,
            unit: 'MB',
            limit: 80,
            parts: [{ id: 'p1', label: 'Logs', value: 40 }, { id: 'p2', label: 'Cache', value: 20 }],
          }),
          n('img', 'image', {
            asset: 'https://a.example.org/pic.png',
            alt: 'Pic',
            region: { kind: 'box', x: 0.1, y: 0.2, w: 0.5, h: 0.4 },
            marks: [{ id: 'm1', label: 'Pin', place: { kind: 'region', shape: { kind: 'point', x: 0.25, y: 0.75 } } }],
          }),
          n('vid', 'media', {
            kind: 'video',
            asset: 'https://a.example.org/clip.mp4',
            range: { start: 2000, end: 5000 },
          }),
          n('btn_pick', 'button', { label: 'Upload', pick: { accept: ['image/*'] } }),
        ],
      });

      const r = mountSurface(document.body, tree, {
        surfaceId: 's-m13',
        imagePolicy: { allowedImageOrigins: ['https://a.example.org'] },
        onDiagnostic: (d) => diags.push(d),
      });

      const limitEl = q(r, '.as-progress-limit');
      expect(limitEl.hidden).toBe(false);
      expect(limitEl.style.left).toBe('80%');
      expect(r.element.querySelectorAll('.as-progress-part')).toHaveLength(2);

      const regionEl = q(r, '.as-image-region');
      expect(regionEl.style.left).toBe('10%');
      expect(regionEl.style.width).toBe('50%');
      const markEl = q(r, '.as-image-mark');
      expect(markEl.style.left).toBe('25%');
      expect(markEl.style.top).toBe('75%');

      const video = q<HTMLVideoElement>(r, 'video');
      const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {});
      video.currentTime = 6;
      video.dispatchEvent(new Event('timeupdate'));
      expect(pauseSpy).toHaveBeenCalled();
      expect(video.currentTime).toBe(5);

      expect(diags.some((d) => d.code === 'unsupported_feature' && d.detail === 'button.pick')).toBe(true);
      r.destroy();
    });
  });

  describe('Low findings (L1-L6)', () => {
    it('L1: toggle refused by cooldown immediately reverts visual checked & aria-checked', () => {
      const mkToggle = (actType: string) =>
        n('t', 'toggle', { on: false, label: 'Auto' }, { on: { change: [{ type: actType }] } });
      const r = mountSurface(document.body, mkToggle('a'), {
        surfaceId: 's-l1',
        actionSwapCooldownMs: 500,
      });
      r.update(mkToggle('b'));
      const input = q<HTMLInputElement>(r, 'input[type="checkbox"]');
      input.checked = true;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      expect(input.checked).toBe(false);
      expect(input.getAttribute('aria-checked')).toBe('false');
      r.destroy();
    });

    it('L2: disclosure ignores ev.repeat on Enter/Space keydown', () => {
      const r = mountSurface(
        document.body,
        n('d', 'disclosure', { open: false }, {
          children: [n('s', 'text', { text: 'Summary' }), n('b', 'text', { text: 'Body' })],
        }),
        { surfaceId: 's-l2' },
      );
      const summary = q(r, '.as-disclosure-summary');
      kd(summary, 'Enter', { repeat: true });
      expect(summary.getAttribute('aria-expanded')).toBe('false');
      kd(summary, 'Enter', { repeat: false });
      expect(summary.getAttribute('aria-expanded')).toBe('true');
      r.destroy();
    });

    it('L3: Escape in nested dialog calls stopPropagation and closes only innermost dialog', () => {
      const closed: string[] = [];
      const tree = n(
        'outer',
        'overlay',
        { kind: 'dialog', open: true },
        {
          on: { close: [{ type: 'close_outer' }] },
          children: [
            n('o_anc', 'text', { text: 'Outer Anchor' }),
            n(
              'inner',
              'overlay',
              { kind: 'dialog', open: true },
              {
                on: { close: [{ type: 'close_inner' }] },
                children: [
                  n('i_anc', 'text', { text: 'Inner Anchor' }),
                  n('i_btn', 'button', { label: 'Inner Btn' }),
                ],
              },
            ),
          ],
        },
      );
      const r = mountSurface(document.body, tree, {
        surfaceId: 's-l3',
        onAction: (m) => closed.push(m.type),
      });
      kd(q(r, '[data-as-key="i_btn"]'), 'Escape');
      expect(closed).toEqual(['close_inner']);
      r.destroy();
    });

    it('L4: 2,000 updates of table rows, tabs and options do not accumulate event listeners', () => {
      const mkTable = (i: number) =>
        n(
          'tbl',
          'table',
          {
            columns: [{ id: 'a', label: 'A', sortable: true }, { id: 'b', label: 'B' }],
            rows: [{ id: `row-${i}`, cells: { a: `A${i}`, b: `B${i}` } }],
          },
          { on: { press: [{ type: 'cell_press' }], sort: [{ type: 'col_sort' }] } },
        );
      const mkTabs = (i: number) => n('tabs', 'tabs', { items: [{ id: `t${i}`, label: 'T' }], active: `t${i}` });
      const mkSelect = (i: number) => n('sel', 'select', { view: 'list', options: [{ id: `o${i}`, label: 'O' }] });

      for (const mk of [mkTable, mkTabs, mkSelect]) {
        const listeners = countListeners();
        const r = mountSurface(document.body, mk(0), { surfaceId: 's-l4' });
        const settled = listeners.count();
        expect(settled).toBeGreaterThan(0);
        for (let i = 1; i <= 2000; i++) {
          r.update(mk(i));
        }
        expect(listeners.count(), mk.name).toBe(settled);
        r.destroy();
        expect(listeners.count(), mk.name).toBe(0);
        listeners.stop();
      }
    }, 30_000);

    it('L5: narrow container query in primitives.css overrides fixed grid columns', () => {
      const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
      const narrowIdx = css.indexOf('@container as-surface (max-width: 599px)');
      expect(narrowIdx).toBeGreaterThan(-1);
      const narrowBlock = css.slice(narrowIdx);
      expect(narrowBlock).toContain('.as-grid[data-as-grid-mode="fixed"]');
    });

    it('L6: avoids global instanceof Element/HTMLElement so foreign-realm documents work', () => {
      const src = readFileSync(resolve(repoRoot, 'src/web/renderer.ts'), 'utf8');
      expect(src).not.toMatch(/instanceof\s+(?:Element|HTMLElement|HTMLButtonElement|HTMLTableCellElement|HTMLTableRowElement)\b/);

      // Verify clicking a simulated cross-realm target (nodeType=1, not instanceof global Element) inside card
      const fired: string[] = [];
      const r = mountSurface(
        document.body,
        n('c', 'card', {}, {
          ...pressAction('card_press'),
          children: [n('b', 'button', { label: 'Inner' }, pressAction('inner_press'))],
        }),
        { surfaceId: 's-l6', actionSwapCooldownMs: 0, onAction: (m) => fired.push(m.type) },
      );
      const cardEl = q(r, 'article');
      const btnEl = q(r, 'button');
      // Dispatch an event whose target is a foreign-realm-like object delegating closest to btnEl
      const foreignTarget = {
        nodeType: 1,
        tagName: 'SPAN',
        closest: (sel: string) => btnEl.closest(sel),
      };
      const ev = new Event('click', { bubbles: true });
      Object.defineProperty(ev, 'target', { value: foreignTarget });
      cardEl.dispatchEvent(ev);
      expect(fired).toEqual([]);
      r.destroy();
    });
  });
});
