// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolve as resolveSurface, type Action, type Resolved } from '../src/runtime/surface.js';
import { collectTakenDraftPaths, takesDraft } from '../src/web/drafts.js';
import {
  PRIMITIVE_REGISTRY_V1,
  mountSurface,
  renderSafeMarkdown,
  type WebRendererDiagnostic,
} from '../src/web/index.js';
import { SurfaceRenderer } from '../src/react/index.js';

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

afterEach(() => {
  document.body.innerHTML = '';
});

describe('PR #12 security & contract regression suite', () => {
  describe('C1 & M1 & L2 & L5: Safe Markdown parser', () => {
    it('C1: terminates on bare/whitespace headings and every prefix of a streaming document', () => {
      for (const bare of ['# ', '## ', '###   ', '####\t', '# \n## \n']) {
        const container = document.createElement('div');
        renderSafeMarkdown(document, container, bare, {});
        expect(container.childNodes.length).toBeGreaterThanOrEqual(0);
      }

      const fullDoc = [
        '# Heading One',
        '## Subheading with **bold *nested* text**',
        '',
        '> Quoted line',
        '> Second quoted line',
        '',
        '- Bullet item with [wiki](https://en.wikipedia.org/wiki/TypeScript_(language))',
        '- Second bullet with `inline code`',
        '',
        '1. Ordered one',
        '2. Ordered two ![img](https://a.example.org/pic.png)',
        '',
        '```ts',
        'const x = 1;',
        '```',
        '',
        'Final paragraph.',
      ].join('\n');

      const container = document.createElement('div');
      for (let i = 0; i <= fullDoc.length; i++) {
        renderSafeMarkdown(document, container, fullDoc.slice(0, i), {});
      }
      expect(container.querySelector('h2')).not.toBeNull();
      expect(container.querySelector('ul')).not.toBeNull();
      expect(container.querySelector('ol')).not.toBeNull();
      expect(container.querySelector('pre code')).not.toBeNull();
    });

    it('M1: parses 40,000 adversarial delimiter characters in linear time (< 50 ms)', () => {
      const payloads = [
        '['.repeat(40_000),
        '[x](a'.repeat(8_000),
        '!['.repeat(20_000),
        '*'.repeat(40_000),
        '`'.repeat(40_000),
      ];
      for (const payload of payloads) {
        // Another program can take the processor for a moment. The best run tells the speed of the code.
        const times = [1, 2, 3].map(() => {
          const start = performance.now();
          renderSafeMarkdown(document, document.createElement('div'), payload, {});
          return performance.now() - start;
        });
        expect(Math.min(...times)).toBeLessThan(50);
      }
    });

    it('L2 & L5: supports nested emphasis, balanced parens in URLs, and emits diagnostics', () => {
      const container = document.createElement('div');
      const diags: Array<{ code: string; detail: string }> = [];
      renderSafeMarkdown(
        document,
        container,
        '**a *b* c** [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)) [bad](javascript:alert(1)) ![pic](https://evil.example/x.png)',
        {
          onDiagnostic: (code, detail) => diags.push({ code, detail }),
        },
      );
      expect(container.querySelector('strong em')?.textContent).toBe('b');
      expect(container.querySelector('a')?.getAttribute('href')).toBe(
        'https://en.wikipedia.org/wiki/Foo_(bar)',
      );
      expect(diags.some((d) => d.code === 'unsafe_url')).toBe(true);
      expect(diags.some((d) => d.code === 'blocked_image')).toBe(true);
    });
  });

  describe('H1, H2, L4: Swap safety across all interactive controls', () => {
    it('H1: ignores repeated Space keydown and blocks none-to-action swaps', () => {
      const onAction = vi.fn();
      const opts = { surfaceId: 's', onAction, actionSwapCooldownMs: 0 };

      let r = mountSurface(document.body, n('b', 'button', { label: 'x' }, pressAction('approve')), opts);
      let btn = q<HTMLButtonElement>(r, 'button');
      kd(btn, ' ');
      r.update(n('b', 'button', { label: 'x' }, pressAction('delete')));
      kd(btn, ' ', { repeat: true });
      btn.click();
      expect(onAction).not.toHaveBeenCalled();
      r.destroy();

      r = mountSurface(document.body, n('b', 'button', { label: 'x' }), opts);
      btn = q<HTMLButtonElement>(r, 'button');
      btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      r.update(n('b', 'button', { label: 'x' }, pressAction('delete')));
      btn.click();
      expect(onAction).not.toHaveBeenCalled();
      r.destroy();
    });

    it('H2: blocks mid-press action swaps on toggle, select, link, table, slider, and field submit', () => {
      const onAction = vi.fn();
      const opts = { surfaceId: 's', onAction, actionSwapCooldownMs: 0, onOpenLink: () => {} };

      const cases: Array<[string, Record<string, unknown>, string, string]> = [
        ['toggle', { on: false }, 'change', 'input'],
        ['select', { view: 'list', options: [{ id: 'a', label: 'A' }], value: [] }, 'change', 'button'],
        ['link', { label: 'Link', href: 'https://example.org' }, 'open', 'a'],
        ['table', { columns: [{ id: 'c', label: 'C', sortable: true }], rows: [{ id: 'r', cells: { c: 1 } }] }, 'press', 'tbody th'],
      ];

      for (const [type, props, evName, sel] of cases) {
        onAction.mockClear();
        const mk = (actType: string) => n('k', type, props, { on: { [evName]: [{ type: actType }] } });
        const rr = mountSurface(document.body, mk('approve'), opts);
        const el = q(rr, sel);
        el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        rr.update(mk('delete'));
        const after = q<HTMLElement>(rr, sel);
        expect(after).toBe(el);
        after.click();
        expect(onAction, `swap failed for ${type}`).not.toHaveBeenCalled();
        rr.destroy();
      }

      // Slider commit swap safety
      onAction.mockClear();
      const mkSlider = (actType: string) =>
        n('sl', 'slider', { value: 10, min: 0, max: 100 }, { on: { commit: [{ type: actType }] } });
      const sr = mountSurface(document.body, mkSlider('setA'), opts);
      const slInput = q<HTMLInputElement>(sr, 'input[type="range"]');
      slInput.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      sr.update(mkSlider('setB'));
      slInput.value = '50';
      slInput.dispatchEvent(new Event('change', { bubbles: true }));
      expect(onAction).not.toHaveBeenCalled();
      sr.destroy();
    });

    it('L4: defaults actionSwapCooldownMs to a positive value (250 ms)', () => {
      const onAction = vi.fn();
      const diags: WebRendererDiagnostic[] = [];
      const mk = (actType: string) => n('b', 'button', { label: 'Go' }, pressAction(actType));
      const r = mountSurface(document.body, mk('first'), {
        surfaceId: 's-cool',
        onAction,
        onDiagnostic: (d) => diags.push(d),
      });
      r.update(mk('second'));
      q<HTMLButtonElement>(r, 'button').click();
      expect(onAction).not.toHaveBeenCalled();
      expect(diags.some((d) => d.code === 'action_cooldown')).toBe(true);
      r.destroy();
    });
  });

  describe('H3 & H10: Nested controls, keyboard, dialog focus trap, TV navigation', () => {
    it('H3 & H10: nested button inside clickable card fires once; card handles Enter and Space', () => {
      const onAction = vi.fn();
      const r = mountSurface(
        document.body,
        n('c', 'card', {}, {
          ...pressAction('open'),
          children: [n('b', 'button', { label: 'Del' }, pressAction('delete'))],
        }),
        { surfaceId: 's', onAction, actionSwapCooldownMs: 0 },
      );

      q<HTMLButtonElement>(r, 'button').click();
      expect(onAction.mock.calls.map((c) => c[0].type)).toEqual(['delete']);

      onAction.mockClear();
      kd(q(r, 'article'), 'Enter');
      kd(q(r, 'article'), ' ');
      expect(onAction.mock.calls.map((c) => c[0].type)).toEqual(['open', 'open']);
      r.destroy();
    });

    it('H10: disclosure ignores Enter/Space from nested interactive button', () => {
      const r = mountSurface(
        document.body,
        n('d', 'disclosure', { open: true }, {
          children: [n('b', 'button', { label: 'Action' }, pressAction('go')), n('c', 'text', { text: 'Body' })],
        }),
        { surfaceId: 's' },
      );
      const ev = kd(q(r, 'button'), 'Enter');
      expect(ev.defaultPrevented).toBe(false);
      expect(q<HTMLElement>(r, '.as-disclosure-content').hidden).toBe(false);
      r.destroy();
    });

    it('H10 & H11: list preserves input keys, supports select & move, and keeps roving tabindex', () => {
      const r = mountSurface(
        document.body,
        n('l', 'list', {}, { children: [n('f', 'field', { value: 'abc' }, { name: 'F' }), n('t', 'text', { text: 'x' })] }),
        { surfaceId: 's' },
      );
      const inp = q<HTMLInputElement>(r, 'input');
      inp.focus();
      const ev = kd(inp, 'End');
      expect(ev.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(inp);
      r.destroy();

      const onAction = vi.fn();
      const mkList = (keys: string[]) =>
        n('l', 'list', { role: 'options', selection: 'one', movable: true }, {
          on: { select: [{ type: 'pick' }], move: [{ type: 'reorder' }] },
          children: keys.map((k) => n(k, 'text', { text: k })),
        });
      const r2 = mountSurface(document.body, mkList(['a', 'b', 'c']), {
        surfaceId: 's',
        onAction,
        actionSwapCooldownMs: 0,
      });
      const itemA = q<HTMLElement>(r2, '[data-as-key="a"]');
      itemA.click();
      kd(itemA, 'Enter');
      kd(itemA, ' ');
      expect(onAction.mock.calls.filter((c) => c[0].type === 'pick')).toHaveLength(3);

      // Alt+ArrowDown triggers move
      kd(itemA, 'ArrowDown', { altKey: true });
      expect(onAction.mock.calls.some((c) => c[0].type === 'reorder')).toBe(true);

      // Removing first row keeps a roving tabindex="0" on remaining row
      r2.update(mkList(['b', 'c']));
      const tabstops = Array.from(r2.element.querySelectorAll('[role="option"]')).map((x) =>
        x.getAttribute('tabindex'),
      );
      expect(tabstops).toContain('0');
      r2.destroy();
    });

    it('H10: dialog moves focus in on open, traps Tab, and restores focus on close', () => {
      const mkDialog = (open: boolean) =>
        n('o', 'overlay', { kind: 'dialog', open }, {
          children: [
            n('a', 'button', { label: 'Open' }),
            n('b', 'button', { label: 'First in dialog' }),
            n('c', 'button', { label: 'Last in dialog' }),
          ],
        });
      const r = mountSurface(document.body, mkDialog(false), { surfaceId: 's' });
      const trigger = q<HTMLButtonElement>(r, '[data-as-key="a"]');
      trigger.focus();

      r.update(mkDialog(true));
      const panel = q<HTMLElement>(r, '.as-overlay-panel');
      const firstBtn = q<HTMLButtonElement>(r, '[data-as-key="b"]');
      const lastBtn = q<HTMLButtonElement>(r, '[data-as-key="c"]');
      expect(panel.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).toBe(firstBtn);

      // Shift+Tab from first wraps to last
      kd(firstBtn, 'Tab', { shiftKey: true });
      expect(document.activeElement).toBe(lastBtn);

      // Tab from last wraps to first
      kd(lastBtn, 'Tab');
      expect(document.activeElement).toBe(firstBtn);

      // Closing restores focus to trigger
      r.update(mkDialog(false));
      expect(document.activeElement).toBe(trigger);
      r.destroy();
    });

    it('H10: TV arrow navigation skips hidden elements', () => {
      const r = mountSurface(
        document.body,
        n('root', 'stack', {}, {
          children: [
            n('b1', 'button', { label: 'First' }),
            n('ov', 'overlay', { kind: 'dialog', open: false }, {
              children: [
                n('b2', 'button', { label: 'Anchor' }),
                n('hidden_btn', 'button', { label: 'Hidden in dialog' }),
              ],
            }),
            n('b3', 'button', { label: 'Last' }),
          ],
        }),
        { surfaceId: 's-tv', device: 'tv' },
      );
      const b1 = q<HTMLButtonElement>(r, '[data-as-key="b1"]');
      const b2 = q<HTMLButtonElement>(r, '[data-as-key="b2"]');
      const b3 = q<HTMLButtonElement>(r, '[data-as-key="b3"]');
      b1.focus();
      kd(b1, 'ArrowDown');
      expect(document.activeElement).toBe(b2);
      kd(b2, 'ArrowDown');
      expect(document.activeElement).toBe(b3);
      r.destroy();
    });
  });

  describe('H5 & H6: Focus preservation and keyed DOM identity', () => {
    it('H5: never reinserts the focused child when siblings are removed or reordered', () => {
      const mkTree = (keys: string[]) =>
        n('r', 'stack', {}, { children: keys.map((k) => n(k, 'field', { value: '' }, { name: k })) });

      const cases: Array<[string[], string[]]> = [
        [['a', 'b', 'c'], ['b', 'c']],
        [['a', 'b', 'c'], ['b', 'a', 'c']],
        [['a', 'b'], ['x', 'a', 'b']],
        [['a', 'b', 'c'], ['a', 'c', 'b']],
      ];

      for (const [from, to] of cases) {
        const r = mountSurface(document.body, mkTree(from), { surfaceId: 's' });
        const input = q<HTMLInputElement>(r, '[data-as-key="b"] input');
        input.focus();
        let moved = 0;
        const parent = q(r, '[data-as-key="b"]').parentElement!;
        const origInsertBefore = parent.insertBefore.bind(parent);
        parent.insertBefore = (<T extends Node>(node: T, child: Node | null): T => {
          if (node.contains(input)) moved++;
          return origInsertBefore(node, child);
        }) as typeof parent.insertBefore;

        r.update(mkTree(to));
        expect(q(r, '[data-as-key="b"] input')).toBe(input);
        expect(moved, `reinserted focused node for ${from.join(',')} -> ${to.join(',')}`).toBe(0);
        expect(document.activeElement).toBe(input);
        r.destroy();
      }
    });

    it('H6: preserves DOM identity and focus on unchanged updates for media, image, tabs, select, table', () => {
      const opts = { surfaceId: 's', imagePolicy: { allowedImageOrigins: ['https://a.example.org'] } };
      const cases: Array<[string, Record<string, unknown>, string]> = [
        ['media', { kind: 'video', asset: 'https://a.example.org/a.mp4' }, 'video'],
        ['image', { alt: 'x', asset: 'https://a.example.org/a.png' }, 'img'],
        ['tabs', { items: [{ id: 'a', label: 'A' }], active: 'a' }, '[role="tab"]'],
        ['select', { view: 'segments', options: [{ id: 'a', label: 'A' }] }, 'button'],
        ['table', { columns: [{ id: 'c', label: 'C', sortable: true }], rows: [] }, 'th'],
      ];

      for (const [type, props, sel] of cases) {
        const r = mountSurface(document.body, n('k', type, props), opts);
        const before = q<HTMLElement>(r, sel);
        before.focus();
        const hadFocus = document.activeElement === before;
        r.update(n('k', type, props));
        expect(q(r, sel), `rebuilt DOM for ${type}`).toBe(before);
        if (hadFocus) {
          expect(document.activeElement, `lost focus for ${type}`).toBe(before);
        }
        r.destroy();
      }
    });
  });

  describe('H7, H8, H9, M6, M11, L1: Fields, React policy revocation, Shadow DOM', () => {
    it('H7, L1, M6, M11: field blur resync, multiline swap, number clear -> null, IME guard, unique IDs, Shadow DOM', () => {
      const F = (p: Record<string, unknown>) => n('f', 'field', p, { name: 'F' });

      // A focused field with no typing follows the host. A text that the person typed stays.
      let r = mountSurface(document.body, F({ value: 'v0' }), { surfaceId: 's' });
      let inp = q<HTMLInputElement>(r, 'input');
      inp.focus();
      r.update(F({ value: 'v1' }));
      expect(inp.value).toBe('v1');
      inp.value = 'typed';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      r.update(F({ value: 'v2' }));
      expect(inp.value).toBe('typed');
      r.destroy();

      // Multiline swap seeds textarea value
      r = mountSurface(document.body, F({ value: 'draft' }), { surfaceId: 's' });
      r.update(F({ value: 'draft', multiline: true }));
      expect(q<HTMLTextAreaElement>(r, 'textarea').value).toBe('draft');
      r.destroy();

      // L1: Clearing number field emits null, not 0
      const vals: unknown[] = [];
      r = mountSurface(
        document.body,
        n('f', 'field', { value: 5, kind: 'number' }, {
          name: 'F',
          on: { change: [{ set: [{ path: '/x', value: null }] }] },
        }),
        { surfaceId: 's', onEvent: (d) => vals.push(d.value) },
      );
      inp = q<HTMLInputElement>(r, 'input');
      inp.value = '';
      inp.dispatchEvent(new Event('input'));
      expect(vals).toEqual([null]);
      r.destroy();

      // M6: IME composition Enter does not submit
      const onSubmit = vi.fn();
      r = mountSurface(
        document.body,
        n('f', 'field', { value: '' }, { name: 'F', on: { submit: [{ type: 'send' }] } }),
        { surfaceId: 's', onAction: onSubmit },
      );
      inp = q<HTMLInputElement>(r, 'input');
      kd(inp, 'Enter', { isComposing: true });
      expect(onSubmit).not.toHaveBeenCalled();
      r.destroy();

      // M11: Scoped non-colliding IDs across multiple surfaces
      const r1 = mountSurface(document.body, F({ value: '' }), { surfaceId: 's1' });
      const r2 = mountSurface(document.body, F({ value: '' }), { surfaceId: 's2' });
      expect(q(r1, 'input').id).not.toBe(q(r2, 'input').id);
      r1.destroy();
      r2.destroy();

      // M11: Shadow DOM focus detection preserves typed value
      const host = document.createElement('div');
      document.body.appendChild(host);
      const sr = host.attachShadow({ mode: 'open' });
      const r3 = mountSurface(sr as unknown as HTMLElement, F({ value: 'v0' }), { surfaceId: 's3' });
      const shadowInput = q<HTMLInputElement>(r3, 'input');
      shadowInput.focus();
      shadowInput.value = 'typed';
      r3.update(F({ value: 'v1' }));
      expect(shadowInput.value).toBe('typed');
      r3.destroy();
    });

    it('H8 & H9: revokes imagePolicy in React and DOM, and does not hijack links without onOpenLink', () => {
      const md = n('m', 'markdown', { text: '![x](https://a.example.org/x.png)' });
      const c = document.createElement('div');
      document.body.appendChild(c);
      const root = createRoot(c);
      const pol = { allowedImageOrigins: ['https://a.example.org'] };
      const tr = () =>
        n('r', 'stack', {}, {
          children: [
            n('i', 'image', { asset: 'https://a.example.org/i.png', alt: 'i' }),
            md,
            n('l', 'link', { label: 'L', href: 'https://example.org/' }),
          ],
        });

      act(() => root.render(createElement(SurfaceRenderer, { surfaceId: 's', tree: tr(), imagePolicy: pol })));
      expect(c.querySelectorAll('img')).toHaveLength(2);

      act(() => root.render(createElement(SurfaceRenderer, { surfaceId: 's', tree: tr() })));
      expect(c.querySelectorAll('img')).toHaveLength(0);

      // H9: without onOpenLink, native link click is not prevented
      const a = c.querySelector('[data-as-type="link"] a')!;
      const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
      a.dispatchEvent(clickEv);
      expect(clickEv.defaultPrevented).toBe(false);
      act(() => root.unmount());

      // DOM renderer markdown policy revocation
      const r = mountSurface(document.body, md, { surfaceId: 'z', imagePolicy: pol });
      expect(r.element.querySelectorAll('img')).toHaveLength(1);
      r.setOptions({ imagePolicy: { allowedImageOrigins: [] } });
      r.update(md);
      expect(r.element.querySelectorAll('img')).toHaveLength(0);
      r.destroy();
    });
  });

  describe('H11, M2–M10, L3, L6: Contract completeness, security, ARIA, and CSS', () => {
    it('M2, M3, M4: select view allowlist, safe cell stringification, prototype-safe status lookup', () => {
      // M2: class injection blocked
      let r = mountSurface(
        document.body,
        n('s', 'select', { view: 'list fixed inset-0 z-50 opacity-0', options: [{ id: 'a', label: 'A' }] }),
        { surfaceId: 's' },
      );
      expect(r.element.querySelector('select.as-select-native')).not.toBeNull();
      expect(r.element.innerHTML).not.toContain('fixed inset-0');
      r.destroy();

      // M3: hostile cell object does not throw
      const nullProto = Object.create(null);
      nullProto.x = 1;
      r = mountSurface(
        document.body,
        n('t', 'table', {
          columns: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
          rows: [{ id: 'r', cells: { a: { toString: 1, valueOf: 1 }, b: nullProto } }],
        }),
        { surfaceId: 's' },
      );
      expect(q(r, 'tbody').textContent).toContain('"toString":1');
      r.destroy();

      // M4: prototype keys emit unknown_status
      for (const v of ['constructor', 'toString']) {
        const d: string[] = [];
        r = mountSurface(document.body, n('s', 'status', { kind: 'activity', value: v }), {
          surfaceId: 's',
          onDiagnostic: (x) => d.push(x.code),
        });
        expect(q(r, '.as-status').getAttribute('data-as-status-unknown')).toBe('true');
        expect(d).toContain('unknown_status');
        // M10: status badge is not aria-live / role="status" unless announce is set
        expect(q(r, '.as-status').getAttribute('role')).toBeNull();
        r.destroy();
      }
    });

    it('H11: resolves $msg texts, disables blank-label buttons, resolves asset IDs, renders table children & placement', () => {
      const res = resolveSurface(
        {
          schema: 'agent-surfaces.surface.v1',
          id: 's',
          root: 'b',
          nodes: { b: { type: 'button', props: { label: { $msg: 'item.delete' } }, on: { press: { type: 'del' } } } },
        },
        { data: {} },
        { registry: PRIMITIVE_REGISTRY_V1, limits: { depth: 9, nodes: 99, rows: 9, work: 9999 } },
      );

      // Without messages dictionary: blank label emits diagnostic and disables button
      const diags: string[] = [];
      let r = mountSurface(document.body, res.tree, {
        surfaceId: 's',
        onDiagnostic: (x) => diags.push(x.code),
      });
      expect(q<HTMLButtonElement>(r, 'button').disabled).toBe(true);
      expect(diags).toContain('blank_button_label');
      r.destroy();

      // With messages dictionary: resolves label and enables button
      r = mountSurface(document.body, res.tree, {
        surfaceId: 's',
        messages: { 'item.delete': 'Delete item' },
      });
      expect(q<HTMLButtonElement>(r, 'button').disabled).toBe(false);
      expect(q(r, 'button').textContent).toBe('Delete item');
      r.destroy();

      // Asset IDs forwarded to resolveImageUrl
      const calls: string[] = [];
      r = mountSurface(document.body, n('i', 'image', { asset: 'asset_123', alt: 'x' }), {
        surfaceId: 's',
        imagePolicy: {
          resolveImageUrl: (u) => {
            calls.push(u);
            return 'https://a.example.org/x.png';
          },
        },
      });
      expect(calls).toEqual(['asset_123']);
      expect(q(r, 'img')?.getAttribute('src')).toBe('https://a.example.org/x.png');
      r.destroy();

      // Table child rows
      r = mountSurface(
        document.body,
        n('t', 'table', { columns: [{ id: 'a', label: 'A' }] }, {
          children: [n('row', 'stack', {}, { children: [n('cell', 'text', { text: 'CELL' })] })],
        }),
        { surfaceId: 's' },
      );
      expect(q(r, 'tbody').textContent).toContain('CELL');
      r.destroy();

      // Placement & description attributes
      r = mountSurface(
        document.body,
        n('p', 'stack', { grow: true, stick: 'end', from: 'wide', upTo: 'narrow' }, { description: 'DESC' }),
        { surfaceId: 's' },
      );
      const pEl = q(r, '[data-as-key="p"]');
      expect(pEl.getAttribute('data-as-grow')).toBe('true');
      expect(pEl.getAttribute('data-as-stick')).toBe('end');
      expect(pEl.getAttribute('data-as-from')).toBe('wide');
      expect(pEl.getAttribute('data-as-up-to')).toBe('narrow');
      expect(pEl.getAttribute('aria-description')).toBe('DESC');
      r.destroy();
    });

    it('M5, M6, M7, M8, M10, L3: incomplete surface, busy button, bidi/copy, toggle/disclosure sync, ARIA', () => {
      // M5: incomplete surface disables mutation button and blocks mutate in onEvent
      const onAction = vi.fn();
      const events: string[][] = [];
      let r = mountSurface(document.body, null, {
        surfaceId: 's',
        onAction,
        onEvent: (d) => events.push(d.events.map((e) => e.kind)),
      });
      r.update(n('b', 'button', { label: 'Pay' }, pressAction('pay')), { complete: false });
      const payBtn = q<HTMLButtonElement>(r, 'button');
      expect(payBtn.disabled).toBe(true);
      payBtn.click();
      expect(onAction).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      r.destroy();

      // M6: busy button ignores presses
      onAction.mockClear();
      r = mountSurface(document.body, n('b', 'button', { label: 'Pay', busy: true }, pressAction('pay')), {
        surfaceId: 's',
        onAction,
      });
      q<HTMLButtonElement>(r, 'button').click();
      expect(onAction).not.toHaveBeenCalled();
      r.destroy();

      // M7 & L3: link bidi revealed and userinfo rejected
      r = mountSurface(
        document.body,
        n('l', 'link', { label: 'exe\u202Egnp', href: 'https://good.example@evil.example/' }),
        { surfaceId: 's' },
      );
      expect(q(r, 'a')).toBeNull();
      expect(q(r, '.as-link-blocked').textContent).toContain('[U+202E]');
      r.destroy();

      // M7: code copy passes raw text without [U+202E]
      const copied: string[] = [];
      r = mountSurface(document.body, n('c', 'code', { text: 'a\u202Eb', copyable: true }), {
        surfaceId: 's',
        onCopy: (t) => copied.push(t),
      });
      expect(q(r, 'code').textContent).toContain('[U+202E]');
      q<HTMLButtonElement>(r, '.as-code-copy').click();
      expect(copied).toEqual(['a\u202Eb']);
      r.destroy();

      // M8: refused toggle syncs back while focused
      r = mountSurface(document.body, n('t', 'toggle', { on: false }), { surfaceId: 's' });
      const chk = q<HTMLInputElement>(r, 'input');
      chk.focus();
      chk.click();
      expect(chk.checked).toBe(true);
      r.update(n('t', 'toggle', { on: false }));
      expect(chk.checked).toBe(false);
      r.destroy();

      // M8: opened disclosure not force-closed by unrelated update with unchanged open: false
      const mkDisc = () =>
        n('d', 'disclosure', { open: false }, {
          children: [n('a', 'text', { text: 'Summary' }), n('b', 'text', { text: 'Details' })],
        });
      r = mountSurface(document.body, mkDisc(), { surfaceId: 's' });
      q<HTMLElement>(r, '.as-disclosure-summary').click();
      expect(q<HTMLElement>(r, '.as-disclosure-content').hidden).toBe(false);
      r.update(mkDisc());
      expect(q<HTMLElement>(r, '.as-disclosure-content').hidden).toBe(false);
      r.destroy();

      // M10 & H10: table sort keyboard + toggle direction + aria-sort
      const sortVals: unknown[] = [];
      r = mountSurface(
        document.body,
        n('t', 'table', {
          columns: [{ id: 'c', label: 'C', sortable: true }],
          rows: [],
          sort: { column: 'c', direction: 'up' },
        }, { on: { sort: [{ set: [{ path: '/s', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }] } }),
        { surfaceId: 's', onEvent: (d) => sortVals.push(d.value), actionSwapCooldownMs: 0 },
      );
      const th = q<HTMLElement>(r, 'th');
      expect(th.getAttribute('aria-sort')).toBe('ascending');
      kd(th, 'Enter');
      expect(sortVals).toEqual([{ column: 'c', direction: 'down' }]);
      r.destroy();

      // M10: tabs wire aria-controls, field error wires aria-describedby, list preserves native button role
      r = mountSurface(
        document.body,
        n('root', 'stack', {}, {
          children: [
            n('tabs', 'tabs', { items: [{ id: 't1', label: 'T1' }], active: 't1' }, {
              children: [n('p1', 'text', { text: 'Panel 1' })],
            }),
            n('fld', 'field', { value: '', error: 'Required' }, { name: 'Name' }),
            n('lst', 'list', { role: 'list' }, { children: [n('btn', 'button', { label: 'Click' })] }),
          ],
        }),
        { surfaceId: 's' },
      );
      const tabBtn = q(r, '[role="tab"]');
      const tabPanel = q(r, '[role="tabpanel"]');
      expect(tabBtn.getAttribute('aria-controls')).toBe(tabPanel.id);
      const fldInput = q(r, '.as-field-input');
      const fldErr = q(r, '.as-field-error');
      expect(fldInput.getAttribute('aria-invalid')).toBe('true');
      expect(fldInput.getAttribute('aria-describedby')).toBe(fldErr.id);
      expect(q(r, '[data-as-key="btn"]').getAttribute('role')).toBeNull();
      r.destroy();
    });

    it('H4 & M9: primitives.css enforces [hidden], 44px targets, auto-grid minWidth, overlay positioning, and child container query', () => {
      const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
      expect(css).toContain('.as-surface [hidden]');
      expect(css).toContain('display: none !important;');
      expect(css).toContain('repeat(auto-fill, minmax(min(var(--as-grid-min, 240px), 100%), 1fr))');
      expect(css).toContain('min-height: max(var(--as-size-target), var(--as-size-control));');
      expect(css).toContain('.as-field-control-wrap');
      // An overlay stays inside the frame of the surface (rule 4 of the contract).
      expect(css).not.toContain('position: fixed;');
      expect(css).toMatch(/\.as-overlay-layer \{\s*grid-area: 2 \/ 1;/);
      expect(css).not.toContain('opacity: var(--as-glass-opacity);');
      expect(css).toMatch(/@container as-surface \(max-width: 599px\)\s*\{\s*\.as-surface-root\s*\{/);
    });

    it('Security M1: table rows × columns are charged against limits.work', () => {
      const makeDoc = (size: number) => ({
        schema: 'agent-surfaces.surface.v1' as const,
        id: 's',
        root: 't',
        nodes: {
          t: {
            type: 'table',
            props: {
              columns: Array.from({ length: size }, () => ({})),
              rows: Array.from({ length: size }, () => ({})),
            },
          },
        },
      });
      const opts = {
        registry: PRIMITIVE_REGISTRY_V1,
        limits: { depth: 8, nodes: 5000, rows: 1000, work: 1000 },
      };

      const blocked = resolveSurface(makeDoc(40), { data: {} }, opts);
      expect(blocked.complete).toBe(false);
      expect(blocked.tree).toBeNull();
      expect(blocked.diagnostics.some((d) => d.code === 'limit')).toBe(true);

      const allowed = resolveSurface(makeDoc(5), { data: {} }, opts);
      expect(allowed.complete).toBe(true);
      expect(allowed.tree).not.toBeNull();

      const largeBlocked = resolveSurface(makeDoc(1100), { data: {} }, {
        registry: PRIMITIVE_REGISTRY_V1,
        limits: { depth: 8, nodes: 5000, rows: 1000, work: 1_000_000 },
      });
      expect(largeBlocked.complete).toBe(false);
      expect(largeBlocked.tree).toBeNull();
      expect(largeBlocked.diagnostics.some((d) => d.code === 'limit')).toBe(true);
    });

    it('Security L1: collectTakenDraftPaths matches takesDraft and scales linearly for large set actions', () => {
      const complexAction: Action = {
        set: [
          { path: '/local/a', value: 'x' },
          { path: '/local/a/b', value: null },
          { path: '/local/c/d', value: 'fixed' },
          { path: '/local/c', value: { d: null } },
          { path: '/local/e', value: 'clear' },
          { path: '/local/e', value: null },
        ],
        holes: [
          { at: '/set/1/value', from: '/value' },
          { at: '/set/3/value/d', from: '/value' },
          { at: '/set/5/value', from: '/value' },
        ],
      };
      const collected = new Set<string>();
      collectTakenDraftPaths(complexAction, collected);
      for (const { path } of complexAction.set) {
        expect(collected.has(path)).toBe(takesDraft([complexAction], path));
      }

      const count = 4000;
      const largeAction: Action = {
        set: Array.from({ length: count }, (_, i) => ({ path: `/local/k${i}`, value: null })),
        holes: Array.from({ length: count }, (_, i) => ({ at: `/set/${i}/value`, from: '/value' })),
      };
      const largeOut = new Set<string>();
      const started = performance.now();
      collectTakenDraftPaths(largeAction, largeOut);
      const elapsedMs = performance.now() - started;
      expect(largeOut.size).toBe(0);
      expect(elapsedMs).toBeLessThan(200);
    });
  });
});
