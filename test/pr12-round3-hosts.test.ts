// @vitest-environment happy-dom
/**
 * A host that answers late must give the person the same screen as a host that answers at once, and
 * it must get the same actions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Json } from '../src/runtime/core.js';
import type { Action } from '../src/runtime/surface.js';
import { createDrafts } from '../src/web/drafts.js';
import { mountSurface } from '../src/web/index.js';
import {
  byKey,
  change,
  composer,
  copyOf,
  countListeners,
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
  type TestHost,
  type TestHostOptions,
} from './web-helpers.js';

const boxOf = ({ r }: TestHost, key: string) => byKey(r, key).querySelector('input')!;
const codesOf = ({ diagnostics }: TestHost) => diagnostics.map(({ code }) => code);
const payloadsOf = ({ sent }: TestHost) => sent.map(({ payload }) => payload);
/** The browser sends `change` when the person leaves a field with a new text. */
const leave = (box: HTMLInputElement) => {
  change(box);
  box.blur();
};

/** The same numbers for the same seed, so a failure comes back. */
const randomOf = (seed: number) => {
  let state = seed;
  return (limit: number): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
};

/** The resolved form of `stores`, for a tree without a document. */
const holeAt = (path: string): Action[] => [
  { set: [{ path, value: null }], holes: [{ at: '/set/0/value', from: '/value' }] },
];

const toggleAt = (path: string) => ({
  type: 'toggle',
  name: path,
  props: { on: copyOf(path, false) },
  on: { change: stores(path) },
});

