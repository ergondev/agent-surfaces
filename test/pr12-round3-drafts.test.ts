// @vitest-environment happy-dom
/** What a press sends while the person types and the host draws late, and what counts as a swap. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Json } from '../src/runtime/core.js';
import type { Action, Resolved } from '../src/runtime/surface.js';
import { fillPlaces, findPlaces } from '../src/web/guard.js';
import { mountSurface } from '../src/web/index.js';
import {
  byKey,
  change,
  composer,
  copyOf,
  fieldAt,
  find,
  goButton,
  input,
  keyDown,
  mountDocument,
  node,
  pointerDown,
  pointerUp,
  stores,
  tap,
  typeText,
  useTestClock,
  wait,
} from './web-helpers.js';

/** Mount a tree and record what the host hears. */
const mountTree = (tree: Resolved) => {
  const sent: unknown[] = [];
  const codes: string[] = [];
  const r = mountSurface(document.body, tree, {
    surfaceId: 's',
    onAction: ({ type, payload }) => sent.push([type, payload]),
    onDiagnostic: ({ code }) => codes.push(code),
  });
  return { r, sent, codes };
};
const typedText = { at: '/payload/name', from: '/value' };

beforeEach(useTestClock);
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('PR #12 round 3: drafts, late hosts and swaps', () => {
  describe('a payload that the person did not change is a swap', () => {
    const typed: Record<string, { kind: string; keys: string[]; from: unknown; to: unknown }> = {
      'a number': { kind: 'number', keys: ['1', '10', '100'], from: 10, to: 100 },
      'a word': { kind: 'text', keys: ['staging', 'production'], from: 'staging', to: 'production' },
      'nothing at all': { kind: 'text', keys: ['x'], from: null, to: '' },
    };
    for (const [name, { kind, keys, from, to }] of Object.entries(typed)) {
      const Tree = (value: unknown, payload: unknown) =>
        node('root', 'stack', {}, {
          children: [
            node('f', 'field', { value, kind }, {
              name: 'Search',
              on: { change: [{ set: [{ path: '/search', value: null }], holes: [{ at: '/set/0/value', from: '/value' }] }] },
            }),
            node('b', 'button', { label: 'Go' }, { on: { press: [{ type: 'go', payload: { value: payload } } as Action] } }),
          ],
        });
      const typeAll = (r: ReturnType<typeof mountTree>['r']) => {
        for (const key of keys) {
          input(find<HTMLInputElement>(r, 'input'), key);
          r.update(Tree(kind === 'number' ? Number(key) : key, from));
        }
        return keys.at(-1)!;
      };

      it(`${name} that the person typed before does not excuse it`, async () => {
        const { r, sent, codes } = mountTree(Tree('', from));
        const last = typeAll(r);
        const value = kind === 'number' ? Number(last) : last;
        await wait(60_000);
        pointerDown(byKey(r, 'b'));
        r.update(Tree(value, to));
        pointerUp(byKey(r, 'b'));
        expect(sent).toEqual([]);
        tap(byKey(r, 'b')); // The person did not see the new action for a long time.
        expect(sent).toEqual([]);
        expect(codes).toEqual(['action_swapped', 'action_cooldown']);
        await wait(250);
        tap(byKey(r, 'b'));
        expect(sent).toEqual([['go', { value: to }]]);
        r.destroy();
      });
    }
  });

  describe('a draw that comes before the answer', () => {
    const late = { actions: ['send'], answerAfter: 200, storesLate: true };
    const message = [{ type: 'send', payload: { text: 'hello' } }];

    for (const [name, press] of Object.entries({
      Enter: (r: ReturnType<typeof mountDocument>['r']) => keyDown(find(r, 'input'), 'Enter'),
      'the button': (r: ReturnType<typeof mountDocument>['r']) => tap(byKey(r, 'go')),
    })) {
      for (const isPressFirst of [false, true]) {
        it(`does not make ${name} send the old text, ${isPressFirst ? 'after' : 'before'} the press`, async () => {
          const { r, sent, data, redraw } = mountDocument(composer, late);
          const box = find<HTMLInputElement>(r, 'input');
          box.focus();
          await typeText(box, 'hello', 0);
          await wait(20);
          if (isPressFirst) press(r);
          redraw();
          await wait(20);
          if (!isPressFirst) press(r);
          await wait(3_000);
          expect(sent).toEqual(message);
          expect([box.value, data.local]).toEqual(['', { draft: '' }]);
          r.destroy();
        });
      }
    }

    it('does not put a sent message back into the box', async () => {
      const { r, sent, redraw } = mountDocument(composer, { ...late, answerAfter: 300 });
      const box = find<HTMLInputElement>(r, 'input');
      box.focus();
      await typeText(box, 'hello', 50);
      await wait(1_000);
      keyDown(box, 'Enter');
      await wait(50);
      redraw();
      expect(box.value).toBe('');
      await wait(210);
      tap(byKey(r, 'go'));
      await wait(3_000);
      expect(sent).toEqual(message);
      r.destroy();
    });

    it('does not shorten a text after the person leaves the box', async () => {
      const { r, sent, redraw } = mountDocument(composer, late);
      const box = find<HTMLInputElement>(r, 'input');
      box.focus();
      await typeText(box, 'hello', 40);
      box.blur();
      redraw();
      expect(box.value).toBe('hello');
      tap(byKey(r, 'go'));
      await wait(3_000);
      expect(sent).toEqual(message);
      r.destroy();
    });

    it('does not write an old text over the new one, also when the answer takes 1.5 s', async () => {
      const { r, data, redraw } = mountDocument(composer, { ...late, answerAfter: 1_500 });
      const box = find<HTMLInputElement>(r, 'input');
      box.focus();
      await typeText(box, 'hello', 40);
      const seen = new Set<string>();
      for (let i = 0; i < 40; i++) {
        if (i % 7 === 0) redraw(); // An answer streams in beside the box.
        await wait(50);
        seen.add(box.value);
      }
      await typeText(box, '!', 3_000);
      expect([...seen]).toEqual(['hello']);
      expect([box.value, data.local]).toEqual(['hello!', { draft: 'hello!' }]);
      r.destroy();
    });
  });

  describe('old data just after a key is not the answer to this key', () => {
    /** Each key comes together with a draw that was due at the same time. */
    const typeAndDraw = async (box: HTMLInputElement, letters: string, redraw: () => void) => {
      for (const letter of letters) {
        setTimeout(() => {
          keyDown(box, letter);
          input(box, box.value + letter);
        }, 50);
        setTimeout(redraw, 50);
        await wait(50);
      }
    };
    const hosts = {
      'of a host that draws all the time': {},
      'of a host that shows that it is busy': { drawsAtOnce: true },
    };

    for (const [name, host] of Object.entries(hosts)) {
      for (const answerAfter of [100, 300]) {
        for (const isEnter of [true, false]) {
          it(`${name}: ${isEnter ? 'Enter' : 'the button'}, answers after ${answerAfter} ms`, async () => {
            const { r, sent, data, redraw } = mountDocument(composer, {
              actions: ['send'], storesLate: true, answerAfter, ...host,
            });
            const box = find<HTMLInputElement>(r, 'input');
            box.focus();
            await typeAndDraw(box, 'hello world', redraw);
            expect(box.value).toBe('hello world');
            if (isEnter) keyDown(box, 'Enter');
            else tap(byKey(r, 'go'));
            const seen = new Set<string>();
            for (let i = 0; i < 100; i++) {
              await wait(20);
              redraw();
              seen.add(box.value);
            }
            expect(sent).toEqual([{ type: 'send', payload: { text: 'hello world' } }]);
            expect([...seen].filter((text) => text !== 'hello world')).toEqual(['']);
            expect(data.local).toEqual({ draft: '' });
            r.destroy();
          });
        }
      }
    }

    it('of a slider and of a toggle, so they never jump back', async () => {
      const nodes = {
        root: { type: 'stack', children: ['level', 'alerts'] },
        level: { type: 'slider', name: 'Level', props: { value: copyOf('/local/level', 10), min: 0, max: 100 }, on: { change: stores('/local/level') } },
        alerts: { type: 'toggle', name: 'Alerts', props: { on: copyOf('/local/on', false) }, on: { change: stores('/local/on') } },
      };
      const { r, redraw } = mountDocument(nodes, { storesLate: true, answerAfter: 300 });
      const slider = find<HTMLInputElement>(r, '[type="range"]');
      const box = find<HTMLInputElement>(r, '[type="checkbox"]');
      setTimeout(() => {
        input(slider, '60');
        change(slider);
        box.checked = true;
        change(box);
      }, 50);
      setTimeout(redraw, 50);
      await wait(50);
      const seen = new Set<string>();
      for (let i = 0; i < 100; i++) {
        seen.add(`${slider.value} ${box.checked}`);
        await wait(20);
        redraw();
      }
      expect([...seen]).toEqual(['60 true']);
      r.destroy();
    });

    it('but an old value inside the event tells that the host refused the new one', () => {
      const Tree = () =>
        node('root', 'stack', {}, {
          children: [
            node('level', 'slider', { value: 10, min: 0, max: 100 }, { name: 'Level', on: { change: [{ type: 'set' } as Action] } }),
            node('alerts', 'toggle', { on: false }, { name: 'Alerts', on: { change: [{ type: 'set' } as Action] } }),
          ],
        });
      const r = mountSurface(document.body, Tree(), { surfaceId: 's', onAction: () => r.update(Tree()) });
      const slider = find<HTMLInputElement>(r, '[type="range"]');
      const box = find<HTMLInputElement>(r, '[type="checkbox"]');
      input(slider, '60');
      change(slider);
      box.checked = true;
      change(box);
      expect([slider.value, box.checked]).toEqual(['10', false]);
      r.destroy();
    });
  });

  describe('fast changes of one control arrive in their order', () => {
    it('a toggle that goes on, off and on', async () => {
      const nodes = {
        root: {
          type: 'toggle',
          name: 'Alerts',
          props: { on: copyOf('/local/on', false) },
          on: { change: [{ type: 'set_on', payload: { on: { $event: '/value' } } }, stores('/local/on')] },
        },
      };
      for (const answerAfter of [100, 300]) {
        const { r, sent, data } = mountDocument(nodes, { actions: ['set_on'], answerAfter });
        const box = find<HTMLInputElement>(r, 'input');
        for (let i = 0; i < 3; i++) {
          box.checked = !box.checked;
          change(box);
          await wait(80);
        }
        await wait(3_000);
        expect(sent.map(({ payload }) => payload)).toEqual([{ on: true }, { on: false }, { on: true }]);
        expect([box.checked, data.local]).toEqual([true, { on: true }]);
        r.destroy();
      }
    });

    it('a slider that goes one step up, down and up', async () => {
      const nodes = {
        root: {
          type: 'slider',
          name: 'Volume',
          props: { value: copyOf('/local/v', 10), min: 0, max: 100 },
          on: { change: stores('/local/v'), commit: { type: 'set', payload: { v: { $event: '/value' } } } },
        },
      };
      const { r, sent, diagnostics } = mountDocument(nodes, { actions: ['set'], answerAfter: 300 });
      const slider = find<HTMLInputElement>(r, 'input');
      for (const [key, value] of [['ArrowRight', '11'], ['ArrowLeft', '10'], ['ArrowRight', '11']] as const) {
        keyDown(slider, key);
        input(slider, value);
        change(slider);
        await wait(80);
      }
      await wait(3_000);
      expect(sent.map(({ payload }) => payload)).toEqual([{ v: 11 }, { v: 10 }, { v: 11 }]);
      expect([slider.value, diagnostics]).toEqual(['11', []]);
      r.destroy();
    });

    it('a message with the text of the event itself never waits', async () => {
      const nodes = {
        root: fieldAt('/local/draft', {
          submit: { type: 'send', payload: { text: { $event: '/value' }, thread: null } },
        }),
      };
      const { r, sent } = mountDocument(nodes, { actions: ['send'], answerAfter: 300 });
      const box = find<HTMLInputElement>(r, 'input');
      await typeText(box, 'hello', 10);
      keyDown(box, 'Enter');
      await typeText(box, '!', 1_000);
      expect(sent).toEqual([{ type: 'send', payload: { text: 'hello', thread: null } }]);
      r.destroy();
    });
  });

  describe('a button with a copy of a draft waits for the first answer', () => {
    for (const answerAfter of [undefined, 100, 400]) {
      it(`with the first text of an empty field, host ${answerAfter ?? 0} ms`, async () => {
        const nodes = {
          root: { type: 'stack', children: ['title', 'save'] },
          title: fieldAt('/local/title'),
          save: goButton({ type: 'save', payload: { title: copyOf('/local/title') } }),
        };
        const { r, sent, diagnostics } = mountDocument(nodes, { actions: ['save'], answerAfter });
        input(find<HTMLInputElement>(r, 'input'), 'My title');
        await wait(80);
        tap(byKey(r, 'save'));
        await wait(3_000);
        expect(sent).toEqual([{ type: 'save', payload: { title: 'My title' } }]);
        expect(diagnostics).toEqual([]);
        r.destroy();
      });
    }

    it('with a form that is one value of the action', async () => {
      const nodes = {
        root: { type: 'stack', children: ['a', 'b', 'send'] },
        a: fieldAt('/local/form/a'),
        b: fieldAt('/local/form/b'),
        send: goButton([{ type: 'send', payload: { form: copyOf('/local/form') } }, { set: { '/local/form': {} } }]),
      };
      const { r, sent } = mountDocument(nodes, { actions: ['send'], answerAfter: 200, data: { local: { form: {} } } });
      input(find<HTMLInputElement>(r, '[data-as-key="a"] input'), 'bob');
      await wait(1_000);
      input(find<HTMLInputElement>(r, '[data-as-key="b"] input'), 'hi');
      await wait(50);
      tap(byKey(r, 'send'));
      await wait(3_000);
      expect(sent).toEqual([{ type: 'send', payload: { form: { a: 'bob', b: 'hi' } } }]);
      r.destroy();
    });

    it('with a slider and a toggle', async () => {
      const nodes = {
        root: { type: 'stack', children: ['level', 'alerts', 'save'] },
        level: { type: 'slider', name: 'Level', props: { value: copyOf('/local/level', 10), min: 0, max: 100 }, on: { change: stores('/local/level') } },
        alerts: { type: 'toggle', name: 'Alerts', props: { on: copyOf('/local/on', false) }, on: { change: stores('/local/on') } },
        save: goButton({ type: 'save', payload: { level: copyOf('/local/level', 10), on: copyOf('/local/on', false) } }),
      };
      const { r, sent } = mountDocument(nodes, { actions: ['save'], answerAfter: 300 });
      const slider = find<HTMLInputElement>(r, '[type="range"]');
      const box = find<HTMLInputElement>(r, '[type="checkbox"]');
      input(slider, '60');
      change(slider);
      box.checked = true;
      change(box);
      await wait(100);
      tap(byKey(r, 'save'));
      await wait(3_000);
      expect(sent).toEqual([{ type: 'save', payload: { level: 60, on: true } }]);
      r.destroy();
    });

    it('with a field that stores its text only when the person leaves it', async () => {
      const nodes = {
        root: { type: 'stack', children: ['title', 'save'] },
        title: { ...fieldAt('/local/t', {}, 'Old'), on: { commit: stores('/local/t') } },
        save: goButton({ type: 'save', payload: { t: copyOf('/local/t', 'Old') } }),
      };
      const { r, sent } = mountDocument(nodes, { actions: ['save'], answerAfter: 100 });
      const box = find<HTMLInputElement>(r, 'input');
      input(box, 'New');
      await wait(1_500);
      pointerDown(byKey(r, 'save'));
      change(box);
      await wait(60);
      pointerUp(byKey(r, 'save'));
      await wait(2_000);
      expect(sent).toEqual([{ type: 'save', payload: { t: 'New' } }]);
      r.destroy();
    });
  });

  it('a submit that empties the object around the draft also empties the box', async () => {
    const nodes = {
      root: fieldAt('/local/form/draft', {
        submit: [{ type: 'send', payload: { text: copyOf('/local/form/draft') } }, { set: { '/local/form': {} } }],
      }),
    };
    for (const answerAfter of [undefined, 60, 400]) {
      const { r, sent } = mountDocument(nodes, { actions: ['send'], answerAfter, data: { local: { form: {} } } });
      const box = find<HTMLInputElement>(r, 'input');
      box.focus();
      await typeText(box, 'hello', 30);
      await wait(1_000);
      keyDown(box, 'Enter');
      expect(box.value).toBe('');
      await wait(40);
      keyDown(box, 'Enter');
      await wait(3_000);
      expect(sent).toEqual([{ type: 'send', payload: { text: 'hello' } }]);
      r.destroy();
    }
  });

  describe('a commit', () => {
    const editor = {
      root: { type: 'stack', children: ['title', 'done'] },
      title: {
        ...fieldAt('/local/title', { commit: { type: 'rename', payload: { title: copyOf('/local/title', 'Old') } } }, 'Old'),
        when: { value: { $bind: '/local/closed', else: false }, not: true },
      },
      done: goButton({ set: { '/local/closed': true } }),
    };

    for (const answerAfter of [undefined, 100, 400]) {
      it(`goes out when the next click closes the field, host ${answerAfter ?? 0} ms`, async () => {
        const { r, sent, diagnostics } = mountDocument(editor, { actions: ['rename'], answerAfter });
        const box = find<HTMLInputElement>(r, 'input');
        box.focus();
        input(box, 'New title');
        await wait(80);
        pointerDown(byKey(r, 'done'));
        change(box);
        box.blur();
        pointerUp(byKey(r, 'done'));
        await wait(3_000);
        expect(r.element.querySelector('input')).toBeNull();
        expect(sent).toEqual([{ type: 'rename', payload: { title: 'New title' } }]);
        expect(diagnostics).toEqual([]);
        r.destroy();
      });
    }

    it('takes its text at each place with a name of the draft, and at no other place', () => {
      const fill = (payload: Json, optimistic: { op: string; path: Json[]; value?: Json }[] = []) => {
        const actions = [{ type: 'rename', payload, optimistic }];
        const places = findPlaces(actions, '/title/r1', ['"Old', '"']);
        return places && fillPlaces(actions, places, 'New');
      };
      const write = (value: string) => [{ op: 'replace', path: ['server', 'title'], value }];
      expect(fill({ id: 'r1', note: '', title: 'Old' }, write('Old'))).toEqual([
        { type: 'rename', payload: { id: 'r1', note: '', title: 'New' }, optimistic: write('New') },
      ]);
      expect(fill({ note: '', title: '' })).toEqual([
        { type: 'rename', payload: { note: '', title: 'New' }, optimistic: [] },
      ]);
      // Here the old text can be the id of the record, or the text to compare with.
      for (const payload of [{ from: 'Old' }, { id: 'Old', title: 'Old' }, { id: 'r1', note: '' }, 'Old']) {
        expect(fill(payload)).toBeNull();
      }
    });

    it('is reported and not sent with the old text when its text has no certain place', async () => {
      const both = { title: copyOf('/local/title', 'Old'), previous: 'Old' };
      const nodes = {
        ...editor,
        title: { ...editor.title, on: { change: stores('/local/title'), commit: { type: 'rename', payload: both } } },
      };
      const { r, sent, diagnostics, data } = mountDocument(nodes, { actions: ['rename'], answerAfter: 400 });
      const box = find<HTMLInputElement>(r, 'input');
      input(box, 'New title');
      change(box);
      data.local = { closed: true }; // The host takes the field away in its first answer.
      await wait(3_000);
      expect(r.element.querySelector('input')).toBeNull();
      expect(sent).toEqual([]);
      expect(diagnostics.map(({ code, nodeKey }) => [code, nodeKey])).toEqual([['press_problem', 'title']]);
      r.destroy();
    });

    for (const gap of [0, 1_000]) {
      it(`never saves the text on the record that took the place, ${gap} ms later`, async () => {
        const Record = (id: string, value: string) =>
          node('f', 'field', { value }, {
            name: 'Name',
            on: { commit: [{ type: 'rename', payload: { id, name: null }, holes: [typedText] } as Action] },
          });
        const { r, sent, codes } = mountTree(Record('cust-A', 'Ada'));
        const box = find<HTMLInputElement>(r, 'input');
        box.focus();
        input(box, 'Ada L.');
        r.update(Record('cust-B', 'Bob'));
        await wait(gap);
        change(box);
        expect(sent).toEqual([]);
        expect(codes).toEqual(['action_swapped']);

        // The next edit is about the new record.
        r.update(Record('cust-B', 'Bob'));
        input(box, 'Bobby');
        change(box);
        expect(sent).toEqual([['rename', { id: 'cust-B', name: 'Bobby' }]]);
        r.destroy();
      });
    }
  });

  it('a submit that was absent for an empty text and comes back as another action is a swap', async () => {
    const Tree = (value: string, type: string | null) =>
      node('f', 'field', { value }, {
        name: 'Command',
        ...(type && { on: { submit: [{ type, payload: { name: null }, holes: [typedText] } as Action] } }),
      });
    const { r, sent, codes } = mountTree(Tree('a', 'send'));
    const box = find<HTMLInputElement>(r, 'input');
    box.focus();
    input(box, '');
    r.update(Tree('', null));
    await wait(100);
    input(box, 'b');
    r.update(Tree('b', 'delete_all'));
    keyDown(box, 'Enter');
    expect([sent, codes]).toEqual([[], ['action_cooldown']]);

    // The same action that comes back with the text is not a swap.
    await wait(1_000);
    input(box, '');
    r.update(Tree('', null));
    input(box, 'c');
    r.update(Tree('c', 'delete_all'));
    keyDown(box, 'Enter');
    expect(sent).toEqual([['delete_all', { name: 'c' }]]);
    r.destroy();
  });

  it('a text with a corrected letter, all in one draw, goes out at once', async () => {
    const { r, sent, redraw } = mountDocument(composer, { actions: ['send'], answerAfter: 60_000 });
    const box = find<HTMLInputElement>(r, 'input');
    box.focus();
    for (const value of ['h', 'he', 'hel', 'helo', 'hel']) {
      input(box, value);
      await wait(20);
    }
    redraw();
    await wait(3_000);
    keyDown(box, 'Enter');
    expect(sent).toEqual([{ type: 'send', payload: { text: 'hel' } }]);
    expect(box.value).toBe('');
    r.destroy();
  });

  it('an empty choice that turns into no value at all is a swap when no control explains it', () => {
    const Tree = (ids: unknown, isText: boolean) =>
      node('root', 'stack', {}, {
        children: [
          ...(isText ? [node('f', 'field', { value: '' }, { name: 'Note' })] : []),
          node('b', 'button', { label: 'Go' }, { on: { press: [{ type: 'archive', payload: { ids } } as Action] } }),
        ],
      });
    for (const isText of [false, true]) {
      const { r, sent, codes } = mountTree(Tree([], isText));
      pointerDown(byKey(r, 'b'));
      r.update(Tree(null, isText));
      pointerUp(byKey(r, 'b'));
      expect([sent, codes]).toEqual([[], ['action_swapped']]);
      r.destroy();
    }
  });

  it('a letter that the person typed and removed is not a swap', async () => {
    const nodes = {
      root: fieldAt('/local/draft', {
        submit: [{ type: 'send', payload: { text: { $bind: '/local/draft' } } }, { set: { '/local/draft': '' } }],
      }),
    };
    const { r, sent, redraw } = mountDocument(nodes, { actions: ['send'], answerAfter: 60_000 });
    const box = find<HTMLInputElement>(r, 'input');
    box.focus();
    for (const value of ['x', '']) input(box, value);
    await wait(30);
    redraw(); // The draft was missing, and now it is an empty text.
    input(box, 'ok');
    await wait(30);
    redraw();
    keyDown(box, 'Enter');
    await wait(2_000);
    expect(sent).toEqual([{ type: 'send', payload: { text: 'ok' } }]);
    r.destroy();
  });

  describe('a waiting press sends the values that the person saw at that time', () => {
    const nodes = {
      root: { type: 'stack', children: ['count', 'note', 'save'] },
      count: { ...fieldAt('/local/count'), props: { kind: 'number', value: { $bind: '/local/count', else: null } } },
      note: fieldAt('/local/note'),
      save: goButton({ type: 'save', payload: { count: { $bind: '/local/count' }, note: { $bind: '/local/note' } } }),
    };
    const box = (r: ReturnType<typeof mountDocument>['r'], key: string) =>
      find<HTMLInputElement>(r, `[data-as-key="${key}"] input`);

    for (const storesLate of [false, true]) {
      const options = { actions: ['save'], answerAfter: 300, storesLate, data: { local: { count: 7, note: 'a' } } };

      it(`and not the ones after it, host stores ${storesLate ? 'late' : 'at once'}`, async () => {
        const { r, sent } = mountDocument(nodes, options);
        input(box(r, 'note'), 'b');
        await wait(1_000); // The host shows that the action follows the note.
        input(box(r, 'count'), '');
        await wait(20);
        tap(byKey(r, 'save'));
        await wait(20);
        input(box(r, 'count'), '5');
        input(box(r, 'note'), 'c');
        await wait(3_000);
        expect(sent.map(({ payload }) => payload)).toEqual([{ count: null, note: 'b' }]);
        r.destroy();
      });
    }
  });

  it('a very long text arrives whole', async () => {
    const { r, sent } = mountDocument(composer, { actions: ['send'], answerAfter: 300 });
    const box = find<HTMLInputElement>(r, 'input');
    box.focus();
    input(box, 'x'.repeat(400_000));
    await typeText(box, 'last', 50);
    tap(byKey(r, 'go'));
    await wait(3_000);
    expect(sent).toHaveLength(1);
    expect((sent[0]!.payload as { text: string }).text).toBe(`${'x'.repeat(400_000)}last`);
    r.destroy();
  });

  it('a text is never lost when the answer takes longer than the press waits', async () => {
    const { r, sent, data, diagnostics } = mountDocument(composer, { actions: ['send'], answerAfter: 1_500 });
    const box = find<HTMLInputElement>(r, 'input');
    box.focus();
    await typeText(box, 'important', 0);
    keyDown(box, 'Enter');
    await wait(4_000);
    expect(sent).toEqual([]);
    expect([box.value, data.local]).toEqual(['important', { draft: 'important' }]);
    expect(diagnostics.map(({ code }) => code)).toEqual(['press_problem']);
    keyDown(box, 'Enter');
    expect(sent).toEqual([{ type: 'send', payload: { text: 'important' } }]);
    r.destroy();
  });
});
