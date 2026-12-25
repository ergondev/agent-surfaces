// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  resolve as resolveSurface,
  type Resolved,
  type SurfaceDoc,
} from '../src/runtime/surface.js';
import {
  PRIMITIVE_NAMES_V1,
  PRIMITIVE_REGISTRY_V1,
  createSurfaceRenderer,
  type SurfacePressDispatch,
  type WebRendererDiagnostic,
} from '../src/web/index.js';
import { SurfaceRenderer } from '../src/react/index.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_LIMITS = { depth: 16, nodes: 500, rows: 100, work: 50_000 };

function makeEditable(
  props: Record<string, unknown> = {},
  extras: Partial<Resolved> = {},
): Resolved {
  return {
    key: 'ed1',
    type: 'editable_text',
    v: 1,
    props: { value: 'Initial draft', ...props } as Resolved['props'],
    children: [],
    name: 'Prompt',
    ...extras,
  };
}

function makeActions(
  overrides: Partial<Record<string, NonNullable<Resolved['on']>[string]>> = {},
): NonNullable<Resolved['on']> {
  return {
    change: [{ set: [{ path: '/draft', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }],
    submit: [{ type: 'prompt.submit', payload: { text: null }, holes: [{ at: '/payload/text', from: '/value' }] }],
    cancel: [{ set: [{ path: '/open', value: false }] }],
    reset: [{ set: [{ path: '/draft', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }],
    modeChange: [{ set: [{ path: '/mode', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }],
    ...(overrides as NonNullable<Resolved['on']>),
  };
}

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('editable_text primitive (mo-smbojt)', () => {
  it('is registered in PRIMITIVE_NAMES_V1 and PRIMITIVE_REGISTRY_V1', () => {
    expect(PRIMITIVE_NAMES_V1).toContain('editable_text');
    expect(PRIMITIVE_REGISTRY_V1.editable_text).toEqual([1]);
  });

  it('resolver accepts quiet events and rejects host actions on quiet events', () => {
    const doc: SurfaceDoc = {
      schema: 'agent-surfaces.surface.v1',
      id: 'ed-quiet',
      root: 'ed',
      nodes: {
        ed: {
          type: 'editable_text',
          props: { value: 'hello', format: 'markdown' },
          on: {
            change: { set: { '/local/draft': { $event: '/value' } } },
            reset: { set: { '/local/draft': { $event: '/value' } } },
            modeChange: { set: { '/local/mode': { $event: '/value' } } },
            cancel: { set: { '/local/editing': false } },
            submit: { type: 'save', payload: { text: { $event: '/value' } } },
          },
        },
      },
    };
    const res = resolveSurface(doc, { data: { local: {} } }, {
      registry: PRIMITIVE_REGISTRY_V1,
      limits: DEFAULT_LIMITS,
      actions: ['save'],
    });
    expect(res.complete).toBe(true);
    expect(res.tree?.type).toBe('editable_text');
    expect(res.diagnostics).toEqual([]);

    const badDoc: SurfaceDoc = {
      ...doc,
      nodes: {
        ed: {
          type: 'editable_text',
          props: { value: 'hello' },
          on: {
            change: { type: 'save', payload: { text: { $event: '/value' } } },
          },
        },
      },
    };
    const badRes = resolveSurface(badDoc, { data: { local: {} } }, {
      registry: PRIMITIVE_REGISTRY_V1,
      limits: DEFAULT_LIMITS,
      actions: ['save'],
    });
    expect(badRes.diagnostics.some((d) => d.code === 'quiet_event')).toBe(true);
  });

  it('renders plain mode without preview toggle and supports dirty/reset/submit/cancel', () => {
    const events: SurfacePressDispatch[] = [];
    const renderer = createSurfaceRenderer({
      surfaceId: 's-plain',
      onEvent: (d) => events.push(d),
    });
    document.body.appendChild(renderer.element);

    renderer.render(makeEditable(
      { format: 'plain', allowReset: true, submitLabel: 'Send prompt', cancelLabel: 'Dismiss', maxLength: 100 },
      { on: makeActions() },
    ));

    const root = renderer.element.querySelector('.as-editable-text') as HTMLElement;
    const modeToggle = root.querySelector('.as-editable-text-modes') as HTMLElement;
    const textarea = root.querySelector('textarea') as HTMLTextAreaElement;
    const dirtyEl = root.querySelector('.as-editable-text-dirty') as HTMLElement;
    const resetBtn = root.querySelector('.as-editable-text-reset') as HTMLButtonElement;
    const cancelBtn = root.querySelector('.as-editable-text-cancel') as HTMLButtonElement;
    const submitBtn = root.querySelector('.as-editable-text-submit') as HTMLButtonElement;
    const counter = root.querySelector('.as-editable-text-counter') as HTMLElement;

    expect(root.getAttribute('data-as-format')).toBe('plain');
    expect(modeToggle.hidden).toBe(true);
    expect(textarea.value).toBe('Initial draft');
    expect(dirtyEl.hidden).toBe(true);
    expect(resetBtn.hidden).toBe(true);
    expect(counter.textContent).toBe('13 / 100');
    expect(submitBtn.textContent).toBe('Send prompt');
    expect(cancelBtn.textContent).toBe('Dismiss');

    // Type to make dirty
    textarea.value = 'Updated draft';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    expect(root.getAttribute('data-as-dirty')).toBe('true');
    expect(dirtyEl.hidden).toBe(false);
    expect(resetBtn.hidden).toBe(false);
    expect(counter.textContent).toBe('13 / 100');
    expect(events.at(-1)?.eventName).toBe('change');
    expect(events.at(-1)?.value).toBe('Updated draft');

    // Submit
    submitBtn.click();
    expect(events.at(-1)?.eventName).toBe('submit');
    expect(events.at(-1)?.value).toBe('Updated draft');

    // Reset back to initial host draft
    resetBtn.click();
    expect(textarea.value).toBe('Initial draft');
    expect(dirtyEl.hidden).toBe(true);
    expect(resetBtn.hidden).toBe(true);
    expect(events.at(-1)?.eventName).toBe('reset');
    expect(events.at(-1)?.value).toBe('Initial draft');

    // Cancel
    cancelBtn.click();
    expect(events.at(-1)?.eventName).toBe('cancel');

    renderer.destroy();
  });

  it('toggles live Markdown preview and blocks XSS URLs and images', () => {
    const diagnostics: WebRendererDiagnostic[] = [];
    const events: SurfacePressDispatch[] = [];
    const renderer = createSurfaceRenderer({
      surfaceId: 's-md',
      onEvent: (d) => events.push(d),
      onDiagnostic: (d) => diagnostics.push(d),
    });
    document.body.appendChild(renderer.element);

    const xssMarkdown = [
      '# Title',
      '',
      'Safe [link](https://example.org) and bad [xss](javascript:alert(1)).',
      'Image ![evil](https://evil.example/tracker.png)',
    ].join('\n');

    renderer.render(makeEditable(
      { value: xssMarkdown, format: 'markdown', mode: 'edit' },
      { on: makeActions() },
    ));

    const root = renderer.element.querySelector('.as-editable-text') as HTMLElement;
    const modeToggle = root.querySelector('.as-editable-text-modes') as HTMLElement;
    const editBtn = root.querySelectorAll('.as-editable-text-mode-btn')[0] as HTMLButtonElement;
    const previewBtn = root.querySelectorAll('.as-editable-text-mode-btn')[1] as HTMLButtonElement;
    const previewEl = root.querySelector('.as-editable-text-preview') as HTMLElement;
    const editWrap = root.querySelector('.as-editable-text-control-wrap') as HTMLElement;

    expect(modeToggle.hidden).toBe(false);
    expect(editWrap.hidden).toBe(false);
    expect(previewEl.hidden).toBe(true);

    previewBtn.click();
    expect(root.getAttribute('data-as-mode')).toBe('preview');
    expect(editWrap.hidden).toBe(true);
    expect(previewEl.hidden).toBe(false);
    expect(previewBtn.getAttribute('aria-pressed')).toBe('true');
    expect(editBtn.getAttribute('aria-pressed')).toBe('false');
    expect(events.at(-1)?.eventName).toBe('modeChange');
    expect(events.at(-1)?.value).toBe('preview');

    // Safe link kept, unsafe link blocked, external image blocked by default
    expect(previewEl.querySelectorAll('a[href^="https://example.org"]')).toHaveLength(1);
    expect(previewEl.querySelectorAll('a[href^="javascript:"]')).toHaveLength(0);
    expect(previewEl.querySelectorAll('img')).toHaveLength(0);
    expect(diagnostics.some((d) => d.code === 'unsafe_url')).toBe(true);
    expect(diagnostics.some((d) => d.code === 'blocked_image')).toBe(true);

    // Switch back to edit mode
    editBtn.click();
    expect(root.getAttribute('data-as-mode')).toBe('edit');
    expect(editWrap.hidden).toBe(false);
    expect(previewEl.hidden).toBe(true);
    expect(events.at(-1)?.eventName).toBe('modeChange');
    expect(events.at(-1)?.value).toBe('edit');

    renderer.destroy();
  });

  it('preserves focus, caret selection, and typed draft across 100 consecutive live updates', () => {
    const renderer = createSurfaceRenderer({
      surfaceId: 's-focus-100',
    });
    document.body.appendChild(renderer.element);

    renderer.render(makeEditable({ value: 'seed' }, { on: makeActions() }));
    const textarea = renderer.element.querySelector('textarea') as HTMLTextAreaElement;
    textarea.focus();
    textarea.value = 'User typed draft text';
    textarea.setSelectionRange(5, 10);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));

    for (let i = 0; i < 100; i++) {
      renderer.update(makeEditable(
        { value: `server-update-${i}`, placeholder: `Placeholder ${i}` },
        { on: makeActions() },
      ));
      expect(document.activeElement).toBe(textarea);
      expect(textarea.value).toBe('User typed draft text');
      expect(textarea.selectionStart).toBe(5);
      expect(textarea.selectionEnd).toBe(10);
    }

    renderer.destroy();
  });

  it('handles keyboard shortcuts Cmd/Ctrl+Enter to submit and Escape to cancel', () => {
    const events: SurfacePressDispatch[] = [];
    const renderer = createSurfaceRenderer({
      surfaceId: 's-keys',
      onEvent: (d) => events.push(d),
    });
    document.body.appendChild(renderer.element);

    renderer.render(makeEditable({ value: 'Ready' }, { on: makeActions() }));
    const textarea = renderer.element.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.getAttribute('aria-keyshortcuts')).toBe('Control+Enter Meta+Enter');

    textarea.focus();
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    expect(events.at(-1)?.eventName).toBe('submit');
    expect(events.at(-1)?.value).toBe('Ready');

    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    expect(events.at(-1)?.eventName).toBe('submit');

    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(events.at(-1)?.eventName).toBe('cancel');

    renderer.destroy();
  });

  it('respects readOnly and disabled props', () => {
    const renderer = createSurfaceRenderer({ surfaceId: 's-ro' });
    document.body.appendChild(renderer.element);

    renderer.render(makeEditable({ value: 'Locked', readOnly: true, submitLabel: 'Save' }, { on: makeActions() }));
    const textarea = renderer.element.querySelector('textarea') as HTMLTextAreaElement;
    const submitBtn = renderer.element.querySelector('.as-editable-text-submit') as HTMLButtonElement;
    expect(textarea.readOnly).toBe(true);
    expect(submitBtn.disabled).toBe(true);

    renderer.update(makeEditable({ value: 'Disabled', disabled: true, cancelLabel: 'Cancel' }, { on: makeActions() }));
    expect(textarea.disabled).toBe(true);
    expect(submitBtn.disabled).toBe(true);

    renderer.destroy();
  });

  it('ships anti-overflow rules and touch-target minimums in primitives.css', () => {
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    expect(css).toContain('.as-editable-text');
    expect(css).toContain('overflow-x: clip');
    expect(css).toContain('min-width: 0');
    expect(css).toContain('var(--as-size-target)');
  });

  it('renders cleanly through the React SurfaceRenderer adapter', async () => {
    const onEvent = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        createElement(SurfaceRenderer, {
          surfaceId: 's-react',
          tree: makeEditable({ value: 'From React', format: 'markdown', allowReset: true }, { on: makeActions() }),
          onEvent,
        }),
      );
    });

    const textarea = host.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    expect(textarea.value).toBe('From React');

    await act(async () => {
      root.unmount();
    });
  });
});
