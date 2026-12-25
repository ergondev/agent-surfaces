// @vitest-environment happy-dom
/**
 * A host that answers late must give the person the same screen as a host that answers at once, and
 * it must get the same actions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountSurface } from '../src/web/index.js';
import type { Action } from '../src/runtime/surface.js';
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
      const host = mountDocument(nodes, { actions: ['send'], answerAfter, storesLate: true });
      const box = boxOf(host, 'draft');
      box.focus();
      await typeText(box, 'hello', pause);
      keyDown(box, 'Enter');
      await wait(20);
      tap(byKey(host.r, 'go'));
      await wait(4_000);
      expect(payloadsOf(host)).toEqual([{ text: 'hello' }]);
      host.r.destroy();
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
    for (let run = 0; run < 4; run++) {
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
  });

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

    /** The same numbers for the same seed, so a failure comes back. */
    const randomOf = (seed: number) => {
      let state = seed;
      return (limit: number): number => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        return Math.floor((state / 2 ** 32) * limit);
      };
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
