// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { parseA2uiUserAction } from '../src/adapters/a2ui/index.js';
import { sanitizeChoiceState } from '../src/adapters/a2ui/sanitize.js';
import { parseAgUiSurfaceEvent, sanitizeAgUiChoiceState } from '../src/adapters/ag-ui/index.js';
import { createOpenUiActionBridge } from '../src/adapters/openui/index.js';
import {
  createChoiceController,
  readChoiceOptionNotes,
  renderChoiceSurfaceHtml,
  type ChoiceActionV1,
  type ChoiceStateV1,
  type ChoiceSurfaceSpecV1,
} from '../src/choice/index.js';
import { createMemoryStateStore } from '../src/core/index.js';
import { createStatusMarkSvg, createStatusViewRenderer, getStatusViewCss, renderStatusViewHtml, resolveStatusMeta, shapeOfState } from '../src/web/index.js';

const spec = (selection_mode: 'single' | 'multiple'): ChoiceSurfaceSpecV1 => ({
  schema: 'agent-surfaces.choice.v1',
  surface_id: 'choice-notes',
  prompt: 'Which way?',
  selection_mode,
  options: [
    { id: 'a', label: 'First' },
    { id: 'b', label: 'Second' },
    { id: '__proto__', label: 'Third' },
  ],
});

function setUp(mode: 'single' | 'multiple') {
  const sent: ChoiceActionV1[] = [];
  const stateStore = createMemoryStateStore<ChoiceStateV1>();
  const controller = createChoiceController({
    spec: spec(mode),
    host: { stateStore, dispatch: (action) => (sent.push(action), { ok: true, status: 'ok' }) },
  });
  return { controller, sent, stateStore };
}

describe('the note of one option', () => {
  it('never changes the selection, and goes only with a selected option', async () => {
    const { controller, sent } = setUp('single');
    await controller.selectOption('a');
    await controller.setOptionNote('a', 'About the first');
    expect(controller.getState().selectedOptionIds).toEqual(['a']);
    await controller.selectOption('b');
    expect(controller.getState().optionNotes).toEqual([{ option_id: 'a', note: 'About the first' }]);
    await controller.commitSelection();
    expect(sent[0]).not.toHaveProperty('option_notes');
    await controller.selectOption('a');
    await controller.commitSelection();
    expect(sent[1]).toMatchObject({ option_ids: ['a'], option_notes: [{ option_id: 'a', note: 'About the first' }] });
  });

  it('keeps one note for each of several options, in the order of the selection', async () => {
    const { controller, sent, stateStore } = setUp('multiple');
    for (const id of ['a', 'b', '__proto__']) await controller.toggleOption(id);
    await controller.setOptionNote('__proto__', 'three');
    await controller.setOptionNote('a', 'one');
    await controller.setOptionNote('b', '   ');
    await controller.setOptionNote('gone', 'nobody');
    await controller.commitSelection();
    const notes = [{ option_id: 'a', note: 'one' }, { option_id: '__proto__', note: 'three' }];
    expect(sent[0]).toMatchObject({ option_ids: ['a', 'b', '__proto__'], option_notes: notes });
    expect(controller.getState()).toMatchObject({ committed: true, committedOptionNotes: notes });
    // The store gives the notes back.
    const again = createChoiceController({ spec: spec('multiple'), stateStore });
    expect((await again.hydrate()).optionNotes).toEqual(expect.arrayContaining(notes));
  });

  it('opens a confirmed answer again when a note of it changes, and sends the same answer only one time', async () => {
    const { controller, sent } = setUp('multiple');
    await controller.selectOption('a');
    await controller.setOptionNote('a', 'one');
    await controller.commitSelection();
    await controller.commitSelection();
    expect(sent).toHaveLength(1);
    await controller.setOptionNote('b', 'not selected');
    expect(controller.getState().committed).toBe(true);
    await controller.setOptionNote('a', 'two');
    expect(controller.getState().committed).toBe(false);
    await controller.commitSelection();
    expect(sent).toHaveLength(2);
    await controller.setOptionNote('a', '');
    await controller.setOptionNote('b', '');
    expect(controller.getState()).not.toHaveProperty('optionNotes');
  });

  it('draws the note control on each selected option only, with safe text', () => {
    const html = renderChoiceSurfaceHtml(spec('multiple'), {
      selectedOptionIds: ['a', 'b'],
      optionNotes: [{ option_id: 'a', note: '</textarea><script>x</script>' }],
    });
    const root = document.createElement('div');
    root.innerHTML = html;
    const notes = [...root.querySelectorAll<HTMLDetailsElement>('.as-choice-option-note')];
    expect(notes.map((el) => [el.dataset['optionId'], el.hasAttribute('open')])).toEqual([['a', true], ['b', false]]);
    expect(html).not.toContain('<script>');
    expect(notes[0]?.querySelector('summary')?.getAttribute('aria-label')).toBe('Note for First');
  });

  it('goes through every adapter, and a wrong one stops the action', async () => {
    const option_notes = [{ option_id: 'a', note: 'one' }];
    const context = { option_ids: ['a'], options: [{ id: 'a', label: 'First' }], option_notes };
    const parse = (more: object) => parseA2uiUserAction({ userAction: { name: 'choice.select_option', surfaceId: 'c', context: { ...context, ...more } } });
    const parsed = parse({});
    expect(JSON.stringify(parsed)).toContain(JSON.stringify({ option_notes }).slice(1, -1));
    const parseAgUi = (more: object) =>
      parseAgUiSurfaceEvent(
        { type: 'TOOL_CALL_RESULT', toolCallId: 'call-1', messageId: 'm-1', content: JSON.stringify({ surfaceId: 'c', action: { type: 'select_option', ...context, ...more } }) },
        { allowedToolCallIds: new Set(['call-1']) },
      );
    expect(JSON.stringify(parseAgUi({}))).toContain(JSON.stringify({ option_notes }).slice(1, -1));
    for (const wrong of [[{ option_id: 'b', note: 'x' }], 'text', [{ option_id: 'a' }]]) {
      expect([parse({ option_notes: wrong }).ok, parseAgUi({ option_notes: wrong }).ok]).toEqual([false, false]);
    }

    const sent: unknown[] = [];
    const bridge = createOpenUiActionBridge({ surfaceId: 'c', adapter: { dispatch: (action) => (sent.push(action), { ok: true, status: 'ok' }) } });
    const message = (more: object) => ({ protocol: 'openui', surfaceId: 'c', schema: 'agent-surfaces.choice.v1', action: { type: 'select_option', surface_id: 'c', ...context, ...more } });
    expect((await bridge.dispatch(message({}))).ok).toBe(true);
    expect(sent[0]).toMatchObject({ option_notes });
    expect((await bridge.dispatch(message({ option_notes: [{ option_id: 'b', note: 'x' }] }))).ok).toBe(false);

    for (const clean of [sanitizeChoiceState, sanitizeAgUiChoiceState]) expect(clean({ optionNotes: option_notes })).toMatchObject({ optionNotes: option_notes });
    expect(readChoiceOptionNotes([{ option_id: 'a', note: 'x' }, { option_id: 'a', note: 'y' }, { option_id: 'b', note: ' ' }])).toEqual([{ option_id: 'a', note: 'y' }]);
  });
});

