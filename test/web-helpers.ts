/** Helpers for the tests of the web renderer. They act like a person in a browser and like a host. */
import { vi } from 'vitest';

import { applyOps, type Json } from '../src/runtime/core.js';
import { resolve, type Action, type Resolved } from '../src/runtime/surface.js';
import {
  PRIMITIVE_REGISTRY_V1,
  mountSurface,
  type SurfaceWebRenderer,
  type WebRendererDiagnostic,
  type WebRendererOptions,
} from '../src/web/index.js';

type Rendered = Pick<SurfaceWebRenderer, 'element'>;

export const node = (
  key: string,
  type: string,
  props: Record<string, unknown> = {},
  extras: Partial<Resolved> = {},
): Resolved => ({ key, type, v: 1, props: props as Resolved['props'], children: [], ...extras });

/** An action for the host that carries the value of the event. */
export const sends = (type: string): Action[] => [
  { type, payload: null, holes: [{ at: '/payload', from: '/value' }] } as Action,
];

export const find = <T extends Element = HTMLElement>(r: Rendered, selector: string): T => {
  const el = r.element.querySelector<T>(selector);
  if (!el) throw new Error(`No element for ${selector}`);
  return el;
};

export const byKey = <T extends Element = HTMLElement>(r: Rendered, key: string): T =>
  find<T>(r, `[data-as-key="${key}"]`);

export const focusedKey = (): string | null =>
  document.activeElement?.closest('[data-as-key]')?.getAttribute('data-as-key') ?? null;

// ---------------------------------------------------------------- the person

/** The pointer goes down. The element takes the focus like in a browser. */
export function pointerDown(el: Element): void {
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true }));
}

/** The pointer comes up on `el`, and the browser makes a click. */
export function pointerUp(el: Element): void {
  el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, isPrimary: true }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
}

export function tap(el: Element): void {
  pointerDown(el);
  pointerUp(el);
}

