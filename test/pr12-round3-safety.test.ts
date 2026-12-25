// @vitest-environment happy-dom
/**
 * The rules that decide which action goes out and which value stays on the screen. Each test here
 * protects one rule: when somebody removes this rule, the test fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Action, Resolved } from '../src/runtime/surface.js';
import { mountSurface, renderSafeMarkdown, type WebRendererOptions } from '../src/web/index.js';
import {
  byKey,
  change,
  copyOf,
  fieldAt,
  find,
  focusedKey,
  goButton,
  input,
  keyDown,
  mountDocument,
  node,
  pointerDown,
  pointerUp,
  sends,
  stores,
  tap,
  useTestClock,
  wait,
} from './web-helpers.js';

const mount = (tree: Resolved, options: Partial<WebRendererOptions> = {}) => {
  const events: string[] = [];
  const sent: unknown[] = [];
  const codes: string[] = [];
  const r = mountSurface(document.body, tree, {
    surfaceId: 's',
    actionSwapCooldownMs: 0,
    onEvent: ({ nodeKey, eventName }) => events.push(`${nodeKey}:${eventName}`),
    onAction: ({ payload }) => sent.push(payload),
    onDiagnostic: ({ code }) => codes.push(code),
    ...options,
  });
  return { r, events, sent, codes };
};
const stack = (children: Resolved[]) => node('root', 'stack', {}, { children });
const button = (key: string, ...press: unknown[]) =>
  node(key, 'button', { label: key }, { on: { press: press as Action[] } });
/** An event that stores its own value at this path. */
const holeAt = (path: string): Action[] => [
  { set: [{ path, value: null }], holes: [{ at: '/set/0/value', from: '/value' }] },
];
const boxIn = (r: Parameters<typeof find>[0]) => find<HTMLInputElement>(r, 'input');

