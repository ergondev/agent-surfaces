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
import { copyOf, input, keyDown, mountDocument, stores } from './web-helpers.js';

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

    // Reset back to initial host draft
    resetBtn.click();
    expect(textarea.value).toBe('Initial draft');
    expect(dirtyEl.hidden).toBe(true);
    expect(resetBtn.hidden).toBe(true);
    expect(events.at(-1)?.eventName).toBe('reset');
    expect(events.at(-1)?.value).toBe('Initial draft');

    // Type again and submit
    textarea.value = 'Updated draft';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    expect(dirtyEl.hidden).toBe(false);
    submitBtn.click();
    expect(events.at(-1)?.eventName).toBe('submit');
    expect(events.at(-1)?.value).toBe('Updated draft');
    expect(dirtyEl.hidden).toBe(true);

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

  it('H1: focused untouched editor syncs to new record value and never sends record A with record B action', async () => {
    vi.useFakeTimers();
    try {
      const host = mountDocument(
        {
          root: {
            type: 'editable_text',
            props: { value: copyOf('/rec/text', '') },
            on: {
              submit: {
                type: 'save',
                payload: { rec: copyOf('/rec/id'), text: { $event: '/value' } },
              },
            },
          },
        },
        { data: { rec: { id: 'A', text: 'Record A' } }, actions: ['save'] },
      );

      const textarea = host.r.element.querySelector('textarea') as HTMLTextAreaElement;
      textarea.focus();
      expect(textarea.value).toBe('Record A');

      // Switch to record B while focused without typing
      host.data.rec = { id: 'B', text: 'Record B' };
      host.redraw();
      expect(textarea.value).toBe('Record B');

      textarea.blur();
      host.redraw();
      await vi.advanceTimersByTimeAsync(3000);
      keyDown(textarea, 'Enter', { ctrlKey: true });

      expect(host.sent).toEqual([{ type: 'save', payload: { rec: 'B', text: 'Record B' } }]);
      host.r.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('H2: submit or cancel with a clearing set clears a focused editor immediately (immediate and slow hosts)', async () => {
    vi.useFakeTimers();
    try {
      for (const answerAfter of [undefined, 300]) {
        const host = mountDocument(
          {
            root: {
              type: 'editable_text',
              props: { value: copyOf('/local/draft', '') },
              on: {
                change: stores('/local/draft'),
                submit: [
                  { type: 'send', payload: { text: { $event: '/value' } } },
                  { set: { '/local/draft': '' } },
                ],
                cancel: { set: { '/local/draft': '' } },
              },
            },
          },
          { answerAfter, actions: ['send'] },
        );

        const textarea = host.r.element.querySelector('textarea') as HTMLTextAreaElement;
        textarea.focus();
        input(textarea, 'hello');
        if (answerAfter) await vi.advanceTimersByTimeAsync(answerAfter);

        keyDown(textarea, 'Enter', { ctrlKey: true });
        expect(textarea.value).toBe('');

        await vi.advanceTimersByTimeAsync(1000);
        keyDown(textarea, 'Enter', { ctrlKey: true });
        await vi.advanceTimersByTimeAsync(answerAfter ?? 0);

        expect(host.sent.filter((m) => m.payload && (m.payload as { text: string }).text === 'hello')).toHaveLength(1);

        // Escape with clearing cancel also clears the focused editor
        input(textarea, 'discard me');
        if (answerAfter) await vi.advanceTimersByTimeAsync(answerAfter);
        keyDown(textarea, 'Escape');
        expect(textarea.value).toBe('');

        host.r.destroy();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('M1: Reset and Unsaved indicator stay active when change is bound to value and restore initial host baseline', () => {
    const host = mountDocument(
      {
        root: {
          type: 'editable_text',
          props: { value: copyOf('/local/draft', 'original'), allowReset: true },
          on: {
            change: stores('/local/draft'),
            reset: stores('/local/draft'),
          },
        },
      },
      { data: { local: { draft: 'original' } } },
    );

    const el = host.r.element.querySelector('.as-editable-text') as HTMLElement;
    const textarea = host.r.element.querySelector('textarea') as HTMLTextAreaElement;
    const resetBtn = host.r.element.querySelector('.as-editable-text-reset') as HTMLButtonElement;

    expect(el.getAttribute('data-as-dirty')).toBeNull();
    expect(resetBtn.hidden).toBe(true);

    input(textarea, 'original edited');
    // Host echoed '/local/draft' back, but dirty state and Reset remain active against baseline 'original'
    expect(el.getAttribute('data-as-dirty')).toBe('true');
    expect(resetBtn.hidden).toBe(false);
    expect(resetBtn.disabled).toBe(false);

    resetBtn.click();
    expect(textarea.value).toBe('original');
    expect(el.getAttribute('data-as-dirty')).toBeNull();
    expect(resetBtn.hidden).toBe(true);

    host.r.destroy();
  });

  it('M2: holding Space on Submit refuses a swapped action after cooldown', async () => {
    vi.useFakeTimers();
    try {
      const actionsRef: { current: NonNullable<Resolved['on']> } = {
        current: {
          submit: [{ type: 'save', payload: null, holes: [{ at: '/payload', from: '/value' }] }],
        },
      };
      const sent: string[] = [];
      const diagnostics: WebRendererDiagnostic[] = [];
      const renderer = createSurfaceRenderer({
        surfaceId: 's-m2',
        actionSwapCooldownMs: 250,
        onDiagnostic: (d) => diagnostics.push(d),
        onAction: (m) => sent.push(m.type),
      });
      document.body.appendChild(renderer.element);

      renderer.render(makeEditable({ value: 'Draft', submitLabel: 'Save' }, { on: actionsRef.current }));
      const submitBtn = renderer.element.querySelector('.as-editable-text-submit') as HTMLButtonElement;

      // Person presses Space on Save
      keyDown(submitBtn, ' ');
      // Host swaps Save for Delete while key is held
      actionsRef.current = {
        submit: [{ type: 'delete', payload: null, holes: [{ at: '/payload', from: '/value' }] }],
      };
      renderer.update(makeEditable({ value: 'Draft', submitLabel: 'Delete' }, { on: actionsRef.current }));
      await vi.advanceTimersByTimeAsync(500);
      // Person releases Space -> browser fires click
      submitBtn.click();

      expect(sent).toEqual([]);
      expect(diagnostics.some((d) => d.code === 'action_swapped')).toBe(true);
      renderer.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('L1/L2/L3: blocks Escape when disabled, disables submit above maxLength, and blocks waiting submit when locked', async () => {
    vi.useFakeTimers();
    try {
      // L2: Escape on Edit/Preview button while disabled must not send cancel
      const events: SurfacePressDispatch[] = [];
      const renderer = createSurfaceRenderer({
        surfaceId: 's-l2-l3',
        onEvent: (d) => events.push(d),
      });
      document.body.appendChild(renderer.element);

      renderer.render(
        makeEditable(
          { value: 'Some text', format: 'markdown', disabled: true, cancelLabel: 'Cancel' },
          { on: makeActions() },
        ),
      );
      const previewBtn = renderer.element.querySelector('.as-editable-text-mode-btn:nth-child(2)') as HTMLButtonElement;
      keyDown(previewBtn, 'Escape');
      expect(events).toHaveLength(0);

      // L3: host value over maxLength disables submit button and blocks Ctrl+Enter
      renderer.update(
        makeEditable(
          { value: '1234567890', maxLength: 5, submitLabel: 'Save' },
          { on: makeActions() },
        ),
      );
      const textarea = renderer.element.querySelector('textarea') as HTMLTextAreaElement;
      const submitBtn = renderer.element.querySelector('.as-editable-text-submit') as HTMLButtonElement;
      expect(submitBtn.disabled).toBe(true);
      keyDown(textarea, 'Enter', { ctrlKey: true });
      submitBtn.click();
      expect(events.filter((e) => e.eventName === 'submit')).toHaveLength(0);

      // Trimming within maxLength re-enables submit
      input(textarea, '12345');
      expect(submitBtn.disabled).toBe(false);
      keyDown(textarea, 'Enter', { ctrlKey: true });
      expect(events.filter((e) => e.eventName === 'submit')).toHaveLength(1);
      renderer.destroy();

      // L1: waiting submit is blocked if host sets disabled or readOnly before it sends
      const slowHost = mountDocument(
        {
          root: {
            type: 'editable_text',
            props: {
              value: copyOf('/local/draft', ''),
              disabled: copyOf('/flags/disabled', false),
            },
            on: {
              change: stores('/local/draft'),
              submit: { type: 'save', payload: { text: copyOf('/local/draft') } },
            },
          },
        },
        { answerAfter: 300, data: { flags: { disabled: false } }, actions: ['save'] },
      );
      const slowTextarea = slowHost.r.element.querySelector('textarea') as HTMLTextAreaElement;
      slowTextarea.focus();
      input(slowTextarea, 'pending text');
      // Press Ctrl+Enter while change is still in flight (submit queues behind draw)
      keyDown(slowTextarea, 'Enter', { ctrlKey: true });
      // Host disables the editor before answering
      slowHost.data.flags = { disabled: true };
      await vi.advanceTimersByTimeAsync(400);
      expect(slowHost.sent).toHaveLength(0);
      slowHost.r.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('R1: clicking Save preserves typed text across blur when host updated value with no change action', () => {
    const host = mountDocument(
      {
        root: {
          type: 'editable_text',
          props: { value: copyOf('/doc/text', 'initial'), submitLabel: 'Save' },
          on: {
            submit: { type: 'save', payload: { text: { $event: '/value' } } },
          },
        },
      },
      {
        data: { doc: { text: 'initial' } },
        actions: ['save'],
      },
    );

    const textarea = host.r.element.querySelector('textarea') as HTMLTextAreaElement;
    const submitBtn = host.r.element.querySelector('.as-editable-text-submit') as HTMLButtonElement;

    textarea.focus();
    input(textarea, 'user edit');

    // Host updates value while user is editing (no change action -> isBehind becomes true)
    host.data.doc = { text: 'server update' };
    host.redraw();
    expect(textarea.value).toBe('user edit');

    // Real click sequence: pointerdown on Save -> textarea blur -> click on Save
    submitBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    textarea.blur();
    // Typed text must survive blur before click fires
    expect(textarea.value).toBe('user edit');
    submitBtn.click();

    expect(host.diagnostics.some((d) => d.code === 'action_swapped')).toBe(false);
    expect(host.sent).toEqual([{ type: 'save', payload: { text: 'user edit' } }]);
    host.r.destroy();
  });

  it('R2: late text press_problem clears editableText.isBehind so subsequent host redraw does not overwrite draft', async () => {
    vi.useFakeTimers();
    try {
      const host = mountDocument(
        {
          root: {
            type: 'editable_text',
            props: { value: copyOf('/local/draft', 'start'), submitLabel: 'Save' },
            on: {
              change: stores('/local/draft'),
              submit: [
                { type: 'save', payload: { text: copyOf('/local/draft') } },
                { set: { '/local/draft': '' } },
              ],
            },
          },
        },
        {
          data: { local: { draft: 'start' } },
          refuses: ['draft'],
          actions: ['save'],
        },
      );

      const textarea = host.r.element.querySelector('textarea') as HTMLTextAreaElement;
      textarea.focus();
      input(textarea, 'typed text');

      // Submit waits for the slow change echo and times out with press_problem
      keyDown(textarea, 'Enter', { ctrlKey: true });
      await vi.advanceTimersByTimeAsync(2500);
      expect(host.diagnostics.some((d) => d.code === 'press_problem')).toBe(true);
      expect(textarea.value).toBe('typed text');

      // Blur and trigger a host redraw with stale value; typed draft must stay intact
      textarea.blur();
      host.redraw();
      expect(textarea.value).toBe('typed text');
      host.r.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('R3: undoing a typed edit clears isEdited so switching to record B syncs and sends B text', async () => {
    vi.useFakeTimers();
    try {
      const host = mountDocument(
        {
          root: {
            type: 'editable_text',
            props: { value: copyOf('/rec/text', '') },
            on: {
              submit: {
                type: 'save',
                payload: { rec: copyOf('/rec/id'), text: { $event: '/value' } },
              },
            },
          },
        },
        { data: { rec: { id: 'A', text: 'A text' } }, actions: ['save'] },
      );

      const textarea = host.r.element.querySelector('textarea') as HTMLTextAreaElement;
      textarea.focus();
      // Type one character then delete it (net unchanged vs known 'A text')
      input(textarea, 'A text!');
      input(textarea, 'A text');

      // Switch to record B while focused
      host.data.rec = { id: 'B', text: 'B text' };
      host.redraw();
      expect(textarea.value).toBe('B text');

      await vi.advanceTimersByTimeAsync(3000);
      keyDown(textarea, 'Enter', { ctrlKey: true });
      expect(host.sent).toEqual([{ type: 'save', payload: { rec: 'B', text: 'B text' } }]);
      host.r.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