beforeEach(useTestClock);
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('PR #12 round 3: late hosts', () => {
  describe('a host that needs more than a second never gets an empty text for a typed one', () => {
    for (const isEnter of [true, false]) {
      for (const pressedAt of [500, 1_200]) {
        it(`with ${isEnter ? 'Enter' : 'the button'}, ${pressedAt} ms after the text`, async () => {
          const host = mountDocument(composer, { actions: ['send'], answerAfter: 1_500, storesLate: true });
          const box = boxOf(host, 'draft');
          box.focus();
          input(box, 'hello');
          await wait(100);
          host.redraw(); // Another part of the surface is new.
          await wait(pressedAt - 100);
          if (isEnter) keyDown(box, 'Enter');
          else tap(byKey(host.r, 'go'));
          await wait(6_000);
          if (host.sent.length === 0) {
            expect(codesOf(host)).toEqual(['press_problem']);
            expect([box.value, host.data.local]).toEqual(['hello', { draft: 'hello' }]);
          } else {
            expect(payloadsOf(host)).toEqual([{ text: 'hello' }]);
            expect([box.value, host.data.local]).toEqual(['', { draft: '' }]);
          }
          host.r.destroy();
        });
      }
    }

    it('with two fields that the person fills in one after the other', async () => {
      const rename = (key: string) =>
        fieldAt(`/local/${key}`, { commit: { type: 'rename', payload: { id: key, title: copyOf(`/local/${key}`) } } });
      const nodes = { root: { type: 'stack', children: ['a', 'b'] }, a: rename('a'), b: rename('b') };
      for (const answerAfter of [1_200, 1_500]) {
        const host = mountDocument(nodes, { actions: ['rename'], answerAfter, storesLate: true });
        for (const [key, name, pause] of [['a', 'Ada', 400], ['b', 'Bob', 200]] as const) {
          boxOf(host, key).focus();
          input(boxOf(host, key), name);
          await wait(pause);
          leave(boxOf(host, key));
        }
        await wait(6_000);
        expect(payloadsOf(host)).toEqual([{ id: 'a', title: 'Ada' }, { id: 'b', title: 'Bob' }]);
        host.r.destroy();
      }
    });
  });

  describe('old answers never come back into a control', () => {
    for (const answerAfter of [100, 300, 900]) {
      it(`a text with a corrected letter, host ${answerAfter} ms`, async () => {
        for (const pause of [80, 110, 130, 160]) {
          const host = mountDocument(composer, { answerAfter, storesLate: true });
          const box = boxOf(host, 'draft');
          box.focus();
          let expected = '';
          for (const key of ['h', 'e', 'l', 'o', '<', 'l', 'o', ' ', 'y', 'o', 'u']) {
            expected = key === '<' ? expected.slice(0, -1) : expected + key;
            input(box, key === '<' ? box.value.slice(0, -1) : box.value + key);
            await wait(pause);
            expect(box.value).toBe(expected);
          }
          await wait(5_000);
          expect([box.value, host.data.local]).toEqual(['hello you', { draft: 'hello you' }]);
          host.r.destroy();
        }
      });

      it(`three messages, one right after the other, host ${answerAfter} ms`, async () => {
        const host = mountDocument(composer, { actions: ['send'], answerAfter, storesLate: true });
        const box = boxOf(host, 'draft');
        box.focus();
        for (const text of ['x', '']) {
          input(box, text);
          await wait(1_000); // The host shows that the message follows the box.
        }
        for (const text of ['hello', 'ok', 'bye']) {
          await typeText(box, text, 60);
          expect(box.value).toBe(text);
          keyDown(box, 'Enter');
          expect(box.value).toBe('');
          await wait(20);
        }
        await wait(6_000);
        expect(payloadsOf(host)).toEqual([{ text: 'hello' }, { text: 'ok' }, { text: 'bye' }]);
        expect([box.value, host.data.local]).toEqual(['', { draft: '' }]);
        host.r.destroy();
      });
    }

    it('a toggle that goes on, off and on', async () => {
      const host = mountDocument({ root: toggleAt('/local/on') }, { answerAfter: 300, storesLate: true });
      const box = find<HTMLInputElement>(host.r, 'input');
      for (const checked of [true, false, true]) {
        box.checked = checked;
        change(box);
        await wait(50);
      }
      for (let i = 0; i < 40; i++) {
        await wait(50);
        expect(box.checked).toBe(true);
      }
      expect(host.data.local).toEqual({ on: true });
      host.r.destroy();
    });
  });

  it('a commit that waited for a draw is not the newest text of its field', async () => {
    const nodes = {
      root: { type: 'stack', children: ['title', 'save'] },
      title: fieldAt('/local/title', { commit: { type: 'rename', payload: { title: copyOf('/local/title') } } }),
      save: goButton({ type: 'save', payload: { title: copyOf('/local/title') } }),
    };
    for (const answerAfter of [300, 900]) {
      for (const storesLate of [false, true]) {
        const host = mountDocument(nodes, { actions: ['rename', 'save'], answerAfter, storesLate });
        const box = boxOf(host, 'title');
        box.focus();
        input(box, 'ab');
        await wait(50);
        leave(box);
        await wait(100);
        box.focus();
        input(box, 'abc');
        await wait(answerAfter + 400);
        byKey(host.r, 'save').click(); // A screen reader presses it and leaves the focus in the field.
        await wait(4_000);
        expect(payloadsOf(host)).toEqual([{ title: 'ab' }, { title: 'abc' }]);
        expect([box.value, host.data.local]).toEqual(['abc', { title: 'abc' }]);
        host.r.destroy();
      }
    }
  });

  describe('each press goes out while the host is still busy with a text', () => {
    for (const answerAfter of [100, 300, 900]) {
      it(`three times the same button, host ${answerAfter} ms`, async () => {
        const nodes = {
          root: { type: 'stack', children: ['note', 'milk'] },
          note: fieldAt('/local/note'),
          milk: goButton({ type: 'add', payload: { item: 'milk' } }),
        };
        const host = mountDocument(nodes, { actions: ['add'], answerAfter });
        input(boxOf(host, 'note'), 'x');
        for (let i = 0; i < 3; i++) {
          tap(byKey(host.r, 'milk'));
          await wait(90);
        }
        await wait(4_000);
        expect(payloadsOf(host)).toEqual(Array(3).fill({ item: 'milk' }));
        host.r.destroy();
      });
    }

    it('each one with the text of its own time', async () => {
      const nodes = {
        root: { type: 'stack', children: ['tag', 'add'] },
        tag: fieldAt('/local/tag'),
        add: goButton({ type: 'add', payload: { tag: copyOf('/local/tag') } }),
      };
      for (const answerAfter of [100, 300]) {
        const host = mountDocument(nodes, { actions: ['add'], answerAfter });
        for (const tag of ['red', 'blue']) {
          input(boxOf(host, 'tag'), tag);
          tap(byKey(host.r, 'add'));
          await wait(80);
        }
        await wait(4_000);
        expect(payloadsOf(host)).toEqual([{ tag: 'red' }, { tag: 'blue' }]);
        host.r.destroy();
      }
    });
  });

  it('a submit with its own text also waits for the other texts that it sends', async () => {
    const nodes = {
      root: { type: 'stack', children: ['subject', 'body'] },
      subject: fieldAt('/local/subject'),
      body: fieldAt('/local/body', {
        submit: [
          { type: 'mail', payload: { subject: copyOf('/local/subject'), body: { $event: '/value' } } },
          { set: { '/local/subject': '', '/local/body': '' } },
        ],
      }),
    };
    for (const [answerAfter, pause] of [[300, 50], [300, 200], [900, 50], [900, 600]] as const) {
      const host = mountDocument(nodes, { actions: ['mail'], answerAfter, storesLate: true });
      input(boxOf(host, 'subject'), 'Hi');
      await wait(20);
      boxOf(host, 'body').focus();
      input(boxOf(host, 'body'), 'text');
      await wait(pause);
      keyDown(boxOf(host, 'body'), 'Enter');
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ subject: 'Hi', body: 'text' }]);
      expect(host.data.local).toEqual({ subject: '', body: '' });
      host.r.destroy();
    }
  });

  it('a commit reaches its own record when the next draw shows another one', async () => {
    const nodes = {
      root: {
        ...fieldAt('/local/title'),
        on: {
          change: stores('/local/title'),
          commit: { type: 'rename', payload: { id: { $bind: '/server/id' }, title: copyOf('/local/title') } },
        },
      },
    };
    for (const answerAfter of [100, 300, 900]) {
      const data = { server: { id: 'A' }, local: { title: 'Ada' } };
      const host = mountDocument(nodes, { actions: ['rename'], answerAfter, data });
      const box = find<HTMLInputElement>(host.r, 'input');
      box.focus();
      input(box, 'Ada L.');
      await wait(40);
      leave(box);
      await wait(20);
      host.data.server = { id: 'B' };
      host.data.local = { title: 'Bob' };
      host.redraw();
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ id: 'A', title: 'Ada L.' }]);
      expect(box.value).toBe('Bob');
      host.r.destroy();
    }
  });

  describe('a waiting press sends what the person saw at that time', () => {
    // This host draws each value, so the press can find out which value of the action is the copy.
    const saveOf = (path: string, other: unknown = '') => goButton({ type: 'save', payload: { v: copyOf(path, other) } });
    const options = (answerAfter: number) => ({ actions: ['save'], answerAfter, storesLate: true });

    it('of a toggle that the person changes again', async () => {
      const nodes = { root: { type: 'stack', children: ['v', 'go'] }, v: toggleAt('/local/v'), go: saveOf('/local/v', false) };
      for (const answerAfter of [100, 300, 900]) {
        const host = mountDocument(nodes, options(answerAfter));
        const box = boxOf(host, 'v');
        for (const checked of [true, false]) {
          box.checked = checked;
          change(box);
          await wait(20);
          if (checked) tap(byKey(host.r, 'go'));
          await wait(30);
        }
        await wait(4_000);
        expect(payloadsOf(host)).toEqual([{ v: true }]);
        expect([box.checked, host.data.local]).toEqual([false, { v: false }]);
        host.r.destroy();
      }
    });

    it('of a text that the person removes again', async () => {
      const nodes = { root: { type: 'stack', children: ['v', 'go'] }, v: fieldAt('/local/v'), go: saveOf('/local/v') };
      for (const answerAfter of [100, 300]) {
        const host = mountDocument(nodes, options(answerAfter));
        input(boxOf(host, 'v'), 'b');
        await wait(20);
        tap(byKey(host.r, 'go'));
        await wait(50);
        input(boxOf(host, 'v'), '');
        await wait(4_000);
        expect(payloadsOf(host)).toEqual([{ v: 'b' }]);
        host.r.destroy();
      }
    });

    it('of a list in which the person picks another row', async () => {
      const row = (key: string) => ({ type: 'text', props: { text: key } });
      const nodes = {
        root: { type: 'stack', children: ['rows', 'go'] },
        rows: {
          type: 'list',
          name: 'Rows',
          props: { selection: 'one', selected: copyOf('/local/v', []) },
          on: { select: stores('/local/v') },
          children: ['r1', 'r2'],
        },
        r1: row('r1'),
        r2: row('r2'),
        go: saveOf('/local/v', []),
      };
      const host = mountDocument(nodes, options(300));
      tap(byKey(host.r, 'r1'));
      await wait(20);
      tap(byKey(host.r, 'go'));
      await wait(50);
      tap(byKey(host.r, 'r2'));
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ v: ['r1'] }]);
      expect(host.data.local).toEqual({ v: ['r2'] });
      host.r.destroy();
    });
  });

  describe('a control that shows a default text, and an action that has no copy of it', () => {
    const old = { server: { v: 'Old', level: 10 } };
    const save = { type: 'save', payload: { v: { $bind: '/local/v' } } };

    for (const [name, other] of Object.entries({ 'from the server': { $bind: '/server/v' }, 'from the document': 'Untitled' })) {
      for (const cooldown of [0, 250]) {
        it(`commits the new text, default ${name}, wait of ${cooldown} ms`, async () => {
          const host = mountDocument(
            { root: fieldAt('/local/v', { commit: save }, other) },
            { actions: ['save'], data: old, renderer: { actionSwapCooldownMs: cooldown } },
          );
          const box = find<HTMLInputElement>(host.r, 'input');
          box.focus();
          await typeText(box, ' 2', 50);
          await wait(1_200);
          leave(box);
          expect(payloadsOf(host)).toEqual([{ v: `${name === 'from the server' ? 'Old' : 'Untitled'} 2` }]);
          expect(codesOf(host)).toEqual([]);
          host.r.destroy();
        });
      }
    }

    it('commits the new value of a slider', async () => {
      const slider = {
        type: 'slider',
        name: 'Level',
        props: { value: { $bind: '/local/v', else: { $bind: '/server/level' } }, min: 0, max: 100 },
        on: { change: stores('/local/v'), commit: save },
      };
      const host = mountDocument({ root: slider }, { actions: ['save'], data: old });
      const range = find<HTMLInputElement>(host.r, 'input');
      pointerDown(range);
      input(range, '60');
      await wait(1_000);
      change(range);
      expect(payloadsOf(host)).toEqual([{ v: 60 }]);
      host.r.destroy();
    });

    it('commits each edit when the commit also removes the draft', async () => {
      const commit = [save, { set: { '/local/v': null } }];
      const root = fieldAt('/local/v', { commit }, { $bind: '/server/v' });
      const host = mountDocument({ root }, { actions: ['save'], data: old });
      const box = find<HTMLInputElement>(host.r, 'input');
      for (const text of ['A1', 'A2', 'A3']) {
        box.focus();
        input(box, text);
        await wait(1_000);
        leave(box);
        await wait(1_000);
      }
      expect(payloadsOf(host)).toEqual([{ v: 'A1' }, { v: 'A2' }, { v: 'A3' }]);
      expect(codesOf(host)).toEqual([]);
      host.r.destroy();
    });

    it('commits an object that does not exist before the first letter', async () => {
      const commit = { type: 'save', payload: { form: { $bind: '/local/form' } } };
      const host = mountDocument(
        { root: { ...fieldAt('/local/form/name'), on: { change: { set: { '/local/form': { name: { $event: '/value' } } } }, commit } } },
        { actions: ['save'] },
      );
      const box = find<HTMLInputElement>(host.r, 'input');
      box.focus();
      await typeText(box, 'Ada', 50);
      await wait(1_000);
      leave(box);
      expect(payloadsOf(host)).toEqual([{ form: { name: 'Ada' } }]);
      host.r.destroy();
    });
  });

  describe('a number that the host holds as a text', () => {
    it.each(['10', '10.50'])('commits the first edit of %s', async (price) => {
      for (const answerAfter of [undefined, 100, 900]) {
        const p = copyOf('/local/p', { $bind: '/server/p' });
        const nodes = {
          root: { type: 'stack', children: ['field', 'slider'] },
          field: {
            type: 'field', name: 'Price', props: { kind: 'number', value: p },
            on: { change: stores('/local/p'), commit: { type: 'price', payload: { p } } },
          },
          slider: {
            type: 'slider', name: 'Level', props: { value: { $bind: '/local/v', else: { $bind: '/server/p' } }, min: 0, max: 100 },
            on: { change: stores('/local/v'), commit: { type: 'level', payload: { v: { $bind: '/local/v', else: { $bind: '/server/p' } } } } },
          },
        };
        const host = mountDocument(nodes, { actions: ['price', 'level'], answerAfter, storesLate: true, data: { server: { p: price } } });
        for (const key of ['field', 'slider']) {
          const box = boxOf(host, key);
          box.focus();
          input(box, '11');
          await wait(1_500);
          leave(box);
          await wait(1_500);
        }
        expect(payloadsOf(host)).toEqual([{ p: 11 }, { v: 11 }]);
        expect(codesOf(host)).toEqual([]);
        host.r.destroy();
      }
    });
  });

  describe('a commit writes its text only in its own place', () => {
    const nameOf = (other: unknown) => ({ value: { $bind: '/local/t', else: other } });
    const rename = {
      root: {
        type: 'field', name: 'Name', props: nameOf({ $bind: '/server/name' }),
        on: {
          change: stores('/local/t'),
          commit: { type: 'rename', payload: { from: { $bind: '/server/name' }, to: { $bind: '/local/t' } } },
        },
      },
    };
    const rate = {
      root: {
        type: 'slider', name: 'Rating', props: { value: { $bind: '/local/v', else: { $bind: '/server/v' } }, min: 1, max: 5 },
        on: { change: stores('/local/v'), commit: { type: 'rate', payload: { id: 3, v: { $bind: '/local/v' } } } },
      },
    };
    const data = { server: { name: 'Ada', v: 3 } };

    it.each([900, 1_100, 1_500])('also with a host that needs %i ms', async (answerAfter) => {
      const options = { actions: ['rename', 'rate'], answerAfter, storesLate: true, data };
      for (const [nodes, value, expected] of [[rename, 'Bob', { from: 'Ada', to: 'Bob' }], [rate, '5', { id: 3, v: 5 }]] as const) {
        const host = mountDocument(nodes, options);
        const box = find<HTMLInputElement>(host.r, 'input');
        box.focus();
        input(box, value);
        await wait(50);
        leave(box);
        await wait(5_000);
        expect(payloadsOf(host)).toEqual([expected]);
        host.r.destroy();
      }
    });

    it('after the person emptied the field first', async () => {
      const host = mountDocument(rename, { actions: ['rename'], answerAfter: 900, storesLate: true, data });
      const box = find<HTMLInputElement>(host.r, 'input');
      box.focus();
      input(box, '');
      await wait(100);
      await typeText(box, 'Bob', 100);
      leave(box);
      await wait(5_000);
      expect(payloadsOf(host)).toEqual([{ from: 'Ada', to: 'Bob' }]);
      host.r.destroy();
    });

    it('and it is reported when the surface ends before anybody can know that place', async () => {
      for (const [nodes, value] of [[rename, 'Bob'], [rate, '5']] as const) {
        const host = mountDocument(nodes, { actions: ['rename', 'rate'], answerAfter: 300, storesLate: true, data });
        const box = find<HTMLInputElement>(host.r, 'input');
        input(box, value);
        leave(box);
        await wait(20);
        host.r.destroy();
        expect([payloadsOf(host), codesOf(host)]).toEqual([[], ['press_problem']]);
      }
    });

    it('and a slow host does not hold up the presses after it', async () => {
      const nodes = { root: { type: 'stack', children: ['name', 'ping'] }, name: rename.root, ping: goButton({ type: 'ping', payload: { n: 1 } }) };
      const host = mountDocument(nodes, { actions: ['rename', 'ping'], answerAfter: 4_000, storesLate: true, data });
      const box = boxOf(host, 'name');
      box.focus();
      input(box, 'Bob');
      leave(box);
      await wait(2_000);
      tap(byKey(host.r, 'ping'));
      await wait(1_100);
      expect(payloadsOf(host)).toEqual([{ n: 1 }]);
      await wait(3_000);
      expect(payloadsOf(host)).toEqual([{ n: 1 }, { from: 'Ada', to: 'Bob' }]);
      host.r.destroy();
    });
  });

  describe('the host changes its own data before the answer to the person', () => {
    const selected = { $bind: '/local/sel', else: { $bind: '/server/sel' } };
    const picks = {
      root: { type: 'stack', children: ['rows', 'del'] },
      rows: {
        type: 'list', name: 'Rows', props: { selection: 'one', selected },
        on: { select: stores('/local/sel') }, children: ['r1', 'r2', 'r9'],
      },
      ...Object.fromEntries(['r1', 'r2', 'r9'].map((key) => [key, { type: 'text', props: { text: key } }])),
      del: goButton({ type: 'del', payload: { id: selected } }),
    };

    it.each([100, 300, 900])('a press never sends a row that the person did not pick, host %i ms', async (answerAfter) => {
      for (const isHeld of [true, false]) {
        const host = mountDocument(picks, { actions: ['del'], answerAfter, storesLate: true, data: { server: { sel: ['r1'] } } });
        const rowOf = (key: string) => byKey(host.r, key).getAttribute('aria-selected');
        tap(byKey(host.r, 'r2'));
        await wait(50);
        if (isHeld) pointerDown(byKey(host.r, 'del'));
        await wait(30);
        host.data.server = { sel: ['r9'] };
        host.redraw();
        expect([rowOf('r2'), rowOf('r9')]).toEqual(['true', 'false']);
        await wait(20);
        if (isHeld) pointerUp(byKey(host.r, 'del'));
        else tap(byKey(host.r, 'del'));
        await wait(4_000);
        expect(payloadsOf(host)).toEqual([{ id: ['r2'] }]);
        host.r.destroy();
      }
    });

    it('a press on a pick that the host never shows is reported and sends no other row', async () => {
      for (const drawsOther of [true, false]) {
        const host = mountDocument(picks, { actions: ['del'], answerAfter: 60_000, storesLate: true, data: { server: { sel: ['r1'] } } });
        tap(byKey(host.r, 'r2'));
        tap(byKey(host.r, 'del'));
        await wait(100);
        if (drawsOther) host.redraw();
        await wait(3_000);
        expect([payloadsOf(host), codesOf(host)]).toEqual([[], ['press_problem']]);
        host.r.destroy();
      }
    });

    it.each([300, 900])('a pasted text stays in its field, host %i ms', async (answerAfter) => {
      const value = { $bind: '/local/t', else: { $bind: '/server/t' } };
      const nodes = {
        root: { type: 'stack', children: ['t', 'save'] },
        t: { type: 'field', name: 'T', props: { value }, on: { change: stores('/local/t') } },
        save: goButton({ type: 'save', payload: { t: value } }),
      };
      const host = mountDocument(nodes, { actions: ['save'], answerAfter, storesLate: true, data: { server: { t: 'Old' } } });
      const box = boxOf(host, 't');
      box.focus();
      input(box, 'New');
      await wait(30);
      pointerDown(byKey(host.r, 'save'));
      await wait(20);
      host.data.server = { t: 'Other' };
      host.redraw();
      expect(box.value).toBe('New');
      pointerUp(byKey(host.r, 'save'));
      await wait(2_000);
      expect(payloadsOf(host)).toEqual([{ t: 'New' }]);
      input(box, `${box.value}!`);
      await wait(2_000);
      expect([box.value, host.data.local]).toEqual(['New!', { t: 'New!' }]);
      host.r.destroy();
    });

    it('a text that the host never shows gives way to the new one of the host after a second', async () => {
      const value = { $bind: '/local/t', else: { $bind: '/server/t' } };
      const nodes = { root: { type: 'field', name: 'T', props: { value }, on: { change: stores('/local/t') } } };
      const host = mountDocument(nodes, { answerAfter: 60_000, storesLate: true, data: { server: { t: 'Old' } } });
      const box = find<HTMLInputElement>(host.r, 'input');
      box.focus();
      input(box, 'New');
      await wait(100);
      host.data.server = { t: 'Cut' };
      host.redraw();
      await wait(800);
      expect(box.value).toBe('New');
      await wait(300);
      expect(box.value).toBe('Cut');
      host.r.destroy();
    });

    it.each([
      [' abc ', 'ABC'], ['0812345678', '081-234-5678'], ['10', '10.00'], ['1000', '1,000'], ['Cafe\u0301', 'caf\u00e9'],
    ])('but the same text in the form of the host is the answer at once: %j and %j', async (typed, stored) => {
      const Field = (value: string) => node('t', 'field', { value }, { name: 'T', on: { change: [{ type: 'set' } as Action] } });
      const r = mountSurface(document.body, Field(''), { surfaceId: 's' });
      const box = find<HTMLInputElement>(r, 'input');
      box.focus();
      input(box, typed);
      await wait(200);
      r.update(Field(stored));
      expect(box.value).toBe(stored);
      r.destroy();
    });
  });

  it('the id of another row is no other form of the picked one, and a list has no fixed order', async () => {
    const List = (selected: string[]) =>
      node('root', 'stack', {}, {
        children: [
          node('rows', 'list', { selection: 'many', selected }, {
            name: 'Rows',
            on: { select: holeAt('/local/sel') },
            children: ['r-1', 'r1', 'x'].map((key) => node(key, 'text', { text: key })),
          }),
          node('del', 'button', { label: 'Delete' }, { on: { press: [{ type: 'del', payload: { ids: selected } } as Action] } }),
        ],
      });
    const sent: unknown[] = [];
    const r = mountSurface(document.body, List([]), { surfaceId: 's', onAction: ({ payload }) => sent.push(payload) });
    tap(byKey(r, 'r-1'));
    await wait(50);
    r.update(List(['r1'])); // The host changes the selection itself before its answer.
    tap(byKey(r, 'del'));
    await wait(2_000);
    expect(sent).toEqual([]);

    r.update(List([]));
    await wait(2_000);
    tap(byKey(r, 'x'));
    tap(byKey(r, 'r1'));
    await wait(50);
    r.update(List(['r1', 'x']));
    tap(byKey(r, 'del'));
    expect(sent).toEqual([{ ids: ['r1', 'x'] }]);
    r.destroy();
  });

  describe('two toggles that change together by chance', () => {
    const nodes = {
      root: { type: 'stack', children: ['dark', 'publish'] },
      dark: toggleAt('/local/dark'),
      publish: goButton({ type: 'publish', payload: { public: { $bind: '/server/public' } } }),
    };
    const flip = (host: TestHost, checked: boolean) => {
      boxOf(host, 'dark').checked = checked;
      change(boxOf(host, 'dark'));
    };

    it.each([300, 900])('are not one value, host %i ms', async (answerAfter) => {
      const options = { actions: ['publish'], answerAfter, data: { local: { dark: true }, server: { public: true } } };
      const host = mountDocument(nodes, options);
      flip(host, false);
      await wait(50);
      host.data.server = { public: false };
      await wait(5_000);
      flip(host, true);
      await wait(100);
      tap(byKey(host.r, 'publish'));
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ public: false }]);
      host.r.destroy();
    });

    it('and a press that is held during this change sends nothing', async () => {
      const options = { actions: ['publish'], answerAfter: 300, data: { local: { dark: false }, server: { public: false } } };
      const host = mountDocument(nodes, options);
      flip(host, true);
      await wait(100);
      pointerDown(byKey(host.r, 'publish'));
      host.data.server = { public: true };
      await wait(300);
      pointerUp(byKey(host.r, 'publish'));
      await wait(2_000);
      expect([payloadsOf(host), codesOf(host)]).toEqual([[], ['action_swapped']]);
      host.r.destroy();
    });
  });

  it('a choice that also sends and empties a note never sends an old note', async () => {
    const forward = (value: string) => [
      { type: 'done', payload: { on: { $event: value }, note: copyOf('/local/note') } },
      { set: { '/local/note': '' } },
    ];
    const nodes = {
      root: { type: 'stack', children: ['note', 'done', 'rows'] },
      note: fieldAt('/local/note'),
      done: { type: 'toggle', name: 'Done', props: { on: false }, on: { change: forward('/value') } },
      rows: { type: 'list', name: 'Rows', props: { selection: 'one', selected: [] }, on: { select: forward('/value/0') }, children: ['r1'] },
      r1: { type: 'text', props: { text: 'r1' } },
    };
    for (const key of ['done', 'rows']) {
      for (const answerAfter of [300, 900]) {
        for (const storesLate of [true, false]) {
          const host = mountDocument(nodes, { actions: ['done'], answerAfter, storesLate });
          const choose = () => {
            if (key === 'rows') return tap(byKey(host.r, 'r1'));
            boxOf(host, 'done').checked = true;
            change(boxOf(host, 'done'));
          };
          input(boxOf(host, 'note'), 'hello');
          await wait(100);
          choose();
          expect([payloadsOf(host), codesOf(host), boxOf(host, 'note').value]).toEqual([[], ['press_problem'], 'hello']);
          expect(boxOf(host, 'done').checked).toBe(false);
          await wait(2_000);
          choose();
          expect(payloadsOf(host)).toEqual([{ on: key === 'rows' ? 'r1' : true, note: 'hello' }]);
          expect(boxOf(host, 'note').value).toBe('');
          host.r.destroy();
        }
      }
    }
  });

  it('an edit belongs to the record that was on the screen when it started', async () => {
    const nodes = {
      root: { type: 'stack', children: ['rows', 'title'] },
      rows: {
        type: 'list', name: 'Rows', props: { selection: 'one', selected: copyOf('/local/sel', []) },
        on: { select: stores('/local/sel') }, children: ['r1', 'r2'],
      },
      r1: { type: 'text', props: { text: 'r1' } },
      r2: { type: 'text', props: { text: 'r2' } },
      title: {
        type: 'field', name: 'Title', props: { value: { $bind: '/local/t', else: { $bind: '/server/t' } } },
        on: { change: stores('/local/t'), commit: { type: 'rename', payload: { id: { $bind: '/local/sel' }, t: { $event: '/value' } } } },
      },
    };
    for (const answerAfter of [300, 900]) {
      const host = mountDocument(nodes, { actions: ['rename'], answerAfter, storesLate: true, data: { server: { t: 'title 1' } } });
      const box = boxOf(host, 'title');
      tap(byKey(host.r, 'r1'));
      await wait(2_000);
      tap(byKey(host.r, 'r2'));
      setTimeout(() => {
        host.data.server = { t: 'title 2' };
      }, answerAfter - 10);
      await wait(50);
      box.focus();
      input(box, 'title 1x');
      await wait(100);
      leave(box);
      await wait(5_000);
      expect(payloadsOf(host)).toEqual([{ id: ['r1'], t: 'title 1x' }]);
      host.r.destroy();
    }
  });

  it('the place of the own value of an event is no old value of another control', async () => {
    const command = (type: string, path: string) => ({
      type: 'toggle', name: type, props: { on: copyOf(path, false) },
      on: { change: [{ type, payload: { on: { $event: '/value' } } }, stores(path)] },
    });
    const host = mountDocument(
      { root: { type: 'stack', children: ['sound', 'mail'] }, sound: command('sound', '/local/on'), mail: command('mail', '/local/mail') },
      { actions: ['sound', 'mail'], answerAfter: 60_000 },
    );
    boxOf(host, 'sound').click();
    await wait(50);
    boxOf(host, 'sound').click();
    const sound = [true, false].map((on) => ({ type: 'sound', payload: { on } }));
    expect(host.sent).toEqual(sound);
    boxOf(host, 'sound').click();
    boxOf(host, 'mail').click();
    await wait(1_050);
    expect(host.sent).toEqual([...sound, sound[0], { type: 'mail', payload: { on: true } }]);
    expect(codesOf(host)).toEqual([]);
    host.r.destroy();
  });

  it('a commit takes the last text of the other fields of its form', async () => {
    const payload = { name: copyOf('/local/name'), mail: { $event: '/value' } };
    const nodes = {
      root: { type: 'stack', children: ['name', 'mail'] },
      name: fieldAt('/local/name'),
      mail: fieldAt('/local/mail', { commit: { type: 'save', payload } }),
    };
    for (const answerAfter of [100, 300, 900]) {
      const host = mountDocument(nodes, { actions: ['save'], answerAfter, storesLate: true });
      for (const [key, text] of [['name', 'Bob'], ['mail', 'b@x.y']] as const) {
        boxOf(host, key).focus();
        await typeText(boxOf(host, key), text, 40);
        leave(boxOf(host, key));
      }
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ name: 'Bob', mail: 'b@x.y' }]);
      host.r.destroy();
    }
  });

  describe('two controls that get the same value in one draw', () => {
    const flip = (host: TestHost, key: string) => {
      boxOf(host, key).checked = !boxOf(host, key).checked;
      change(boxOf(host, key));
    };
    const rowOf = (i: number) => ({ $bind: `/local/t${i}`, else: { $bind: `/rows/${i}/q` } });
    const save = (payload: unknown) => goButton({ type: 'save', payload });
    const form = (...keys: string[]) => ({
      root: { type: 'stack', children: [...keys, 'save'] },
      save: save(Object.fromEntries(keys.map((key) => [key, { $bind: `/local/${key}` }]))),
    });

    it.each([300, 900])('do not hold up the press on it, host %i ms', async (answerAfter) => {
      const cell = (i: number) => ({ type: 'field', name: `Row ${i}`, props: { value: rowOf(i) }, on: { change: stores(`/local/t${i}`) } });
      const nodes = {
        root: { type: 'stack', children: ['f0', 's0', 'f1', 's1'] },
        f0: cell(0), s0: save({ id: 0, q: rowOf(0) }), f1: cell(1), s1: save({ id: 1, q: rowOf(1) }),
      };
      const host = mountDocument(nodes, { actions: ['save'], answerAfter, data: { rows: [{ q: '10' }, { q: '10' }] } });
      for (const i of [0, 1]) {
        input(boxOf(host, `f${i}`), '12');
        await wait(60);
        leave(boxOf(host, `f${i}`));
        await wait(60);
        tap(byKey(host.r, `s${i}`));
        await wait(60);
      }
      await wait(answerAfter);
      expect(payloadsOf(host)).toEqual([{ id: 0, q: '12' }, { id: 1, q: '12' }]);
      expect(host.diagnostics).toEqual([]);
      host.r.destroy();
    });

    it.each([
      ['two fields', { ...form('a', 'b'), a: fieldAt('/local/a'), b: fieldAt('/local/b') }, 'pw'],
      ['two toggles', { ...form('a', 'b'), a: toggleAt('/local/a'), b: toggleAt('/local/b') }, true],
      [
        'two fields that never show their text',
        {
          ...form('a', 'b'),
          a: { type: 'field', name: 'A', props: {}, on: { change: stores('/local/a') } },
          b: { type: 'field', name: 'B', props: {}, on: { change: stores('/local/b') } },
        },
        'pw',
      ],
    ])('of %s in a form', async (_, nodes, value) => {
      const host = mountDocument(nodes, { actions: ['save'], answerAfter: 300 });
      for (const key of ['a', 'b']) {
        if (typeof value === 'string') input(boxOf(host, key), value);
        else flip(host, key);
        await wait(60);
      }
      tap(byKey(host.r, 'save'));
      await wait(320);
      expect(payloadsOf(host)).toEqual([{ a: value, b: value }]);
      host.r.destroy();
    });
  });

  describe('a host that needs more than a second for the first answer', () => {
    const both = { mail: copyOf('/local/mail'), pass: copyOf('/local/pass') };
    const register = {
      root: { type: 'stack', children: ['mail', 'pass', 'save'] },
      mail: fieldAt('/local/mail'),
      pass: fieldAt('/local/pass'),
      save: goButton({ type: 'save', payload: both }),
    };

    it.each([
      ['fields that were empty', register, { mail: 'a@b', pass: 'pw' }],
      ['a toggle', { root: { type: 'stack', children: ['on', 'save'] }, on: toggleAt('/local/on'), save: goButton({ type: 'save', payload: { on: copyOf('/local/on', false) } }) }, { on: true }],
      ['an action that is only this value', { root: { type: 'stack', children: ['mail', 'save'] }, mail: fieldAt('/local/mail'), save: goButton({ type: 'save', payload: copyOf('/local/mail') }) }, 'a@b'],
    ])('never gets the old value of %s', async (_, nodes, expected) => {
      for (const storesLate of [true, false]) {
        const host = mountDocument(nodes, { actions: ['save'], answerAfter: 1_500, storesLate });
        for (const [key, value] of Object.entries(typeof expected === 'string' ? { mail: expected } : expected)) {
          if (typeof value === 'string') input(boxOf(host, key), value);
          else boxOf(host, key).click();
        }
        await wait(100);
        tap(byKey(host.r, 'save'));
        await wait(3_000);
        expect([payloadsOf(host), codesOf(host)]).toEqual([[], ['press_problem']]);
        tap(byKey(host.r, 'save'));
        expect(payloadsOf(host)).toEqual([expected]);
        host.r.destroy();
      }
    });

    it('gets the new value of a toggle at once after it moved together with the action one time', async () => {
      const nodes = {
        root: { type: 'stack', children: ['on', 'save'] },
        on: toggleAt('/local/on'),
        save: goButton({ type: 'save', payload: { on: copyOf('/local/on', false) } }),
      };
      const host = mountDocument(nodes, { actions: ['save'], answerAfter: 1_500 });
      boxOf(host, 'on').click();
      await wait(4_000);
      boxOf(host, 'on').click();
      await wait(100);
      tap(byKey(host.r, 'save'));
      expect(payloadsOf(host)).toEqual([{ on: false }]);
      host.r.destroy();
    });

    it.each([true, false])('gets a press that has nothing to do with the open value, other draws %s', async (isBusy) => {
      const nodes = {
        root: { type: 'stack', children: ['alarm', 'q', 'close', 'open', 'clock'] },
        alarm: toggleAt('/local/alarm'),
        q: fieldAt('/local/q'),
        close: goButton({ type: 'close', payload: { id: 7, force: false } }),
        open: goButton({ type: 'open', payload: { id: 'r1', preview: false, note: '' } }),
        clock: { type: 'text', props: { text: { $bind: '/clock' } } },
      };
      const host = mountDocument(nodes, { actions: ['close', 'open'], answerAfter: 1_500, storesLate: true, data: { clock: '0' } });
      for (let at = 100; isBusy && at < 3_000; at += 100) setTimeout(host.redraw, at);
      boxOf(host, 'alarm').click();
      await wait(250);
      tap(byKey(host.r, 'close'));
      boxOf(host, 'q').focus();
      input(boxOf(host, 'q'), 'ab');
      await wait(100);
      leave(boxOf(host, 'q'));
      tap(byKey(host.r, 'open'));
      await wait(1_050);
      expect(payloadsOf(host)).toEqual([{ id: 7, force: false }, { id: 'r1', preview: false, note: '' }]);
      expect(codesOf(host)).toEqual([]);
      host.r.destroy();
    });
  });

  it('a command without a value goes out at once each time', () => {
    const flip = { change: [{ type: 'flip', payload: { id: 7 } }, stores('/local/on')] };
    const host = mountDocument({ root: { ...toggleAt('/local/on'), on: flip } }, { actions: ['flip'], answerAfter: 900 });
    for (let i = 0; i < 3; i++) boxOf(host, 'root').click();
    expect(payloadsOf(host)).toEqual([{ id: 7 }, { id: 7 }, { id: 7 }]);
    host.r.destroy();
  });

  it('a copy of one text is no old value of another one with the same text', async () => {
    const host = mountDocument(
      {
        root: { type: 'stack', children: ['a', 'b', 'go'] },
        a: fieldAt('/local/a', {}, 'x'), b: fieldAt('/local/b', {}, 'x'),
        go: goButton({ type: 'save', payload: { first: copyOf('/local/a', 'x') } }),
      },
      { actions: ['save'], answerAfter: 1_500, storesLate: true },
    );
    for (const text of ['y', 'x']) {
      input(boxOf(host, 'a'), text);
      await wait(4_000);
    }
    input(boxOf(host, 'b'), 'z');
    await wait(100);
    tap(byKey(host.r, 'go'));
    await wait(1_050);
    expect([payloadsOf(host), codesOf(host)]).toEqual([[{ first: 'x' }], []]);
    host.r.destroy();
  });

  it('a value that moved together with a toggle one time never goes out as it was', async () => {
    const host = mountDocument(
      { root: { type: 'stack', children: ['on', 'go'] }, on: toggleAt('/local/on'), go: goButton({ type: 'save', payload: { flag: copyOf('/local/on', false) } }) },
      { actions: ['save'], answerAfter: 1_500, storesLate: true },
    );
    boxOf(host, 'on').click();
    await wait(4_000);
    boxOf(host, 'on').click();
    await wait(100);
    tap(byKey(host.r, 'go'));
    await wait(1_200);
    expect([payloadsOf(host), codesOf(host)]).toEqual([[], ['press_problem']]);
    host.r.destroy();
  });

  it('the host goes past a value only with a later one of the local state that it heard after it', () => {
    const drafts = createDrafts(() => {});
    const draw = (values: Record<string, Json>) => {
      drafts.start();
      for (const [key, value] of Object.entries(values)) {
        const place = key === 'server' ? null : { path: `/local/${key}`, from: ['value'] };
        drafts.see(key, { value, raw: value, isMissing: false, place, isSaving: false, isText: true });
      }
      drafts.settle(new Set(Object.keys(values)));
    };
    const give = (key: string, value: Json, isHeld = false) => {
      vi.advanceTimersByTime(10);
      drafts.give({ key, isValue: true, isHeld, value, back: [] });
    };
    const isPassed = () => drafts.isPassed(drafts.get('a')!, '"A');
    draw({ a: '', b: '', server: '' });
    give('a', 'A', true);
    give('b', 'B');
    vi.advanceTimersByTime(10);
    drafts.release('a', 'A');
    draw({ a: '', b: 'B', server: '' });
    expect(isPassed()).toBe(false);
    give('server', 'C');
    draw({ a: '', b: 'B', server: 'C' });
    expect(isPassed()).toBe(false);
    give('b', 'B2');
    draw({ a: '', b: 'B2', server: 'C' });
    expect(isPassed()).toBe(true);
    drafts.destroy();
  });

  it('the host goes past a choice, but not past a text, when it shows the old one for a second', async () => {
    for (const [wasText, isText] of [[false, false], [true, true], [true, false]] as const) {
      const drafts = createDrafts(() => {});
      const draw = (kind: boolean) => {
        drafts.start();
        drafts.see('a', { value: 'x', raw: 'x', isMissing: false, place: { path: '/local/a', from: ['value'] }, isSaving: false, isText: kind });
        drafts.settle(new Set(['a']));
      };
      draw(wasText);
      drafts.give({ key: 'a', isValue: true, value: 'y', back: [] });
      const isPassed = () => drafts.isPassed(drafts.get('a')!, '"y');
      const seen = [isPassed()];
      for (const pause of [500, 600]) {
        await wait(pause);
        draw(isText);
        seen.push(isPassed());
      }
      drafts.end('a');
      expect([isText, ...seen, isPassed()]).toEqual([isText, false, false, !isText, !isText]);
      drafts.destroy();
    }
  });

  describe('a commit of a whole record', () => {
    const record = {
      id: 'r1',
      title: copyOf('/local/title', 'T'),
      note: copyOf('/local/note', 'N'),
      kind: copyOf('/local/kind', 'bug'),
      on: copyOf('/local/on', false),
    };
    const saves = { commit: { type: 'save', payload: record } };
    const nodes = {
      root: { type: 'stack', children: ['title', 'note', 'kind', 'on'] },
      title: fieldAt('/local/title', saves, 'T'),
      note: fieldAt('/local/note', saves, 'N'),
      kind: {
        type: 'select', name: 'Kind',
        props: { value: [copyOf('/local/kind', 'bug')], options: [{ id: 'bug', label: 'Bug' }, { id: 'task', label: 'Task' }], view: 'menu' },
        on: { change: stores('/local/kind', '/value/0') },
      },
      on: {
        type: 'toggle', name: 'On', props: { on: copyOf('/local/on', false) },
        on: { change: [stores('/local/on'), { type: 'save', payload: { ...record, on: { $event: '/value' } } }] },
      },
    };
    const first = { id: 'r1', title: 'T', note: 'N', kind: 'bug', on: false };
    const edit = async (host: TestHost, key: string, text: string) => {
      boxOf(host, key).focus();
      input(boxOf(host, key), text);
      await wait(100);
      leave(boxOf(host, key));
      await wait(100);
    };
    const pick = (host: TestHost, id: string) => {
      const select = find<HTMLSelectElement>(host.r, 'select');
      select.value = id;
      change(select);
    };

    /** Use each control one time, so the host shows which values of the messages are copies. */
    const showCopies = async (host: TestHost) => {
      await edit(host, 'title', 'T0');
      await edit(host, 'note', 'N0');
      pick(host, 'task');
      await wait(4_000);
      host.sent.length = 0;
    };
    const shown = { ...first, title: 'T0', note: 'N0', kind: 'task' };

    it.each([true, false])('never takes an older value of another control back, host stores late %s', async (storesLate) => {
      const host = mountDocument(nodes, { actions: ['save'], answerAfter: 1_500, storesLate });
      await edit(host, 'title', 'T1');
      await wait(4_000);
      await edit(host, 'note', 'N1');
      pick(host, 'task');
      await wait(4_000);
      host.sent.length = 0;

      await edit(host, 'title', 'T2');
      await edit(host, 'note', 'N2');
      const now = { id: 'r1', title: 'T2', note: 'N1', kind: 'task', on: false };
      expect(payloadsOf(host)).toEqual([now, { ...now, note: 'N2' }]);

      // The id of a choice can be another record. So only the host tells what the commit holds.
      await wait(4_000);
      pick(host, 'bug');
      await edit(host, 'title', 'T3');
      expect(host.sent.length).toBe(2);
      await wait(4_000);
      expect(payloadsOf(host).slice(2)).toEqual([{ ...now, title: 'T3', note: 'N2', kind: 'bug' }]);
      expect(codesOf(host)).toEqual([]);
      host.r.destroy();
    });

    it('waits for the first answer about the other controls', async () => {
      for (const isBusy of [true, false]) {
        const host = mountDocument(nodes, { actions: ['save'], answerAfter: 1_500, storesLate: true });
        for (let at = 100; isBusy && at < 900; at += 100) setTimeout(host.redraw, at);
        input(boxOf(host, 'title'), 'T1');
        await edit(host, 'note', 'N1');
        await wait(4_000);
        expect([payloadsOf(host), codesOf(host)]).toEqual([[{ ...first, title: 'T1', note: 'N1' }], []]);
        host.r.destroy();
      }
    });

    it('goes out with each text that has a name when the surface ends first', async () => {
      const host = mountDocument(nodes, { actions: ['save'], answerAfter: 1_500 });
      input(boxOf(host, 'title'), 'T1');
      await edit(host, 'note', 'N1');
      host.r.destroy();
      expect([payloadsOf(host), codesOf(host)]).toEqual([[{ ...first, title: 'T1', note: 'N1' }], []]);
    });

    it('is reported when it still holds an older text that has no certain place', async () => {
      const commit = { type: 'save', payload: { note: { $event: '/value' }, about: copyOf('/local/title', 'T') } };
      const host = mountDocument({ ...nodes, note: fieldAt('/local/note', { commit }, 'N') }, { actions: ['save'], answerAfter: 1_500 });
      input(boxOf(host, 'title'), 'T1');
      await edit(host, 'note', 'N1');
      host.r.destroy();
      expect([payloadsOf(host), codesOf(host)]).toEqual([[{ note: 'N1', about: 'T' }], ['press_problem']]);
    });

    it('never goes out after a newer edit, so it takes no newer text back', async () => {
      // The names tell nothing here, so only a draw can show the place of the title.
      const [t, n] = [copyOf('/local/title', 'T'), copyOf('/local/note', 'N')];
      const other = {
        root: { type: 'stack', children: ['title', 'note', 'ping'] },
        title: fieldAt('/local/title', { commit: { type: 'save', payload: { t, n } } }, 'T'),
        note: fieldAt('/local/note', { commit: { type: 'save', payload: { n } } }, 'N'),
        ping: goButton({ type: 'ping' }),
      };
      const host = mountDocument(other, { actions: ['save', 'ping'], answerAfter: 4_000, storesLate: true });
      await edit(host, 'note', 'N1');
      await wait(10_000);
      host.sent.length = 0;
      await edit(host, 'title', 'T1');
      await wait(2_000);
      await edit(host, 'note', 'N2');
      tap(byKey(host.r, 'ping'));
      await wait(1_050);
      expect(host.sent.map(({ type }) => type)).toEqual(['ping']);
      await wait(8_000);
      expect(payloadsOf(host).slice(1)).toEqual([{ t: 'T1', n: 'N1' }, { n: 'N2' }]);
      host.r.destroy();
    });

    it('goes out before a later press when each of its values has a certain place', async () => {
      const host = mountDocument(
        { ...nodes, root: { type: 'stack', children: ['title', 'ping'] }, ping: goButton({ type: 'ping' }) },
        { actions: ['save', 'ping'], answerAfter: 5_000 },
      );
      await edit(host, 'title', 'T1');
      await wait(1_100);
      tap(byKey(host.r, 'ping'));
      expect(host.sent.map(({ type }) => type)).toEqual(['save', 'ping']);
      expect(host.sent[0]?.payload).toEqual({ ...first, title: 'T1' });
      host.r.destroy();
    });

    it('does not empty a text that the person typed in the meantime', async () => {
      const commit = [{ type: 'save', payload: { name: copyOf('/local/title', 'T') } }, { set: { '/local/note': '' } }];
      const host = mountDocument(
        { ...nodes, title: fieldAt('/local/title', { commit }, 'T'), note: fieldAt('/local/note') },
        { actions: ['save'], answerAfter: 900, storesLate: true },
      );
      await edit(host, 'title', 'T1');
      input(boxOf(host, 'note'), 'later');
      await wait(4_000);
      expect([payloadsOf(host), boxOf(host, 'note').value]).toEqual([[{ name: 'T1' }], 'later']);
      expect(host.data.local).toEqual({ title: 'T1', note: 'later' });
      host.r.destroy();
    });

    it('stays when a press empties another text of its message', async () => {
      const payload = { t: copyOf('/local/title', 'T'), n: copyOf('/local/note', 'N') };
      const host = mountDocument(
        {
          root: { type: 'stack', children: ['title', 'note', 'clear'] },
          title: fieldAt('/local/title', { commit: { type: 'save', payload } }, 'T'),
          note: fieldAt('/local/note', {}, 'N'),
          clear: goButton({ set: { '/local/note': '' } }),
        },
        { actions: ['save'], answerAfter: 5_000, storesLate: true },
      );
      input(boxOf(host, 'note'), 'N1');
      await wait(100);
      await edit(host, 'title', 'T1');
      await wait(1_100);
      tap(byKey(host.r, 'clear'));
      await wait(1_050);
      expect(boxOf(host, 'note').value).toBe('');
      await wait(20_000);
      expect(payloadsOf(host)).toEqual([{ t: 'T1', n: 'N1' }]);
      host.r.destroy();
    });

    it('does not wait long for a control that is gone', async () => {
      const host = mountDocument(
        { ...nodes, title: { ...nodes.title, when: { value: { $bind: '/local/short', else: false }, not: true } } },
        { actions: ['save'], answerAfter: 60_000 },
      );
      input(boxOf(host, 'title'), 'T1');
      await edit(host, 'note', 'N1');
      host.data.local = { title: 'T', note: 'N1', short: true };
      host.redraw();
      expect(host.r.element.querySelectorAll('.as-field').length).toBe(1);
      await wait(1_000);
      expect(payloadsOf(host)).toEqual([{ ...first, title: 'T1', note: 'N1' }]);
      host.r.destroy();
    });

    describe('and a choice with the same message', () => {
      const saveKind = { type: 'save', payload: { ...record, kind: { $event: '/value/0' } } };
      const both = { ...nodes, kind: { ...nodes.kind, on: { change: [stores('/local/kind', '/value/0'), saveKind] } } };

      it.each([300, 900, 1_500])('goes out after the edits before it, host %i ms', async (answerAfter) => {
        for (const storesLate of [true, false]) {
          const host = mountDocument(both, { actions: ['save'], answerAfter, storesLate });
          // The host draws its old data for another reason, and the toggle stays on.
          for (let at = 250; storesLate && at < answerAfter; at += 50) setTimeout(host.redraw, at);
          await edit(host, 'title', 'T1');
          boxOf(host, 'on').click();
          await wait(answerAfter - 220);
          expect(boxOf(host, 'on').checked).toBe(true);
          await wait(4_000);
          expect(payloadsOf(host)).toEqual([{ ...first, title: 'T1' }, { ...first, title: 'T1', on: true }]);
          expect([codesOf(host), boxOf(host, 'on').checked]).toEqual([[], true]);
          host.r.destroy();
        }
      });

      it('goes out when the surface ends first', async () => {
        const host = mountDocument(both, { actions: ['save'], answerAfter: 900 });
        await edit(host, 'title', 'T1');
        boxOf(host, 'on').click();
        host.r.destroy();
        expect([payloadsOf(host), codesOf(host)]).toEqual([
          [{ ...first, title: 'T1' }, { ...first, title: 'T1', on: true }],
          [],
        ]);
      });

      it('is not taken back by an edit after it, because the host hears about it later', async () => {
        const host = mountDocument(both, { actions: ['save'], answerAfter: 900, storesLate: true });
        await edit(host, 'title', 'T1');
        pick(host, 'task');
        await wait(50);
        await edit(host, 'note', 'N1');
        await wait(4_000);
        expect([payloadsOf(host), codesOf(host)]).toEqual([
          [
            { ...first, title: 'T1' },
            { ...first, title: 'T1', kind: 'task' },
            { ...first, title: 'T1', kind: 'task', note: 'N1' },
          ],
          [],
        ]);
        host.r.destroy();
      });

      it('is not sent again when the host shows the old one for a second', async () => {
        const host = mountDocument(both, { actions: ['save'], answerAfter: 1_500, storesLate: true });
        await showCopies(host);
        pick(host, 'bug');
        await edit(host, 'title', 'T1');
        host.redraw();
        await wait(800);
        expect(payloadsOf(host)).toEqual([{ ...shown, kind: 'bug' }, { ...shown, title: 'T1' }]);
        host.r.destroy();
      });
    });

    it('of a choice also tells the value from before the choice', async () => {
      const on = copyOf('/local/on', false);
      const payload = { on: { $event: '/value' }, was: on, title: copyOf('/local/title', 'T') };
      const host = mountDocument(
        {
          ...nodes,
          root: { type: 'stack', children: ['title', 'on'] },
          title: fieldAt('/local/title', {}, 'T'),
          on: { type: 'toggle', name: 'On', props: { on }, on: { change: [stores('/local/on'), { type: 'save', payload }] } },
        },
        { actions: ['save'], answerAfter: 900 },
      );
      for (let i = 0; i < 2; i++) {
        boxOf(host, 'on').click();
        await wait(2_000);
      }
      host.sent.length = 0;
      input(boxOf(host, 'title'), 'T1');
      await wait(50);
      boxOf(host, 'on').click();
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ on: true, was: false, title: 'T1' }]);
      host.r.destroy();
    });

    it.each([true, false])('keeps a typed text that its field does not show any more, but not such a choice, known copies %s', async (isKnown) => {
      const host = mountDocument(nodes, { actions: ['save'], answerAfter: 1_500, storesLate: true });
      if (isKnown) await showCopies(host);
      host.data.local = { title: 'T0', note: 'N0', kind: 'task' };
      host.redraw();
      input(boxOf(host, 'note'), 'N1');
      await wait(100);
      pick(host, 'bug');
      await edit(host, 'title', 'T1');
      host.redraw();
      await wait(750);
      expect([boxOf(host, 'note').value, payloadsOf(host)]).toEqual(['N0', []]);
      await wait(150);
      expect([payloadsOf(host), codesOf(host)]).toEqual([[{ ...shown, title: 'T1', note: 'N1' }], []]);
      host.r.destroy();
    });

    it('takes a text that the host drew after it, and not the older one from before', async () => {
      const host = mountDocument(nodes, { actions: ['save'], answerAfter: 1_500, storesLate: true });
      await showCopies(host);
      input(boxOf(host, 'note'), 'N1');
      await wait(200);
      await edit(host, 'note', 'N12');
      host.redraw();
      // The time is over, so the field shows the old text of the host again. Then the edit waits for
      // the choice, and in the meantime the host draws both texts.
      await wait(850);
      expect(boxOf(host, 'note').value).toBe('N0');
      pick(host, 'bug');
      await edit(host, 'title', 'T1');
      await wait(4_000);
      // The host shows the old choice for a second, so that is its answer.
      const now = { ...shown, note: 'N12' };
      expect(payloadsOf(host)).toEqual([now, { ...now, title: 'T1' }]);
      host.r.destroy();
    });

    it('does not wait for a value that the host goes past', async () => {
      const level = copyOf('/local/level', 3);
      // The name `l` tells nothing about the place of the level, so only a draw can.
      const save = { type: 'save', payload: { note: copyOf('/local/note', 'N'), l: level } };
      const host = mountDocument(
        {
          root: { type: 'stack', children: ['note', 'level'] },
          note: fieldAt('/local/note', { commit: save }, 'N'),
          level: { type: 'slider', name: 'Level', props: { value: level, min: 0, max: 9 }, on: { change: stores('/local/level') } },
        },
        { actions: ['save'], answerAfter: 1_500 },
      );
      input(boxOf(host, 'level'), '6');
      await edit(host, 'note', 'N1');
      input(boxOf(host, 'level'), '3');
      await wait(2_000);
      // The host stores each value at once, so it never draws 6.
      expect([payloadsOf(host), codesOf(host)]).toEqual([[{ note: 'N1', l: 3 }], []]);
      host.r.destroy();
    });

    it.each([300, 900])('and the last one of a random person holds what the screen shows, host %i ms', async (answerAfter) => {
      // The names of the places tell nothing here.
      const [t, n, o, k] = [copyOf('/local/a', 'T'), copyOf('/local/b', 'N'), copyOf('/local/c', false), copyOf('/local/d', 'bug')];
      const save = (part: object = {}) => ({ type: 'save', payload: { t, n, o, k, ...part } });
      const options = ['bug', 'task', 'epic'].map((id) => ({ id, label: id }));
      const other = {
        root: { type: 'stack', children: ['title', 'note', 'on', 'kind', 'go'] },
        title: fieldAt('/local/a', { commit: save() }, 'T'),
        note: fieldAt('/local/b', { commit: save({ n: { $event: '/value' } }) }, 'N'),
        on: { type: 'toggle', name: 'On', props: { on: o }, on: { change: [stores('/local/c'), save({ o: { $event: '/value' } })] } },
        kind: {
          type: 'select', name: 'Kind', props: { value: [k], options, view: 'menu' },
          on: { change: [stores('/local/d', '/value/0'), save({ k: { $event: '/value/0' } })] },
        },
        go: goButton(save()),
      };
      for (let seed = 1; seed <= 15; seed++) {
        const next = randomOf(seed);
        const host = mountDocument(other, { actions: ['save'], answerAfter, storesLate: seed % 2 === 0 });
        for (let at = 100; seed % 3 === 0 && at < 9_000; at += 100) setTimeout(host.redraw, at);
        const steps: string[] = [];
        for (let i = 2 + next(6); i > 0; i--) {
          const step = ['title', 'note', 'on', 'kind', 'go'][next(5)]!;
          steps.push(step);
          if (step === 'on') boxOf(host, 'on').click();
          else if (step === 'go') tap(byKey(host.r, 'go'));
          else if (step === 'kind') pick(host, options[next(3)]!.id);
          else await edit(host, step, boxOf(host, step).value + 'abc'[next(3)]!);
          await wait(next(4) === 0 ? 1_500 + next(1_500) : 50 + next(500));
        }
        await wait(20_000);
        const screen = {
          t: boxOf(host, 'title').value,
          n: boxOf(host, 'note').value,
          o: boxOf(host, 'on').checked,
          k: find<HTMLSelectElement>(host.r, 'select').value,
        };
        const last = payloadsOf(host).at(-1) ?? { t: 'T', n: 'N', o: false, k: 'bug' };
        expect({ seed, steps, last, codes: codesOf(host) }).toEqual({ seed, steps, last: screen, codes: [] });
        host.r.destroy();
      }
    });
  });

  describe('a value that the host refuses', () => {
    const keys = ['wifi', 'bt', 'nfc'];
    const save = (part: object) => ({
      type: 'save',
      payload: { ...Object.fromEntries(keys.map((key) => [key, copyOf(`/local/${key}`, false)])), ...part },
    });
    const settings = {
      root: { type: 'stack', children: keys },
      ...Object.fromEntries(
        keys.map((key) => [
          key,
          { ...toggleAt(`/local/${key}`), on: { change: [stores(`/local/${key}`), save({ [key]: { $event: '/value' } })] } },
        ]),
      ),
    };
    const off = { wifi: false, bt: false, nfc: false };

    it.each([100, 400])('is not in the next message and holds it up for one second only, host %i ms', async (answerAfter) => {
      const host = mountDocument(settings, { actions: ['save'], answerAfter, storesLate: true, refuses: ['wifi'] });
      boxOf(host, 'wifi').click();
      await wait(80);
      boxOf(host, 'bt').click();
      await wait(920);
      const sent = [{ ...off, wifi: true }, { ...off, bt: true }];
      expect([payloadsOf(host), boxOf(host, 'wifi').checked]).toEqual([sent, false]);
      await wait(2_000);
      boxOf(host, 'nfc').click();
      sent.push({ ...off, bt: true, nfc: true });
      expect(payloadsOf(host)).toEqual(sent);
      await wait(40_000);
      expect([payloadsOf(host), codesOf(host)]).toEqual([sent, []]);
      host.r.destroy();
    });

    it('without a draw stays on the screen, so the next message holds it after one second', async () => {
      const options = { answerAfter: 100, storesLate: true, refuses: ['wifi'], drawsOnlyChanges: true };
      const host = mountDocument(settings, { actions: ['save'], ...options });
      boxOf(host, 'wifi').click();
      await wait(80);
      boxOf(host, 'bt').click();
      await wait(1_000);
      expect([payloadsOf(host)[1], boxOf(host, 'wifi').checked]).toEqual([{ ...off, wifi: true, bt: true }, true]);
      host.r.destroy();
    });

    const rowOf = (i: number) => {
      const priority = copyOf(`/local/p${i}`, 'low');
      const set = { type: 'set', payload: { id: i, from: priority, to: { $event: '/value/0' } } };
      return {
        type: 'select', name: `Row ${i}`,
        props: { value: [priority], options: ['low', 'mid', 'high'].map((id) => ({ id, label: id })), view: 'menu' },
        on: { change: [stores(`/local/p${i}`, '/value/0'), set] },
      };
    };
    const done = { type: 'set', payload: { id: 2, done: { $event: '/value' } } };
    const rows = {
      root: { type: 'stack', children: ['r0', 'r1', 'done'] },
      r0: rowOf(0), r1: rowOf(1),
      done: { ...toggleAt('/local/done'), on: { change: [stores('/local/done'), done] } },
    };
    const pickRow = (host: TestHost, i: number, id: string) => {
      const select = byKey(host.r, `r${i}`).querySelector('select')!;
      select.value = id;
      change(select);
    };

    it.each([false, true])('never holds up a message about something else, host is silent %s', async (drawsOnlyChanges) => {
      const options = { answerAfter: 100, storesLate: true, refuses: ['p0'], drawsOnlyChanges };
      const host = mountDocument(rows, { actions: ['set'], ...options });
      pickRow(host, 0, 'high');
      await wait(200);
      pickRow(host, 1, 'mid');
      const [r0, r1] = [{ id: 0, from: 'low', to: 'high' }, { id: 1, from: 'low', to: 'mid' }];
      await wait(800);
      // Nobody can tell if `from` is the refused value of the first row, but the draw of the host can.
      expect(payloadsOf(host)).toEqual(drawsOnlyChanges ? [r0] : [r0, r1]);
      await wait(1_000);
      boxOf(host, 'done').click();
      // Each new message waits up to one second while the answer to another value is open.
      if (drawsOnlyChanges) await wait(1_000);
      expect(payloadsOf(host).at(-1)).toEqual({ id: 2, done: true });
      await wait(30_000);
      expect(payloadsOf(host)).toHaveLength(3);
      expect(codesOf(host)).toEqual([]);
      host.r.destroy();
    });

    it('and that is a text gives way to the old one in a message with no certain place for it', async () => {
      const commit = { type: 'save', payload: { note: { $event: '/value' }, about: copyOf('/local/title', 'T') } };
      const host = mountDocument(
        { root: { type: 'stack', children: ['title', 'note'] }, title: fieldAt('/local/title', {}, 'T'), note: { type: 'field', name: 'Note', props: {}, on: { commit } } },
        { actions: ['save'], answerAfter: 100, storesLate: true, refuses: ['title'] },
      );
      input(boxOf(host, 'title'), 'T1');
      await wait(50);
      boxOf(host, 'note').focus();
      input(boxOf(host, 'note'), 'N1');
      leave(boxOf(host, 'note'));
      await wait(1_050);
      expect([payloadsOf(host), codesOf(host)]).toEqual([[{ note: 'N1', about: 'T' }], ['press_problem']]);
      host.r.destroy();
    });
  });

  describe('an edit that waits', () => {
    const switchOf = (key: string) => {
      const set = { type: 'set', payload: { key, on: { $event: '/value' } } };
      return { ...toggleAt(`/local/${key}`), on: { change: [stores(`/local/${key}`), set] } };
    };
    const switches = {
      root: { type: 'stack', children: ['a', 'b', 'c'] },
      a: switchOf('a'), b: switchOf('b'), c: switchOf('c'),
    };

    const set = (payload: unknown) => ({ type: 'set', payload });
    /** The message is only the new value, so it never waits for a draw. */
    const setsValue = set({ $event: '/value' });

    it('holds up another edit for one second, and not at all after that', async () => {
      const name = { value: { $bind: '/local/t', else: 'Ada' } };
      const rename = { type: 'rename', payload: { from: 'Ada', to: { $bind: '/local/t' } } };
      const nodes = {
        root: { type: 'stack', children: ['name', 'a'] },
        name: { type: 'field', name: 'Name', props: name, on: { change: stores('/local/t'), commit: rename } },
        a: { ...toggleAt('/local/a'), on: { change: [stores('/local/a'), setsValue] } },
      };
      const host = mountDocument(nodes, { actions: ['rename', 'set'], answerAfter: 4_000, storesLate: true });
      input(boxOf(host, 'name'), 'Bob');
      leave(boxOf(host, 'name'));
      await wait(400);
      boxOf(host, 'a').click();
      await wait(550);
      expect(payloadsOf(host)).toEqual([]);
      await wait(100);
      expect(payloadsOf(host)).toEqual([true]);
      await wait(400);
      boxOf(host, 'a').click();
      expect(payloadsOf(host)).toEqual([true, false]);
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([true, false, { from: 'Ada', to: 'Bob' }]);
      expect(codesOf(host)).toEqual([]);
      host.r.destroy();
    });

    describe('goes out before a later edit that it could take back', () => {
      // Only a draw can tell that `about` is the topic, because its name says something else.
      const about = copyOf('/local/topic', 'X');
      const value = { $event: '/value' };
      const type = (key: string, text: string) => (host: TestHost) => {
        input(boxOf(host, key), text);
        leave(boxOf(host, key));
      };
      const press = (key: string) => (host: TestHost) => boxOf(host, key).click();
      const topic = type('topic', 'X1');
      const note = (payload: object) => ({
        type: 'field', name: 'Note', props: {}, on: { commit: set({ note: value, about, ...payload }) },
      });
      const flag = { ...toggleAt('/local/on'), on: { change: [stores('/local/on'), setsValue] } };
      const level = { value: copyOf('/local/level', 3), min: 0, max: 9 };

      it.each<[string, Record<string, unknown>, ((host: TestHost) => unknown)[], unknown[], boolean?]>([
        [
          'of the same control',
          { first: { type: 'toggle', name: 'On', props: { on: false }, on: { change: set({ on: value, about }) } } },
          [topic, press('first'), type('topic', 'X'), press('first')],
          [{ on: true, about: 'X1' }, { on: false, about: 'X' }],
        ],
        [
          'of the same control, also when the message does not hold its value',
          { first: { type: 'toggle', name: 'On', props: { on: false }, on: { change: set({ about }) } } },
          [topic, press('first'), type('topic', 'X'), press('first')],
          [{ about: 'X1' }, { about: 'X' }],
        ],
        [
          'of another control for the same value',
          {
            first: { type: 'slider', name: 'Level', props: level, on: { change: stores('/local/level'), commit: set({ level: value, about }) } },
            next: { type: 'field', name: 'Exact', props: { value: level.value, kind: 'number' }, on: { change: stores('/local/level'), commit: setsValue } },
          },
          [topic, type('first', '5'), type('next', '7')],
          [{ level: 5, about: 'X1' }, 7],
        ],
        [
          'of a value that it waits for',
          { next: fieldAt('/local/title', { commit: setsValue }), first: note({ title: { $bind: '/local/title' } }) },
          [(host) => input(boxOf(host, 'next'), 'T1'), topic, type('first', 'N1'), type('next', 'T2')],
          [{ note: 'N1', about: 'X1', title: 'T1' }, 'T2'],
          false, // So one draw answers both the topic and the title.
        ],
        [
          'of a value that it shows',
          { next: flag, first: note({ isDone: copyOf('/local/on', false) }) },
          [topic, type('first', 'N1'), press('next')],
          [{ note: 'N1', about: 'X1', isDone: false }, true],
        ],
        [
          'of a value that the person gave before it',
          {
            level: { type: 'slider', name: 'Level', props: level, on: { change: stores('/local/level') } },
            first: note({ level: level.value }),
            next: { type: 'field', name: 'Exact', props: { value: level.value, kind: 'number' }, on: { change: stores('/local/level'), commit: setsValue } },
          },
          [
            async (host) => {
              type('level', '5')(host); // The host draws this one. So it is certain that the note holds the level.
              await wait(4_100);
            },
            type('level', '7'),
            topic,
            type('first', 'N1'),
            type('next', '9'),
          ],
          [{ note: 'N1', about: 'X1', level: 7 }, 9],
          false, // So one draw answers both the topic and the level.
        ],
        [
          'of a value that the host changed since then',
          {
            next: fieldAt('/local/title', { commit: setsValue }, 'A'),
            first: fieldAt('/local/name', { commit: set({ from: 'Ada', to: { $bind: '/local/name' }, title: copyOf('/local/title', 'A') }) }, 'Ada'),
          },
          [
            type('first', 'Bob'),
            async (host) => {
              await wait(300);
              host.data.local = { title: 'B' };
              host.redraw();
            },
            type('next', 'C'),
          ],
          [{ from: 'Ada', to: 'Bob', title: 'B' }, 'C'],
        ],
      ])('%s', async (_, controls, steps, expected, storesLate = true) => {
        const nodes = {
          root: { type: 'stack', children: ['topic', ...Object.keys(controls)] },
          topic: fieldAt('/local/topic', {}, 'X'),
          ...controls,
        };
        const host = mountDocument(nodes, { actions: ['set'], answerAfter: 4_000, storesLate });
        for (const step of steps.slice(0, -1)) await step(host);
        await wait(1_500);
        await steps.at(-1)!(host);
        await wait(1_500);
        expect(payloadsOf(host)).toEqual([]);
        await wait(5_000);
        expect([payloadsOf(host), codesOf(host)]).toEqual([expected, []]);
        host.r.destroy();
      });
    });

    it('ends after 30 seconds when no draw shows the place of its text, and the host hears it', async () => {
      const rename = set({ from: 'Ada', to: { $bind: '/local/name' } });
      const nodes = { root: { type: 'stack', children: ['name'] }, name: fieldAt('/local/name', { commit: rename }, 'Ada') };
      const host = mountDocument(nodes, { actions: ['set'], answerAfter: 60_000 });
      input(boxOf(host, 'name'), 'Bob');
      leave(boxOf(host, 'name'));
      await wait(29_900);
      expect(codesOf(host)).toEqual([]);
      await wait(200);
      expect([payloadsOf(host), codesOf(host), boxOf(host, 'name').value]).toEqual([[], ['press_problem'], 'Bob']);
      host.r.destroy();
    });

    it('waits one second for the text of a control that is not there any more', async () => {
      const nodes: Record<string, unknown> = {
        root: { type: 'stack', children: ['topic', 'note'] },
        topic: fieldAt('/local/topic', {}, 'X'),
        note: { type: 'field', name: 'Note', props: {}, on: { commit: set({ note: { $event: '/value' }, about: copyOf('/local/topic', 'X') }) } },
      };
      const host = mountDocument(nodes, { actions: ['set'], answerAfter: 60_000, storesLate: true });
      input(boxOf(host, 'topic'), 'X1');
      input(boxOf(host, 'note'), 'N1');
      leave(boxOf(host, 'note'));
      nodes.root = { type: 'stack', children: ['note'] };
      host.redraw();
      await wait(950);
      expect(payloadsOf(host)).toEqual([]);
      await wait(100);
      expect([payloadsOf(host), codesOf(host)]).toEqual([[{ note: 'N1', about: 'X' }], ['press_problem']]);
      host.r.destroy();
    });

    it('goes out when the surface ends, also after an error of the host, and nothing stays on the page', async () => {
      const tried: unknown[] = [];
      let isClosed = false;
      const onAction = ({ payload }: { payload?: Json }) => {
        tried.push(payload);
        if (isClosed) throw new Error('The store is closed.');
      };
      const { count, stop } = countListeners();
      const host = mountDocument(switches, { actions: ['set'], answerAfter: 900, renderer: { onAction } });
      for (const key of ['a', 'b', 'c']) {
        boxOf(host, key).click();
        await wait(50);
      }
      expect(tried).toHaveLength(1);
      isClosed = true;
      expect(() => host.r.destroy()).toThrow('The store is closed.');
      expect(tried).toEqual(['a', 'b', 'c'].map((key) => ({ key, on: true })));
      expect([document.body.childElementCount, count()]).toEqual([0, 0]);
      expect(() => host.r.destroy()).not.toThrow();
      await wait(40_000);
      expect(tried).toHaveLength(3);
      stop();
    });

    it.each([400, 900, 2_500])('and the presses after it keep their order when the host draws inside each event, host %i ms', async (answerAfter) => {
      const record = { title: copyOf('/local/title', 'T'), note: copyOf('/local/note', 'N') };
      const saves = (key: string) => ({ commit: { type: 'save', payload: { ...record, [key]: { $event: '/value' } } } });
      const nodes = {
        root: { type: 'stack', children: ['title', 'note', 'tag', 'archive', 'next'] },
        title: fieldAt('/local/title', saves('title'), 'T'),
        note: fieldAt('/local/note', saves('note'), 'N'),
        tag: fieldAt('/local/tag'),
        archive: goButton({ type: 'archive', payload: { id: 'r1' } }),
        next: goButton({ type: 'next' }),
      };
      const order: string[] = [];
      const host = mountDocument(nodes, {
        actions: ['save', 'archive', 'next'], answerAfter, storesLate: true, drawsAtOnce: true,
        renderer: { onAction: ({ type }) => order.push(type) },
      });
      const edit = (key: string, text: string) => {
        input(boxOf(host, key), text);
        leave(boxOf(host, key));
      };
      edit('title', 'T1');
      await wait(100);
      input(boxOf(host, 'tag'), 'x');
      await wait(50);
      edit('note', 'N1');
      await wait(200);
      tap(byKey(host.r, 'archive'));
      await wait(200);
      tap(byKey(host.r, 'next'));
      await wait(5_000);
      expect(order).toEqual(['save', 'save', 'archive', 'next']);
      expect(payloadsOf(host).slice(0, 2)).toEqual([{ title: 'T1', note: 'N' }, { title: 'T1', note: 'N1' }]);
      host.r.destroy();
    });
  });

  it('a press never overtakes an older one, also when the page was busy and its timer is late', async () => {
    const nodes = {
      root: { type: 'stack', children: ['title', 'find', 'next'] },
      title: fieldAt('/local/title', { commit: { type: 'save', payload: { title: copyOf('/local/title', 'T') } } }, 'T'),
      find: goButton({ type: 'find', payload: { title: { $bind: '/local/title' } } }),
      next: goButton({ type: 'next', payload: 1 }),
    };
    const { now } = performance;
    for (const isEdit of [true, false]) {
      const host = mountDocument(nodes, { actions: ['save', 'find', 'next'], answerAfter: 60_000 });
      input(boxOf(host, 'title'), 'T1');
      if (isEdit) leave(boxOf(host, 'title'));
      else tap(byKey(host.r, 'find'));
      vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + 1_200);
      tap(byKey(host.r, 'next'));
      await wait(1);
      // Nobody can tell that the title is not there because it is new. So the search goes out without it.
      expect(payloadsOf(host)).toEqual([isEdit ? { title: 'T1' } : {}, 1]);
      vi.restoreAllMocks();
      host.r.destroy();
    }
  });

  it('a press that waits goes out right after an event in which the host shows its answer', () => {
    const nodes = { ...composer, root: { type: 'stack', children: ['draft', 'tag', 'go'] }, tag: fieldAt('/local/tag') };
    const host = mountDocument(nodes, { actions: ['send'], answerAfter: 60_000, drawsAtOnce: 'tag' });
    input(boxOf(host, 'draft'), 'hello');
    tap(byKey(host.r, 'go'));
    expect(payloadsOf(host)).toEqual([]);
    input(boxOf(host, 'tag'), 'x');
    expect([payloadsOf(host), boxOf(host, 'draft').value]).toEqual([[{ text: 'hello' }], '']);
    host.r.destroy();
  });

  describe('two controls that store the same choice', () => {
    const status = copyOf('/local/s', 'open');
    const level = copyOf('/local/l', 1);
    const picker = (name: string) => ({
      type: 'select', name,
      props: { value: [status], options: ['open', 'done', 'x'].map((id) => ({ id, label: id })), view: 'menu' },
      on: { change: [stores('/local/s', '/value/0'), { type: 'save', payload: { level, status: { $event: '/value/0' } } }] },
    });
    const nodes = (...keys: string[]) => ({
      root: { type: 'stack', children: [...keys, 'l', 'go'] },
      s1: picker('One'), s2: picker('Two'),
      l: {
        type: 'slider', name: 'L', props: { value: level, min: 0, max: 9 },
        on: { change: stores('/local/l'), commit: { type: 'save', payload: { status, level: { $event: '/value' } } } },
      },
      go: goButton({ type: 'go', payload: { status } }),
    });
    const pickIn = (host: TestHost, key: string, id: string) => {
      const select = byKey(host.r, key).querySelector('select')!;
      select.value = id;
      change(select);
    };
    const slide = (host: TestHost, value: string) => {
      input(boxOf(host, 'l'), value);
      change(boxOf(host, 'l'));
    };

    it.each([
      [['s1', 's2'], 300], [['s2', 's1'], 300], [['s1', 's2'], 600], [['s2', 's1'], 600],
    ] as const)('agree on the last one, in the order %j, host %i ms', async (keys, answerAfter) => {
      const host = mountDocument(nodes(...keys), { actions: ['save', 'go'], answerAfter });
      pickIn(host, 's1', 'done');
      await wait(60);
      slide(host, '4');
      await wait(60);
      pickIn(host, 's2', 'x');
      await wait(60);
      slide(host, '6');
      await wait(60);
      tap(byKey(host.r, 'go'));
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([
        { level: 1, status: 'done' }, { level: 4, status: 'done' }, { level: 4, status: 'x' }, { level: 6, status: 'x' }, { status: 'x' },
      ]);
      expect(codesOf(host)).toEqual([]);
      host.r.destroy();
    });

    it('and the newest value of them counts', () => {
      for (const order of [['a', 'b'], ['b', 'a']] as const) {
        const drafts = createDrafts(() => {});
        const draw = (value: string) => {
          drafts.start();
          for (const key of order) {
            drafts.see(key, { value, raw: value, isMissing: false, place: { path: '/local/s', from: ['value'] }, isSaving: false, isText: false });
          }
          drafts.settle(new Set(order));
        };
        const newest = () => {
          const { key } = drafts.withId('/local/s')!;
          return [key, drafts.newest(key)?.value];
        };
        draw('open');
        drafts.give({ key: 'a', isValue: true, value: 'done', back: [] });
        expect(newest()).toEqual(['a', 'done']);
        vi.advanceTimersByTime(10);
        drafts.give({ key: 'b', isValue: true, isHeld: true, value: 'x', back: [] });
        expect(newest()).toEqual(['b', 'x']);
        vi.advanceTimersByTime(10);
        drafts.give({ key: 'a', isValue: true, value: 'y', back: [] });
        expect(newest()).toEqual(['a', 'y']);
        drafts.destroy();
      }
    });
  });

  it('an empty value that comes or goes is another action when nobody used a control with this value', () => {
    const choice = node('c', 'select', { value: [], options: [{ id: 'a', label: 'A' }] }, { name: 'C', on: { change: [{ type: 'pick' } as Action] } });
    const off = node('o', 'toggle', { on: false }, { name: 'O', on: { change: [{ type: 'flip' } as Action] } });
    for (const [before, after] of [[{ ids: [] }, {}], [{}, { ids: [] }], [{ dryRun: false }, {}]]) {
      const sent: unknown[] = [];
      const Tree = (payload: unknown) =>
        node('root', 'stack', {}, {
          children: [choice, off, node('del', 'button', { label: 'Delete' }, { on: { press: [{ type: 'del', payload } as Action] } })],
        });
      const r = mountSurface(document.body, Tree(before), { surfaceId: 's', onAction: (mutation) => sent.push(mutation) });
      pointerDown(byKey(r, 'del'));
      r.update(Tree(after));
      pointerUp(byKey(r, 'del'));
      expect(sent).toEqual([]);
      r.destroy();
    }
  });

  it('Enter and then a click on "Send" send one message, also when only the button holds a copy', async () => {
    const empties = { set: { '/local/draft': '' } };
    const nodes = {
      ...composer,
      draft: fieldAt('/local/draft', { submit: [{ type: 'send', payload: { text: { $event: '/value' } } }, empties] }),
    };
    for (const [answerAfter, pause] of [[100, 15], [300, 15], [600, 100], [900, 100]] as const) {
      for (const isBusy of [false, true]) {
        const host = mountDocument(nodes, { actions: ['send'], answerAfter, storesLate: true });
        const box = boxOf(host, 'draft');
        box.focus();
        await typeText(box, 'hello', pause);
        keyDown(box, 'Enter');
        await wait(20);
        tap(byKey(host.r, 'go'));
        // The empty text of an old draw is no answer to the message.
        if (isBusy) host.redraw();
        await wait(4_000);
        expect(payloadsOf(host)).toEqual([{ text: 'hello' }]);
        host.r.destroy();
      }
    }
  });

  it('a message goes out one time when `change` stores its text at two places', async () => {
    const both = { set: { '/local/a': { $event: '/value' }, '/local/draft': { $event: '/value' } } };
    for (const answerAfter of [undefined, 300, 900]) {
      const nodes = { ...composer, draft: { ...composer.draft, on: { ...composer.draft.on, change: both } } };
      const host = mountDocument(nodes, { actions: ['send'], answerAfter, storesLate: true });
      const box = boxOf(host, 'draft');
      box.focus();
      input(box, 'hello');
      await wait(1_500);
      keyDown(box, 'Enter');
      expect(box.value).toBe('');
      await wait(200);
      keyDown(box, 'Enter');
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ text: 'hello' }]);
      host.r.destroy();
    }
  });

  it('a value that the person takes back before the first answer is not sent as if it was there', async () => {
    const saveOf = (other: unknown) => goButton({ type: 'save', payload: { v: copyOf('/local/v', other) } });
    for (const answerAfter of [100, 300, 900]) {
      const options = { actions: ['save'], answerAfter };
      const toggles = mountDocument({ root: { type: 'stack', children: ['v', 'go'] }, v: toggleAt('/local/v'), go: saveOf(false) }, options);
      for (const checked of [true, false]) {
        boxOf(toggles, 'v').checked = checked;
        change(boxOf(toggles, 'v'));
        await wait(20);
        if (checked) tap(byKey(toggles.r, 'go'));
        await wait(30);
      }
      await wait(4_000);
      expect([payloadsOf(toggles), codesOf(toggles)]).toEqual([[], ['press_problem']]);
      toggles.r.destroy();

      const texts = mountDocument({ root: { type: 'stack', children: ['v', 'go'] }, v: fieldAt('/local/v'), go: saveOf('') }, options);
      input(boxOf(texts, 'v'), 'b');
      await wait(20);
      tap(byKey(texts.r, 'go'));
      await wait(50);
      input(boxOf(texts, 'v'), '');
      await wait(4_000);
      expect([payloadsOf(texts), codesOf(texts)]).toEqual([[], ['press_problem']]);
      texts.r.destroy();
    }
  });

  it('the time of a draw grows with the number of controls, not with its square', () => {
    vi.useRealTimers();
    const Rows = (count: number, text: string, isOn: boolean) =>
      node('root', 'stack', {}, {
        children: Array.from({ length: count }, (_, i) =>
          node(`r${i}`, 'stack', {}, {
            children: [
              node(`f${i}`, 'field', { value: `${text} ${i}` }, { name: 'F', on: { change: holeAt(`/local/f${i}`) } }),
              node(`t${i}`, 'toggle', { on: isOn }, { name: 'T', on: { change: holeAt(`/local/t${i}`) } }),
              node(`s${i}`, 'button', { label: 'Save' }, {
                on: { press: [{ type: 'save', payload: { id: i, text: `${text} ${i}`, on: isOn } } as Action] },
              }),
            ],
          }),
        ),
      });
    const mountRows = (surfaces: number) =>
      Array.from({ length: surfaces }, (_, i) =>
        mountSurface(document.body, Rows(480 / surfaces, 'a', false), { surfaceId: `s${i}` }),
      );
    // The same rows in many small surfaces and in one. The square of a small number is small.
    const groups = [mountRows(12), mountRows(1)];
    const best = groups.map(() => Infinity);
    for (let run = 0; run < 2 || (run < 8 && best[1]! / best[0]! >= 4); run++) {
      groups.forEach((surfaces, i) => {
        const trees = surfaces.map(() => Rows(480 / surfaces.length, `b${run}`, run % 2 === 0));
        const start = performance.now();
        surfaces.forEach((r, at) => r.update(trees[at]!));
        // Another program can take the processor for a moment. The best run tells the speed of the code.
        best[i] = Math.min(best[i]!, performance.now() - start);
      });
    }
    for (const r of groups.flat()) r.destroy();
    expect(best[1]! / best[0]!).toBeLessThan(4);
  }, 30_000);

  describe('a random person cannot see that the host is late', () => {
    interface Example {
      readonly nodes: Record<string, unknown>;
      readonly data?: TestHostOptions['data'];
      readonly fields: readonly string[];
      readonly toggles: readonly string[];
      readonly buttons: readonly string[];
    }
    const send = [
      { type: 'send', payload: { text: copyOf('/local/draft') } },
      { set: { '/local/draft': '' } },
    ];
    const examples: Record<string, Example> = {
      'a form with a message': {
        nodes: {
          root: { type: 'stack', children: ['draft', 'go', 'title', 'alerts', 'save'] },
          draft: fieldAt('/local/draft', { submit: send }),
          go: goButton(send),
          title: fieldAt('/local/title', {
            commit: { type: 'rename', payload: { id: 'r1', title: copyOf('/local/title') } },
          }),
          alerts: toggleAt('/local/alerts'),
          save: goButton({
            type: 'save',
            payload: { draft: copyOf('/local/draft'), title: copyOf('/local/title'), alerts: copyOf('/local/alerts', false) },
          }),
        },
        fields: ['draft', 'title'],
        toggles: ['alerts'],
        buttons: ['go', 'save'],
      },
      'fields with a default text': {
        nodes: {
          root: { type: 'stack', children: ['title', 'note', 'save', 'reset'] },
          title: fieldAt('/local/title', { commit: { type: 'rename', payload: { title: { $bind: '/local/title' } } } }, { $bind: '/server/title' }),
          note: fieldAt('/local/note', { commit: { type: 'note', payload: { note: { $bind: '/local/note' } } } }, 'Untitled'),
          save: goButton({ type: 'save', payload: { title: { $bind: '/local/title' }, note: { $bind: '/local/note' } } }),
          reset: goButton({ set: { '/local/title': null, '/local/note': null } }),
        },
        data: { server: { title: 'Old' } },
        fields: ['title', 'note'],
        toggles: [],
        buttons: ['save', 'reset'],
      },
    };
    const hosts: Record<string, TestHostOptions> = {
      '100 ms': { answerAfter: 100, storesLate: true },
      '300 ms': { answerAfter: 300, storesLate: true },
      '600 ms and draws old data in the event': { answerAfter: 600, storesLate: true, drawsAtOnce: true },
    };

    /** Everything that the person sees and that the host gets. */
    const play = async ({ nodes, data = {}, fields, toggles, buttons }: Example, answer: TestHostOptions, seed: number) => {
      const host = mountDocument(nodes, {
        data: structuredClone(data),
        actions: ['send', 'rename', 'note', 'save'],
        renderer: { actionSwapCooldownMs: seed % 2 === 0 ? 0 : 250 },
        ...answer,
      });
      const next = randomOf(seed);
      const pick = (items: readonly string[]) => items[next(items.length)]!;
      const seen: string[] = [];
      let current: { readonly box: HTMLInputElement; first: string } | null = null;

      /** Leave the field, and go to another one. */
      const goTo = (box: HTMLInputElement | null) => {
        if (current?.box === box) return;
        if (current && current.box.value !== current.first) change(current.box);
        current?.box.blur();
        box?.focus();
        current = box && { box, first: box.value };
      };
      const type = async (key: string, letter: string, pause: number) => {
        const box = boxOf(host, key);
        goTo(box);
        // A script can put another text in the box, and then the browser compares with that one.
        if (current && box.value === '') current.first = '';
        input(box, letter === '<' ? box.value.slice(0, -1) : box.value + letter);
        await wait(pause);
      };
      const flip = async (key: string, pause: number) => {
        goTo(null);
        const box = boxOf(host, key);
        box.checked = !box.checked;
        change(box);
        await wait(pause);
      };
      const step = async () => {
        const pause = 30 + next(200);
        const kind = next(20);
        if (kind < 11) {
          const key = pick(fields);
          for (let i = next(5); i >= 0; i--) await type(key, pick(['a', 'b', 'c', '<']), 30 + next(130));
        } else if (kind < 13 && fields.includes('draft')) {
          goTo(boxOf(host, 'draft'));
          // Nobody sends an empty message.
          if (boxOf(host, 'draft').value) keyDown(boxOf(host, 'draft'), 'Enter');
        } else if (kind < 17) {
          const key = pick(buttons);
          if (key === 'go' && !boxOf(host, 'draft').value) return;
          pointerDown(byKey(host.r, key));
          goTo(null);
          await wait(next(120));
          pointerUp(byKey(host.r, key));
          // Only the host knows the text after a reset, so the person looks at it first.
          if (key === 'reset') await wait(3_000);
        } else if (kind < 19 && toggles.length > 0) {
          await flip(pick(toggles), pause);
        } else {
          await wait(300 + next(2_500));
        }
        await wait(pause);
      };

      // The host shows one time which values of the actions are copies.
      for (const key of [...fields, ...fields]) await type(key, boxOf(host, key).value.endsWith('z') ? '<' : 'z', 700);
      for (const key of [...toggles, ...toggles]) await flip(key, 700);
      goTo(null);
      await wait(3_000);
      host.sent.length = 0;

      for (let i = 0; i < 14; i++) {
        await step();
        seen.push([...fields.map((key) => boxOf(host, key).value), ...toggles.map((key) => boxOf(host, key).checked)].join('|'));
      }
      goTo(null);
      await wait(6_000);
      host.r.destroy();
      // An empty text, no value and a value that is not there are the same for a host.
      const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (_, item) => (item === '' ? null : item)), (_, item) => item ?? undefined);
      return plain({ seen, sent: host.sent, state: host.data.local });
    };

    for (const [name, example] of Object.entries(examples)) {
      for (const [delay, answer] of Object.entries(hosts)) {
        // For a toggle, an old value inside the event means that the host refused the new one.
        if (answer.drawsAtOnce && example.toggles.length > 0) continue;
        it(`${name}, host ${delay}`, async () => {
          for (let seed = 1; seed <= 12; seed++) {
            const late = await play(example, answer, seed);
            const immediate = await play(example, {}, seed);
            expect({ seed, ...late }).toEqual({ seed, ...immediate });
          }
        });
      }
    }
  });
});