beforeEach(useTestClock);
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('PR #12 round 3: safety rules', () => {
  describe('a held press goes out only for the action that it started on', () => {
    const version = (revision: string) => ({ type: 'pay', payload: {}, expect: { path: ['server', 'rev'], revision } });
    const writes = (path: string) => ({ set: [{ path, value: true }] });
    const shows = (name: string) => ({ type: 'pay', payload: {}, optimistic: [{ op: 'set', path: ['server', name], value: true }] });
    const changes: Record<string, readonly [unknown, unknown]> = {
      'a newer version of the data': [version('1'), version('2')],
      'a write to another place': [writes('/local/a'), writes('/local/b')],
      'an optimistic write to another place': [shows('a'), shows('b')],
      'an empty payload in the place of none': [{ type: 'pay', payload: null }, { type: 'pay', payload: {} }],
      'one more action': [{ type: 'pay' }, { type: 'pay', payload: { twice: true } }],
    };

    it.each(Object.entries(changes))('not for %s', (_, [before, after]) => {
      const { r, events, codes } = mount(button('b', before));
      pointerDown(byKey(r, 'b'));
      r.update(button('b', after));
      pointerUp(byKey(r, 'b'));
      expect([events, codes]).toEqual([[], ['action_swapped']]);
      tap(byKey(r, 'b'));
      expect(events).toEqual(['b:press']);
      r.destroy();
    });

    it('not for another text that the host put in the field', () => {
      const Tree = (value: string) =>
        stack([
          node('f', 'field', { value }, { name: 'Note', on: { change: holeAt('/local/f') } }),
          button('save', { type: 'save', payload: { text: value } }),
        ]);
      const { r, sent, codes } = mount(Tree('mine'));
      pointerDown(byKey(r, 'save'));
      r.update(Tree('of somebody else'));
      pointerUp(byKey(r, 'save'));
      expect([sent, codes]).toEqual([[], ['action_swapped']]);
      r.destroy();
    });

    it('not for the card around the button where the pointer went down', () => {
      const card = node('card', 'card', {}, {
        on: { press: sends('open') },
        children: [node('t', 'text', { text: 'Report' }), button('delete', { type: 'delete' })],
      });
      const { r, events } = mount(card);
      pointerDown(byKey(r, 'delete'));
      pointerUp(byKey(r, 'card'));
      expect(events).toEqual([]);
      r.destroy();
    });
  });

  it('an edit goes out although a newer version of the data came while the person typed', () => {
    const Field = (revision: string) => {
      const commit = { ...sends('rename')[0], expect: { path: ['server', 'rev'], revision } } as Action;
      return node('f', 'field', { value: 'Old' }, { name: 'Title', on: { commit: [commit] } });
    };
    const { r, sent } = mount(Field('1'), { actionSwapCooldownMs: 250 });
    input(boxIn(r), 'New');
    r.update(Field('2'));
    change(boxIn(r));
    expect(sent).toEqual(['New']);
    r.destroy();
  });

  it('Enter goes out at once when the first letter adds its action', () => {
    const Field = (value: string) =>
      node('f', 'field', { value }, {
        name: 'Message',
        on: { change: holeAt('/local/f'), ...(value && { submit: sends('send') }) },
      });
    const { r, sent } = mount(Field(''), {
      actionSwapCooldownMs: 250,
      onEvent: ({ eventName, value }) => eventName === 'change' && r.update(Field(String(value))),
    });
    input(boxIn(r), 'a');
    keyDown(boxIn(r), 'Enter');
    expect(sent).toEqual(['a']);
    r.destroy();
  });

  it('a value that stops to follow a text never gets this text again', () => {
    const Tree = (value: string, other: string) =>
      stack([
        node('f', 'field', { value }, { name: 'Note', on: { change: holeAt('/local/f') } }),
        button('save', { type: 'save', payload: { text: other } }),
      ]);
    const { r, sent } = mount(Tree('', ''));
    for (const [value, other] of [['a', 'a'], ['ab', 'a']] as const) {
      input(boxIn(r), value);
      r.update(Tree(value, other));
    }
    input(boxIn(r), 'abc'); // The host did not draw this one yet.
    tap(byKey(r, 'save'));
    expect(sent).toEqual([{ text: 'a' }]);
    r.destroy();
  });

  it('a later press never overtakes one that waits for the host', async () => {
    const nodes = {
      root: { type: 'stack', children: ['note', 'save', 'ping'] },
      note: fieldAt('/local/note'),
      save: goButton({ type: 'save', payload: { note: copyOf('/local/note') } }),
      ping: goButton({ type: 'ping' }),
    };
    const { r, sent } = mountDocument(nodes, { actions: ['save', 'ping'], answerAfter: 100 });
    input(boxIn(r), 'x');
    tap(byKey(r, 'save'));
    tap(byKey(r, 'ping'));
    expect(sent).toEqual([]);
    await wait(1_000);
    expect(sent.map(({ type }) => type)).toEqual(['save', 'ping']);
    r.destroy();
  });

  it('a commit that waited never writes its older text over a newer one', async () => {
    const commit = [{ type: 'rename', payload: { title: copyOf('/local/title') } }, stores('/local/title')];
    const { r, sent, data } = mountDocument(
      { root: fieldAt('/local/title', { commit }) },
      { actions: ['rename'], answerAfter: 300 },
    );
    input(boxIn(r), 'ab');
    change(boxIn(r));
    await wait(50);
    input(boxIn(r), 'abc');
    await wait(3_000);
    expect(sent.map(({ payload }) => payload)).toEqual([{ title: 'ab' }]);
    expect([boxIn(r).value, data.local]).toEqual(['abc', { title: 'abc' }]);
    r.destroy();
  });

  it('a draw never writes into an open input method', () => {
    const Field = (value: string) => node('f', 'field', { value }, { name: 'Note' });
    const { r } = mount(Field('one'));
    const box = boxIn(r);
    box.focus();
    box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    r.update(Field('two'));
    expect(box.value).toBe('one');
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    expect(box.value).toBe('two');
    r.destroy();
  });

  it('a field keeps its text when the document stores it and never shows it there', async () => {
    const nodes = { root: { type: 'field', name: 'Note', on: { change: stores('/local/note') } } };
    const { r, data, redraw } = mountDocument(nodes);
    const box = boxIn(r);
    box.focus();
    input(box, 'hello');
    await wait(1_500);
    redraw();
    box.blur();
    redraw();
    expect([box.value, data.local]).toEqual(['hello', { note: 'hello' }]);
    r.destroy();
  });

  it('a field keeps its text in a draw that takes its events away', () => {
    const Field = (on: Resolved['on'] = {}) => node('f', 'field', { value: '', locked: true }, { name: 'Note', on });
    const { r } = mount(node('f', 'field', { value: '' }, { name: 'Note', on: { change: holeAt('/local/f') } }));
    input(boxIn(r), 'hello');
    r.update(Field());
    expect(boxIn(r).value).toBe('hello');
    r.destroy();
  });

  describe('a toggle', () => {
    const Toggle = (on: boolean, write?: Resolved['write']) =>
      node('t', 'toggle', { on }, { name: 'Alerts', on: { change: sends('set') }, ...(write && { write }) });
    const flip = (box: HTMLInputElement) => {
      box.checked = true;
      change(box);
    };

    it('keeps the new value while the host saves it', async () => {
      const { r } = mount(Toggle(false), { onAction: () => r.update(Toggle(false, 'saving')) });
      flip(boxIn(r));
      expect(boxIn(r).checked).toBe(true);
      await wait(5_000);
      expect(boxIn(r).checked).toBe(true);
      r.update(Toggle(false)); // The host did not take the value.
      expect(boxIn(r).checked).toBe(false);
      r.destroy();
    });

    it('goes back at once when the host refuses the value after some promises', async () => {
      const { r } = mount(Toggle(false), {
        onAction: () => {
          let steps = Promise.resolve();
          for (let i = 0; i < 20; i++) steps = steps.then(() => undefined);
          void steps.then(() => r.update(Toggle(false)));
        },
      });
      flip(boxIn(r));
      for (let i = 0; i < 40; i++) await Promise.resolve();
      expect(boxIn(r).checked).toBe(false);
      r.destroy();
    });
  });

  it('a hint that opens never takes the focus', () => {
    const Tree = (open: boolean) =>
      stack([
        button('a', { type: 'a' }),
        node('h', 'overlay', { kind: 'hint', open }, { children: [button('anchor', { type: 'b' }), button('more', { type: 'c' })] }),
      ]);
    const { r } = mount(Tree(false));
    byKey(r, 'a').focus();
    r.update(Tree(true));
    expect(focusedKey()).toBe('a');
    r.destroy();
  });

  it.each([
    ['a link', '[a\u202eb](https://docs.example.org/)', 'a'],
    ['code in a line', 'x `a\u202eb`', 'code'],
    ['a code block', '```\na\u202eb\n```', 'pre'],
  ])('%s in a Markdown text shows its hidden characters', (_, source, selector) => {
    const container = document.createElement('div');
    renderSafeMarkdown(document, container, source, {});
    expect(container.querySelector(selector)!.textContent).toContain('a[U+202E]b');
  });
});
