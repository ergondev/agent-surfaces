// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolve as resolveSurface, type Resolved, type SurfaceDoc } from '../src/runtime/surface.js';
import {
  PRIMITIVE_NAMES_V1,
  PRIMITIVE_REGISTRY_V1,
  createSurfaceRenderer,
  mountSurface,
  type WebRendererDiagnostic,
} from '../src/web/index.js';
import { SurfaceRenderer } from '../src/react/index.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_LIMITS = { depth: 16, nodes: 500, rows: 100, work: 50_000 };

function makeNode(
  key: string,
  type: string,
  props: Record<string, unknown> = {},
  extras: Partial<Resolved> = {},
): Resolved {
  return {
    key,
    type,
    v: 1,
    props: props as Resolved['props'],
    children: [],
    ...extras,
  };
}

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('@ergondev/agent-surfaces/web renderer', () => {
  it('renders all 29 primitives with expected roles and accessible names', () => {
    expect(PRIMITIVE_NAMES_V1).toHaveLength(29);

    const children: Resolved[] = [
      makeNode('p_stack', 'stack', { direction: 'auto', gap: 'small' }, { children: [makeNode('p_stack_child', 'text', { text: 'Nested' })] }),
      makeNode('p_grid', 'grid', { columns: 2, gap: 'small' }, { children: [makeNode('p_grid_c1', 'badge', { value: 3, tone: 'info' })] }),
      makeNode('p_list', 'list', { role: 'tree', selection: 'one', selected: ['row1'] }, {
        name: 'Project items',
        children: [makeNode('p_list_r1', 'text', { text: 'Item 1' }, { row: { id: 'row1', at: 0 } })],
      }),
      makeNode('p_card', 'card', { tone: 'neutral', selected: true }, { name: 'Summary card', children: [makeNode('p_card_t', 'text', { text: 'Inside card' })] }),
      makeNode('p_group', 'group', { label: 'Details' }, { children: [makeNode('p_group_t', 'text', { text: 'Grouped' })] }),
      makeNode('p_tabs', 'tabs', { items: [{ id: 'a', label: 'Alpha', count: 2 }, { id: 'b', label: 'Beta' }], active: 'a' }, {
        name: 'View tabs',
        children: [
          makeNode('p_tab_a', 'text', { text: 'Alpha panel' }),
          makeNode('p_tab_b', 'text', { text: 'Beta panel' }),
        ],
      }),
      makeNode('p_disc', 'disclosure', { open: false }, {
        name: 'More info',
        children: [
          makeNode('p_disc_sum', 'text', { text: 'Toggle details' }),
          makeNode('p_disc_body', 'text', { text: 'Hidden details' }),
        ],
      }),
      makeNode('p_overlay', 'overlay', { kind: 'dialog', open: true }, {
        name: 'Confirm action',
        children: [
          makeNode('p_ov_anchor', 'text', { text: 'Anchor' }),
          makeNode('p_ov_body', 'text', { text: 'Dialog body' }),
        ],
      }),
      makeNode('p_divider', 'divider'),
      makeNode('p_text', 'text', { text: 'Hello world', role: 'title' }),
      makeNode('p_md', 'markdown', { text: '# Heading\n\nA **bold** [link](https://example.org/docs)' }),
      makeNode('p_code', 'code', { text: 'const x = 1;', language: 'ts', copyable: true }),
      makeNode('p_img', 'image', { asset: 'https://assets.example.org/pic.png', alt: 'Sample image' }),
      makeNode('p_icon', 'icon', { icon: 'check', tone: 'success' }, { name: 'Verified' }),
      makeNode('p_media', 'media', { kind: 'video', asset: 'https://assets.example.org/clip.mp4' }, { name: 'Demo clip' }),
      makeNode('p_badge', 'badge', { value: 120, max: 99, tone: 'warning' }),
      makeNode('p_status', 'status', { kind: 'activity', value: 'working' }),
      makeNode('p_avatar', 'avatar', { actor: { id: 'a1', kind: 'agent', name: 'Helper' } }),
      makeNode('p_link', 'link', { label: 'Docs', href: 'https://example.org' }),
      makeNode('p_progress', 'progress', { done: 4, failed: 1, total: 10, unit: 'checks' }),
      makeNode('p_spark', 'sparkline', { values: [1, 4, 2, 8], unit: 'ms', tone: 'info' }),
      makeNode('p_table', 'table', {
        columns: [{ id: 'name', label: 'Name', sortable: true }, { id: 'count', label: 'Count', align: 'end' }],
        rows: [{ id: 'r1', cells: { name: 'Alpha', count: 5 } }],
      }, { name: 'Metrics table' }),
      makeNode('p_time', 'time', { ms: 90_000 }),
      makeNode('p_button', 'button', { label: 'Save', kind: 'primary', icon: 'check' }),
      makeNode('p_field', 'field', { value: 'initial', placeholder: 'Type here' }, { name: 'Display name' }),
      makeNode('p_editable', 'editable_text', { value: 'Draft prompt', format: 'markdown', allowReset: true, submitLabel: 'Send', cancelLabel: 'Cancel' }, { name: 'Prompt editor' }),
      makeNode('p_toggle', 'toggle', { on: true, label: 'Notifications', style: 'switch' }),
      makeNode('p_select', 'select', { options: [{ id: 'opt1', label: 'Option 1' }], value: ['opt1'], view: 'menu' }, { name: 'Mode' }),
      makeNode('p_slider', 'slider', { value: 50, min: 0, max: 100, step: 5, unit: '%' }, { name: 'Volume' }),
    ];

    const rootTree = makeNode('root', 'stack', { direction: 'column' }, { children });
    const renderer = mountSurface(document.body, rootTree, {
      surfaceId: 'surf-all-28',
      imagePolicy: { allowedImageOrigins: ['https://assets.example.org'] },
    });

    const renderedTypes = new Set(
      Array.from(renderer.element.querySelectorAll('[data-as-type]')).map((el) =>
        el.getAttribute('data-as-type'),
      ),
    );
    for (const primitive of PRIMITIVE_NAMES_V1) {
      expect(renderedTypes.has(primitive), `missing primitive: ${primitive}`).toBe(true);
    }

    expect(renderer.element.querySelector('[role="tree"]')).not.toBeNull();
    expect(renderer.element.querySelector('[role="tablist"]')).not.toBeNull();
    expect(renderer.element.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Confirm action');
    expect(renderer.element.querySelector('[role="separator"]')).not.toBeNull();
    expect(renderer.element.querySelector('[role="grid"]')?.getAttribute('aria-label')).toBe('Metrics table');
    expect(renderer.element.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('4');
    expect(renderer.element.querySelector('[role="switch"]')?.getAttribute('aria-label')).toBe('Notifications');
    expect(renderer.element.querySelector('img.as-image-el')?.getAttribute('src')).toBe('https://assets.example.org/pic.png');
    expect(renderer.element.querySelector('[data-as-key="p_badge"] .as-badge-text')?.textContent).toBe('99+');
    expect(renderer.element.querySelector('.as-time')?.textContent).toBe('1m 30s');
    expect(renderer.element.querySelector('select')?.getAttribute('aria-label')).toBe('Mode');
    expect(renderer.element.querySelector('input[type="range"]')?.getAttribute('aria-label')).toBe('Volume');

    renderer.destroy();
  });

  it('preserves focus and typed input text across 100 consecutive live updates', () => {
    const buildTree = (tick: number): Resolved =>
      makeNode('root', 'stack', { direction: 'column' }, {
        children: [
          makeNode('counter', 'text', { text: `Tick ${tick}` }),
          makeNode('status', 'status', { kind: 'activity', value: tick % 2 === 0 ? 'working' : 'queued' }),
          makeNode('note', 'field', { value: `server-${tick}`, placeholder: 'Write note' }, { name: 'Note' }),
        ],
      });

    const renderer = mountSurface(document.body, buildTree(0), { surfaceId: 'surf-live' });
    const input = renderer.element.querySelector('input.as-field-input') as HTMLInputElement;
    expect(input).not.toBeNull();

    input.focus();
    input.value = 'User typed draft text';
    input.setSelectionRange(5, 10);

    for (let i = 1; i <= 100; i++) {
      renderer.update(buildTree(i));
    }

    const inputAfter = renderer.element.querySelector('input.as-field-input') as HTMLInputElement;
    expect(inputAfter).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(inputAfter.value).toBe('User typed draft text');
    expect(renderer.element.querySelector('[data-as-key="counter"]')?.textContent).toBe('Tick 100');

    renderer.destroy();
  });

  it('blocks action dispatch when the bound action swaps between pointerdown and click', () => {
    const onAction = vi.fn();
    const diagnostics: WebRendererDiagnostic[] = [];

    const makeBtnTree = (actionType: string): Resolved =>
      makeNode('btn', 'button', { label: 'Confirm' }, {
        on: { press: [{ type: actionType, payload: { id: '1' } }] },
      });

    const renderer = mountSurface(document.body, makeBtnTree('item.approve'), {
      surfaceId: 'surf-safety',
      actionSwapCooldownMs: 0,
      onAction,
      onDiagnostic: (d) => diagnostics.push(d),
    });

    const btn = renderer.element.querySelector('button.as-button') as HTMLButtonElement;
    btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    // Live update swaps button action before release/click
    renderer.update(makeBtnTree('item.delete'));
    btn.click();

    expect(onAction).not.toHaveBeenCalled();
    expect(diagnostics.some((d) => d.code === 'action_swapped')).toBe(true);

    // A fresh press fires the current action cleanly via press()
    btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    btn.click();
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0]?.[0]).toMatchObject({
      surfaceId: 'surf-safety',
      type: 'item.delete',
    });

    renderer.destroy();
  });

  it('neutralizes XSS payloads, unsafe URLs, and blocked external images', () => {
    const diagnostics: WebRendererDiagnostic[] = [];
    const tree = makeNode('root', 'stack', {}, {
      children: [
        makeNode('xss_text', 'text', { text: '<script>window.__xss=1</script>' }),
        makeNode('bad_link', 'link', { label: 'Click', href: 'javascript:alert(1)' }),
        makeNode('data_link', 'link', { label: 'Data', href: 'data:text/html,<script>1</script>' }),
        makeNode('blocked_img', 'image', { asset: 'https://untrusted.example.net/leak.png', alt: 'Secret' }),
        makeNode('bad_md', 'markdown', { text: '[Bad](javascript:alert(2)) ![Leak](https://untrusted.example.net/x.png)' }),
      ],
    });

    const renderer = mountSurface(document.body, tree, {
      surfaceId: 'surf-sec',
      onDiagnostic: (d) => diagnostics.push(d),
    });

    expect(renderer.element.querySelector('script')).toBeNull();
    expect(renderer.element.querySelector('a')).toBeNull();
    expect(renderer.element.querySelector('img')).toBeNull();
    expect(renderer.element.querySelector('[data-as-key="xss_text"]')?.textContent).toBe('<script>window.__xss=1</script>');
    expect(diagnostics.some((d) => d.code === 'unsafe_url')).toBe(true);
    expect(diagnostics.some((d) => d.code === 'blocked_image')).toBe(true);

    renderer.destroy();
  });

  it('preserves unknown status values safely as plain text with a diagnostic badge', () => {
    const diagnostics: WebRendererDiagnostic[] = [];
    const tree = makeNode('st', 'status', { kind: 'activity', value: 'blocked_on_review' });

    const renderer = mountSurface(document.body, tree, {
      surfaceId: 'surf-status',
      onDiagnostic: (d) => diagnostics.push(d),
    });

    const el = renderer.element.querySelector('[data-as-key="st"]');
    expect(el?.getAttribute('data-as-status-unknown')).toBe('true');
    expect(el?.getAttribute('data-as-tone')).toBe('neutral');
    expect(el?.querySelector('.as-status-text')?.textContent).toBe('blocked_on_review');
    expect(el?.querySelector('.as-diagnostic-badge')?.textContent).toBe('Unknown');
    expect(diagnostics.some((d) => d.code === 'unknown_status')).toBe(true);

    renderer.destroy();
  });

  it('supports keyboard navigation on tabs and TV arrow-key focus movement', () => {
    const onEvent = vi.fn();
    const tree = makeNode('root', 'stack', {}, {
      children: [
        makeNode('tabs', 'tabs', { items: [{ id: 't1', label: 'One' }, { id: 't2', label: 'Two' }], active: 't1' }, {
          on: { change: [{ set: [{ path: '/tab', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }] },
        }),
        makeNode('b1', 'button', { label: 'First' }),
        makeNode('b2', 'button', { label: 'Second' }),
      ],
    });

    const renderer = mountSurface(document.body, tree, {
      surfaceId: 'surf-tv',
      device: 'tv',
      onEvent,
    });

    expect(renderer.element.getAttribute('data-as-device')).toBe('tv');

    const tabBtns = renderer.element.querySelectorAll('[role="tab"]');
    (tabBtns[0] as HTMLElement).focus();
    tabBtns[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(tabBtns[1]);
    expect(onEvent).toHaveBeenCalled();

    const buttons = renderer.element.querySelectorAll('button.as-button');
    (buttons[0] as HTMLElement).focus();
    buttons[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(buttons[1]);

    renderer.destroy();
  });

  it('renders resolved trees produced by resolve() end to end', () => {
    const doc: SurfaceDoc = {
      schema: 'agent-surfaces.surface.v1',
      id: 'surf-e2e',
      root: 'root',
      nodes: {
        root: { type: 'stack', children: ['title', 'action'] },
        title: { type: 'text', props: { text: { $bind: '/meta/title' }, role: 'heading' } },
        action: { type: 'button', props: { label: 'Run', kind: 'primary' }, on: { press: { type: 'run.start' } } },
      },
    };
    const resolved = resolveSurface(
      doc,
      { data: { meta: { title: 'Resolved Surface' } } },
      { registry: PRIMITIVE_REGISTRY_V1, limits: DEFAULT_LIMITS, actions: ['run.start'] },
    );

    const onAction = vi.fn();
    const renderer = mountSurface(document.body, resolved.tree, {
      surfaceId: 'surf-e2e',
      onAction,
    });

    expect(renderer.element.querySelector('[data-as-key="title"]')?.textContent).toBe('Resolved Surface');
    const btn = renderer.element.querySelector('button.as-button') as HTMLButtonElement;
    btn.click();
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0]?.[0]?.type).toBe('run.start');

    renderer.destroy();
  });

  it('ships anti-overflow and quiet-surface rules in primitives.css', () => {
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    expect(css).toContain('min-width: 0;');
    expect(css).toContain('overflow-x: clip;');
    expect(css).toContain('overflow-wrap: anywhere;');
    expect(css).toContain('outline-offset: var(--as-focus-distance);');
    expect(css).toContain('var(--as-size-target)');
    expect(css).toContain('@container as-surface');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('mounts, updates in place, and cleans up via React SurfaceRenderer adapter', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const makeTree = (label: string): Resolved =>
      makeNode('root', 'stack', {}, {
        children: [
          makeNode('lbl', 'text', { text: label }),
          makeNode('inp', 'field', { value: label }, { name: 'Input' }),
        ],
      });

    act(() => {
      root.render(createElement(SurfaceRenderer, { surfaceId: 'react-surf', tree: makeTree('v1') }));
    });

    const input1 = container.querySelector('input.as-field-input') as HTMLInputElement;
    expect(input1).not.toBeNull();
    input1.focus();
    input1.value = 'typed in react';

    act(() => {
      root.render(createElement(SurfaceRenderer, { surfaceId: 'react-surf', tree: makeTree('v2') }));
    });

    const input2 = container.querySelector('input.as-field-input') as HTMLInputElement;
    expect(input2).toBe(input1);
    expect(document.activeElement).toBe(input1);
    expect(input2.value).toBe('typed in react');
    expect(container.querySelector('[data-as-key="lbl"]')?.textContent).toBe('v2');

    act(() => {
      root.unmount();
    });
    expect(container.querySelector('.as-surface')).toBeNull();
  });

  it('works with standalone createSurfaceRenderer without mountSurface', () => {
    const renderer = createSurfaceRenderer({ surfaceId: 'standalone' });
    renderer.render(makeNode('t', 'text', { text: 'Standalone' }));
    expect(renderer.element.textContent).toContain('Standalone');
    renderer.destroy();
  });

  it('applies, updates, and clears data-as-scheme via SurfaceRenderer options', () => {
    const renderer = createSurfaceRenderer({ surfaceId: 'scheme-test', scheme: 'ergon' });
    expect(renderer.element.getAttribute('data-as-scheme')).toBe('ergon');

    renderer.setOptions({ scheme: 't3' });
    expect(renderer.element.getAttribute('data-as-scheme')).toBe('t3');

    renderer.setOptions({ scheme: 'demo' });
    expect(renderer.element.getAttribute('data-as-scheme')).toBe('demo');

    renderer.setOptions({ scheme: 'default' });
    expect(renderer.element.hasAttribute('data-as-scheme')).toBe(false);

    renderer.setOptions({ scheme: 'ergon' });
    expect(renderer.element.getAttribute('data-as-scheme')).toBe('ergon');

    renderer.setOptions({ scheme: undefined });
    expect(renderer.element.hasAttribute('data-as-scheme')).toBe(false);

    renderer.destroy();
  });
});