describe('the sign of a state', () => {
  it('is a warning for each state that waits, and the live ring for each one that works', () => {
    const shape = (kind: string, value: string): string => resolveStatusMeta(kind, value).shape;
    expect([shape('activity', 'waiting'), shape('attention', 'input'), shape('tool', 'awaiting_approval')]).toEqual(['warning', 'warning', 'warning']);
    expect([shape('activity', 'working'), shape('tool', 'running'), shape('presence', 'active'), shape('delivery', 'steering')]).toEqual(['ring', 'ring', 'ring', 'ring']);
    // A failure never looks like something that waits.
    expect(shape('attention', 'failure')).toBe('cross');
    expect(['Active', 'in-progress', 'Needs you', 'pending', 'question', 'done', 'constructor', null].map(shapeOfState)).toEqual(['ring', 'ring', 'warning', 'warning', 'question', 'dot', 'dot', 'dot']);
  });

  it('turns, and stands still for a person who wants less motion', () => {
    expect(createStatusMarkSvg(document, 'ring').querySelector('.as-active-arc')).not.toBeNull();
    for (const css of [readFileSync('src/web/primitives.css', 'utf8'), getStatusViewCss()]) {
      expect(css).toMatch(/\.as-active-arc \{[^}]*animation: [\w-]+ 1\.4s linear infinite/);
      expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*(?:[^{}]*\{[^{}]*\}\s*)*[^{}]*\.as-active-arc[^{}]*\{[^{}]*animation: none/);
    }
  });

  it('shows the same signs in a status table (DOM and OpenUI HTML)', () => {
    const view = createStatusViewRenderer();
    const row = (id: string, value: string) => ({ id, cells: { name: { kind: 'link', label: id, href: 'https://example.org/' }, state: { kind: 'status', value, tone: 'progress' } } });
    const statusSpec = {
      schema: 'agent-surfaces.status-view.v1',
      surface_id: 'signs',
      title: 'Signs',
      sections: [{ kind: 'table', id: 't', columns: [{ id: 'name', label: 'Name' }, { id: 'state', label: 'State' }], rows: [row('r1', 'active'), row('r2', 'pending'), row('r3', 'done')] }],
    } as never;
    view.update(statusSpec);
    expect([...view.element.querySelectorAll('.as-sv-status')].map((el) => (el.firstElementChild as HTMLElement).dataset['shape'] ?? 'dot')).toEqual(['ring', 'warning', 'dot']);
    view.destroy();

    const htmlRoot = document.createElement('div');
    htmlRoot.innerHTML = renderStatusViewHtml(statusSpec);
    expect([...htmlRoot.querySelectorAll('.as-sv-status')].map((el) => (el.firstElementChild as HTMLElement).dataset['shape'] ?? 'dot')).toEqual(['ring', 'warning', 'dot']);
    expect(htmlRoot.querySelectorAll('.as-sv-status-mark svg.as-status-mark-svg')).toHaveLength(2);
    expect(htmlRoot.querySelectorAll('.as-sv-status-dot')).toHaveLength(1);
  });
});