export function keyDown(el: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

/** Enter on a native button or a link: the browser makes a click when nobody stops the key. */
export function pressEnter(el: HTMLElement, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = keyDown(el, 'Enter', init);
  if (!event.defaultPrevented) el.click();
  return event;
}

export function input(control: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  control.value = value;
  control.dispatchEvent(new Event('input', { bubbles: true }));
}

export function change(control: HTMLElement): void {
  control.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Type a text at the end of the field, with `pause` milliseconds after each key. */
export async function typeText(
  control: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  pause: number,
): Promise<void> {
  for (const letter of text) {
    keyDown(control, letter);
    input(control, control.value + letter);
    await wait(pause);
  }
}

/** Every timer and every clock that the renderer reads, so a test decides how fast the time goes. */
export const useTestClock = (): void => {
  vi.useFakeTimers({ toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout'] });
};

export const wait = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

/**
 * Count the listeners that the elements hold, from now on. The global `EventTarget` of the test
 * runner is not the one that the elements inherit from, so a spy on it never sees a listener.
 */
export function countListeners(): { readonly count: () => number; readonly stop: () => void } {
  let owner = Object.getPrototypeOf(document.createElement('div')) as EventTarget;
  while (!Object.hasOwn(owner, 'addEventListener')) owner = Object.getPrototypeOf(owner) as EventTarget;
  const { addEventListener: add, removeEventListener: remove } = owner;
  let count = 0;
  owner.addEventListener = function (this: EventTarget, ...args: Parameters<typeof add>) {
    count += 1;
    add.apply(this, args);
  };
  owner.removeEventListener = function (this: EventTarget, ...args: Parameters<typeof remove>) {
    count -= 1;
    remove.apply(this, args);
  };
  return {
    count: () => count,
    stop: () => {
      owner.addEventListener = add;
      owner.removeEventListener = remove;
    },
  };
}

// ---------------------------------------------------------------- the host

export interface TestHost {
  readonly r: SurfaceWebRenderer;
  readonly sent: { type: string; payload: Json | undefined }[];
  readonly diagnostics: WebRendererDiagnostic[];
  readonly data: Record<string, Json>;
  /** Resolve the document again, for example after a change of `data`. */
  redraw(): void;
}

export interface TestHostOptions {
  readonly data?: Record<string, Json>;
  readonly templates?: unknown;
  readonly components?: Record<string, number[]>;
  readonly actions?: string[];
  /** The time until the host shows the answer. Without it, the host answers inside the event. */
  readonly answerAfter?: number | undefined;
  /** The host also stores a local write only then, for example on a server. */
  readonly storesLate?: boolean;
  /** The host also draws inside the event, or only inside the events of the control with this key. */
  readonly drawsAtOnce?: boolean | string;
  /** The names in the local state that the host never changes. It answers with the old value. */
  readonly refuses?: readonly string[];
  /** The host draws only when its state changed. So it says nothing when it refuses a value. */
  readonly drawsOnlyChanges?: boolean;
  readonly renderer?: Partial<WebRendererOptions>;
}

/**
 * A host with the real resolver: it applies each local write and sends the rest to its server. Like
 * many stores, it cannot take an event while it works on another one.
 */
export function mountDocument(nodes: Record<string, unknown>, options: TestHostOptions = {}): TestHost {
  const { answerAfter, storesLate = false, drawsAtOnce = false, refuses = [], drawsOnlyChanges = false } = options;
  const { components = {}, templates, actions = [] } = options;
  const data: Record<string, Json> = { local: {}, ...options.data };
  const doc = { schema: 'agent-surfaces.surface.v1', id: 'test', root: 'root', nodes, sources: sourcesOf(data) };
  const sent: TestHost['sent'] = [];
  const diagnostics: WebRendererDiagnostic[] = [];
  const run = () =>
    resolve(doc as never, { data } as never, {
      registry: { ...PRIMITIVE_REGISTRY_V1, ...components },
      templates,
      limits: { depth: 30, nodes: 5_000, rows: 1_000, work: 1_000_000 },
      actions,
    } as never);
  const redraw = () => {
    const result = run();
    r.update(result.tree, { page: data, complete: result.complete });
  };

  let isWorking = false;
  const first = run();
  if (!first.complete) throw new Error(`The test document is wrong: ${JSON.stringify(first.diagnostics)}`);
  const r = mountSurface(document.body, first.tree, {
    surfaceId: 'test',
    page: data,
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    onEvent: ({ nodeKey, events }) => {
      if (isWorking) throw new Error(`The event of ${nodeKey} came inside another event.`);
      isWorking = true;
      let isChanged = false;
      const store = () => {
        for (const event of events) {
          if (event.kind === 'mutate') continue;
          const ops = event.ops.filter(({ path }) => !refuses.includes(path.split('/')[1]!));
          isChanged ||= ops.length > 0;
          const next = applyOps(data.local as never, ops);
          if (!next.ok) throw new Error('The local write failed.');
          data.local = next.value as Json;
        }
      };
      for (const event of events) {
        if (event.kind === 'mutate') {
          sent.push({ type: event.mutation.type, payload: event.mutation.payload });
        }
      }
      if (!storesLate) store();
      const answer = () => {
        if (storesLate) store();
        if (isChanged || !drawsOnlyChanges) redraw();
      };
      try {
        if (answerAfter === undefined) answer();
        else setTimeout(answer, answerAfter);
        if (drawsAtOnce === true || drawsAtOnce === nodeKey) redraw();
      } finally {
        isWorking = false;
      }
    },
    ...options.renderer,
  });
  return { r, sent, diagnostics, data, redraw };
}

// ---------------------------------------------------------------- documents

/** An event that stores its own value in the state. */
export const stores = (path: string, event = '/value') => ({ set: { [path]: { $event: event } } });

/** The value at this path, or `other` while there is none. */
export const copyOf = (path: string, other: unknown = '') => ({ $bind: path, else: other });

/** A text field that keeps its text at this path. */
export const fieldAt = (path: string, on: Record<string, unknown> = {}, other: unknown = '') => ({
  type: 'field',
  name: path,
  props: { value: copyOf(path, other) },
  on: { change: stores(path), ...on },
});

export const goButton = (press: unknown) => ({ type: 'button', props: { label: 'Go' }, on: { press } });

const sendDraft = [
  { type: 'send', payload: { text: copyOf('/local/draft') } },
  { set: { '/local/draft': '' } },
];

/** A message box. `submit` and the button send the draft and empty the box. */
export const composer = {
  root: { type: 'stack', children: ['draft', 'go'] },
  draft: fieldAt('/local/draft', { submit: sendDraft }),
  go: goButton(sendDraft),
};

const sourcesOf = (data: Record<string, Json>) =>
  Object.fromEntries(
    Object.keys(data)
      .filter((name) => name !== 'local')
      .map((name) => [name, { source: 'test' }]),
  );

/** All orders of a short list. */
export function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, at) =>
    permutations([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]),
  );
}
