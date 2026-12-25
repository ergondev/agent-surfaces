import { isObj, parseInternalPointer, type Json } from '../runtime/core.js';
import type { Action } from '../runtime/surface.js';
import {
  NO_TEXT,
  draftText,
  drawnOf,
  followedBy,
  hasMovedSince,
  isFlag,
  newestOf,
  shows,
  takesDraft,
  textsOf,
  type Author,
  type Draft,
  type Drafts,
} from './drafts.js';

/**
 * The press rules of a surface (`RendererRulesV1`):
 * 1. A press uses the action that was on the screen when the key or the pointer went down. If
 *    another action has this key at the release, the press does nothing.
 * 2. After the action under a key changed, the control ignores a press for a short time.
 *
 * Text that the person types is not such a change. An action can hold a copy of a draft, so its
 * payload moves with each key. A value of an action is such a copy only when it moves together with
 * the draft, in the same draw and from the same old value to the same new one.
 *
 * A press sends what the person sees. So a copy gets the newest value of its draft, also when the
 * host still draws an older one. Only a choice is different in a commit: the person can pick another
 * record before the host draws it, and the edit belongs to the record on the screen.
 */

export type Actions = readonly Action[];

/** The place of a value inside a list of actions. */
type Path = readonly (string | number)[];

interface Copy {
  readonly path: Path;
  /** The id of the draft. */
  readonly id: string;
  /**
   * False after one move from "on" to "off" or back, because another value can do the same by chance.
   * A value with a name of the draft is a copy for sure.
   */
  readonly isSure: boolean;
}

// ---------------------------------------------------------------- compare two actions

/**
 * What the host changed in an action:
 * - `replaced`: it gave a draft another text.
 * - `renewed`: the action is the same, but for a newer version of the data.
 * - `swap`: the action is another action.
 */
type Change = 'none' | 'replaced' | 'renewed' | 'swap';

const WEIGHT: Readonly<Record<Change, number>> = { none: 0, replaced: 1, renewed: 2, swap: 3 };

/** A draft that moved together with a value of an action. */
interface Follower {
  readonly id: string;
  /** Who gave the draft the value that the host draws now. */
  readonly by: Author;
  /** Who gave the control the value that the person sees now, and when. */
  readonly shownBy: Author;
  readonly shownAt: number;
  /** This move is a proof that the value is a copy. */
  readonly isSure: boolean;
}

interface Comparison {
  readonly change: Change;
  /** When the person changed a value of the action, and when a press did. A late host shows it later. */
  readonly typedAt: number;
  readonly writtenAt: number;
  readonly copies: readonly Copy[];
  /** Two drafts moved in the same way, so nobody can tell which one a value follows. */
  readonly isUnclear: boolean;
}

const only = (change: Change, typedAt = -Infinity): Comparison => ({
  change, typedAt, writtenAt: -Infinity, copies: [], isUnclear: false,
});

function compareActions(
  before: Actions,
  after: Actions,
  follow: (from: Json | undefined, to: Json | undefined) => readonly Follower[],
): Comparison {
  let change: Change = before.length === after.length ? 'none' : 'swap';
  let typedAt = -Infinity;
  let writtenAt = -Infinity;
  let isUnclear = false;
  const copies: Copy[] = [];
  const raise = (next: Change) => {
    if (WEIGHT[next] > WEIGHT[change]) change = next;
  };

  const noteCopy = (found: readonly Follower[], path: Path, name: string) => {
    const lastBy = (by: Author) =>
      found.reduce((last, { shownBy, shownAt }) => (shownBy === by ? Math.max(last, shownAt) : last), -Infinity);
    const typed = lastBy('person');
    if (typed > -Infinity) typedAt = Math.max(typedAt, typed);
    else if (found.some(({ shownBy }) => shownBy === 'host')) raise('replaced');
    else writtenAt = Math.max(writtenAt, lastBy('press'));
    const { id } = found[0]!;
    if (found.some((other) => other.id !== id)) {
      isUnclear = true;
    } else if (found.some(({ by }) => by !== 'host')) {
      copies.push({ path, id, isSure: isNamedAfter(id, name) || found.some(({ isSure }) => isSure) });
    }
  };

  const compareValue = (a: Json | undefined, b: Json | undefined, path: Path, name: string): void => {
    if (isSameData(a, b)) {
      return;
    }
    const from = draftText(a);
    // An empty text and no value are the same text. The person can type a letter and remove it.
    const found = from !== draftText(b) || from === NO_TEXT ? follow(a, b) : [];
    if (found.length > 0) {
      noteCopy(found, path, name);
    } else if (path.length > MAX_DEPTH) {
      raise('swap');
    } else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      a.forEach((item, i) => compareValue(item, b[i], [...path, i], ''));
    } else if ((isObj(a) && (isObj(b) || isMissing(b))) || (isMissing(a) && isObj(b))) {
      // The state can hold no object yet. Then each value in the new object must have a reason.
      const names = new Set([a, b].flatMap((value) => (isObj(value) ? Object.keys(value) : [])));
      if (names.size === 0) raise('swap');
      for (const member of names) {
        compareValue(ownValue(a, member), ownValue(b, member), [...path, member], member);
      }
    } else {
      raise('swap');
    }
  };

  if (before !== after && change === 'none') {
    before.forEach((action, i) => {
      const a = splitAction(action, i);
      const b = splitAction(after[i]!, i);
      if (!isSameData(a.fixed, b.fixed)) {
        raise('swap');
        return;
      }
      if (!isSameData(a.revision, b.revision)) raise('renewed');
      a.values.forEach(({ path, name, value }, at) => compareValue(value, b.values[at]?.value, path, name));
    });
  }
  return { change, typedAt, writtenAt, copies, isUnclear };
}

const isMissing = (value: Json | undefined): boolean => value === undefined || value === null;
/** A copy of a draft is never deeper than this. Data of the agent can be nested without any limit. */
const MAX_DEPTH = 32;

/** Two values with the same content. It works with a list, so very deep data cannot fill the stack. */
function isSameData(first: unknown, second: unknown): boolean {
  const pairs: [unknown, unknown][] = [[first, second]];
  for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
    const [a, b] = pair;
    if (a === b) {
      continue;
    }
    if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) {
      return false;
    }
    const names = Object.keys(a);
    if (names.length !== Object.keys(b).length) {
      return false;
    }
    for (const name of names) {
      if (!Object.hasOwn(b, name)) return false;
      pairs.push([a[name], b[name]]);
    }
  }
  return true;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const ownValue = (from: Json | undefined, name: string): Json | undefined =>
  isObj(from) && Object.hasOwn(from, name) ? from[name] : undefined;

interface ActionParts {
  /** What the action is and where it goes. This never follows a draft. */
  readonly fixed: unknown;
  readonly revision: Json | undefined;
  readonly values: readonly {
    readonly path: Path;
    /** The last name of the place that gets the value. The payload itself has no name. */
    readonly name: string;
    readonly value: Json | undefined;
  }[];
}

const lastName = (path: readonly unknown[] | null): string => String(path?.[path.length - 1] ?? '');

/** For example `title` for a draft at `/local/title`. */
const isNamedAfter = (id: string, name: string): boolean =>
  name !== '' && (parseInternalPointer(id)?.includes(name) ?? false);

function splitAction(action: Action, index: number): ActionParts {
  if ('set' in action) {
    return {
      fixed: { set: action.set.map(({ path }) => path), holes: action.holes },
      revision: undefined,
      values: action.set.map(({ path, value }, i) => ({
        path: [index, 'set', i, 'value'], name: lastName(parseInternalPointer(path)), value,
      })),
    };
  }
  const { payload, optimistic = [], expect, ...rest } = action;
  return {
    fixed: {
      ...rest,
      expect: expect && { path: expect.path, look: expect.look },
      optimistic: optimistic.map(({ op, path }) => ({ op, path })),
    },
    revision: expect?.revision,
    values: [
      { path: [index, 'payload'], name: '', value: payload },
      ...optimistic.map(({ path, value }, i) => ({
        path: [index, 'optimistic', i, 'value'], name: lastName(path), value,
      })),
    ],
  };
}

function valueAt(actions: Actions, path: Path): Json | undefined {
  let value: unknown = actions;
  for (const name of path) {
    if (Array.isArray(value)) value = value[Number(name)];
    else if (isObj(value) && Object.hasOwn(value, name)) value = value[name];
    else return undefined;
  }
  return value as Json | undefined;
}

/** A copy of `target` with this value at `path`. An object loses a name that gets no value. */
function setAt(target: unknown, path: Path, value: Json | undefined, depth = 0): unknown {
  if (depth === path.length) {
    return value;
  }
  const name = path[depth]!;
  if (Array.isArray(target)) {
    return target.map((item, i) =>
      i === Number(name) ? setAt(item, path, value, depth + 1) ?? null : item,
    );
  }
  const from = isObj(target) ? target : {};
  const next = setAt(ownValue(from, String(name)), path, value, depth + 1);
  if (next !== undefined) {
    return { ...from, [name]: next };
  }
  return Object.fromEntries(Object.entries(from).filter(([other]) => other !== name));
}

/** The value of the event itself is in the message, so the message needs no copy of the draft. */
const sendsValue = (actions: Actions): boolean =>
  actions.some(
    (action) =>
      !('set' in action) &&
      action.holes?.some(({ at, from }) => at.startsWith('/payload') && from.startsWith('/value')),
  );

/** A value of an action that has the old text of a draft. So it can be a copy of this draft. */
interface OldText {
  readonly path: Path;
  readonly isNamed: boolean;
  /** Many values are empty or "on" by chance. So only the name counts for them. */
  readonly isCommon: boolean;
  /** The host gets it. Any other one goes into the local state. */
  readonly isSent: boolean;
}

/**
 * Look for these texts in the actions, but not at the place where they store the draft itself, and
 * not where the event puts its own value.
 */
function findTexts(
  actions: Actions,
  id: string,
  texts: readonly string[],
): { readonly found: readonly OldText[]; readonly hasObject: boolean } {
  const names = new Set(parseInternalPointer(id));
  const found: OldText[] = [];
  let hasObject = false;
  let holes: readonly (readonly string[] | null)[] = [];
  const isHole = ([, ...place]: Path): boolean =>
    holes.some((hole) => hole?.length === place.length && hole.every((name, i) => name === String(place[i])));
  const visit = (value: Json | undefined, path: Path, name: string, isSent: boolean): void => {
    if (value === undefined || path.length > MAX_DEPTH) return;
    const text = draftText(value);
    hasObject ||= isObj(value);
    if (isHole(path)) {
      return;
    }
    if (texts.includes(text)) {
      // An action without a payload can have null there. Any other value is there for a reason.
      const isWhole = isSent && path.length === 2 && value !== null;
      found.push({ path, isNamed: names.has(name), isCommon: isFlag(text) && !isWhole, isSent });
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => visit(item, [...path, i], '', isSent));
    } else if (isObj(value)) {
      Object.keys(value).forEach((name) => visit(value[name], [...path, name], name, isSent));
    }
  };
  actions.forEach((action, i) => {
    holes = action.holes?.map(({ at }) => parseInternalPointer(at)) ?? [];
    splitAction(action, i).values.forEach(({ path, name, value }, at) => {
      const isTarget = 'set' in action && action.set[at]?.path === id;
      if (!isTarget) visit(value, path, name, !('set' in action));
    });
  });
  return { found, hasObject };
}

/**
 * The places of a draft in an action that the host still draws with the old text of this draft.
 *
 * A value has such a place when it is the old text and has a name of the draft, for example `title`
 * for `/local/title`. When another value is the old text too, it can be the id of the record or the
 * text to compare with, so nobody can tell which one is the copy. Null when no place is certain.
 */
export function findPlaces(
  actions: Actions,
  id: string,
  texts: readonly string[],
  isOther: (path: Path) => boolean = () => false,
): readonly Path[] | null {
  const found = findTexts(actions, id, texts).found.filter(
    ({ path, isNamed, isCommon, isSent }) => isSent && (isNamed || !isCommon) && !isOther(path),
  );
  return found.length > 0 && found.every(({ isNamed }) => isNamed) ? found.map(({ path }) => path) : null;
}

export const fillPlaces = (actions: Actions, places: readonly Path[], value: Json): Actions =>
  places.reduce((next, path) => setAt(next, path, value) as Actions, actions);

/** Put the last value of each draft in the action when no later draw can show its places. */
export const fillCopies = (actions: Actions, unclear: readonly Unclear[]): Actions =>
  unclear.reduce((next, { places, value }) => fillPlaces(next, places ?? [], value), actions);

// ---------------------------------------------------------------- the guards of a surface

/** One event of one control. */
interface Slot {
  /** What the event does now. */
  actions: Actions | null;
  /** The address of a link. A new address is a swap too. */
  href: string | null;
  /** What it did when it was here the last time. An event can be absent for some draws. */
  last: { readonly actions: Actions; readonly href: string | null } | null;
  /** The draw of `last`. */
  seenIn: number;
  /** The first draw with this action. A copy of a draft shows only when the draft moves after it. */
  since: number;
  readonly copies: Map<string, Copy>;
  /** The number of swaps so far. A release compares it with the number at the start of the press. */
  swaps: number;
  /** The same for a replaced draft and for a newer version of the data. */
  renewals: number;
  swappedAt: number;
  /** A value that this event sends was replaced. The person ends this wait with another change. */
  replacedAt: number;
  typedAt: number;
}

/** The action that a press means. */
export interface Press {
  readonly event: string;
  readonly detail: string;
  readonly sticky: boolean;
  readonly swaps: number;
  readonly renewals: number;
  /** There was nothing to press when the key or the pointer went down. */
  readonly isEmpty: boolean;
  /** The person sees another value now than at the start of this press. */
  readonly isOld: boolean;
}

interface Guard {
  type: string;
  readonly slots: Map<string, Slot>;
  press: Press | null;
  /** The time of the first draw without this control. */
  absentSince: number | null;
}

/** `elsewhere`: the pointer went down on another control or on a text, and came up on this control. */
export type Refusal = 'action_swapped' | 'action_cooldown' | 'elsewhere';

/** A draft that an action can hold a copy of. The host did not show yet if it does. */
export interface Unclear {
  /** The id of the draft. That is also its place in the local state. */
  readonly id: string;
  /** This is the draft of the control that sends the event. */
  readonly isOwn: boolean;
  /** The value of the draft at the time of the press. */
  readonly value: Json;
  /** The action still sends the older value, as far as anybody can tell. */
  readonly isOlder: boolean;
  /** The certain places of the older value in the action, or null. */
  readonly places: readonly Path[] | null;
  /** This value is a choice of another control, and the event is an edit. It can be another record. */
  readonly isChoice: boolean;
  /** An older press took this value away, and the person gave no new one before this press. */
  readonly isGone: boolean;
}

export type Verdict =
  | { readonly refused: Refusal }
  | {
      readonly refused: null;
      /** The actions with the newest value of each draft in them. */
      readonly actions: Actions | null;
      /** The drafts that go out with these actions. */
      readonly holds: readonly string[];
      readonly unclear: readonly Unclear[];
    };

const NOTHING: Verdict = { refused: null, actions: null, holds: [], unclear: [] };

/** The controls that can show another record. */
const CHOICES = new Set(['list', 'select', 'tabs']);

export interface PressRequest {
  /** This event is the release of a press that started with `begin`. */
  readonly held?: boolean | undefined;
  /** A pointer made this click, so the press must have started on this control. */
  readonly byPointer?: boolean | undefined;
  /** The part of the control under the press, for example the row and the column of a table. */
  readonly detail?: string | undefined;
  /** This event never waits after a swap, for example the text that a person types. */
  readonly immediate?: boolean | undefined;
  /** An older press, from `hold`, that goes on now. */
  readonly press?: Press | undefined;
  /** What the control itself shows at the time of the press. Its own events send this. */
  readonly shown?: Json | undefined;
  /** The person gives the control a value, and the host gets a message about it. */
  readonly isEdit?: boolean | undefined;
  /** This press waited for a draw. */
  readonly older?: OlderPress | undefined;
}

/** What a press was at its own time. */
export interface OlderPress {
  readonly isEdit: boolean;
  readonly actions: Actions;
  /** The drafts that `actions` holds for sure, also when the host did not draw their value yet. */
  readonly holds: readonly string[];
  readonly unclear: readonly Unclear[];
  /** The drafts that show another value since then. */
  readonly changed: ReadonlySet<string>;
  /** The control shows another record since then. So the press means its own action, not the new one. */
  readonly isElsewhere: boolean;
}

export interface PressGuards {
  /** A new draw starts. The drafts know the values of this draw already. */
  start(draw: number): void;
  /** Tell what a control does in this draw. `href` is the address of a link. */
  see(
    key: string,
    type: string,
    on: Readonly<Record<string, Actions>> | undefined,
    href: string | null,
  ): void;
  /** The end of a draw. `present` holds the keys that it draws. */
  settle(present: ReadonlySet<string>): void;
  /** A key or a pointer goes down in the surface. So no older press is still waiting for its release. */
  down(by: 'key' | 'pointer'): void;
  /** This control takes the press. A `sticky` press can send more than once, until the key is up. */
  begin(key: string, event: string, press?: { detail?: string; sticky?: boolean }): void;
  /** The control does not wait for a release any more. */
  end(key: string): void;
  /** The press is over. A click with no press before it, for example of a screen reader, can follow. */
  up(): void;
  /** What a press on this control does now. */
  check(key: string, event: string, request: PressRequest): Verdict;
  /** A press that goes on after a later draw. It must find the same action then. */
  hold(key: string, event: string, detail?: string): Press;
  /** This older press on `owner` can hold a value of the control `key`, from its own time or an older one. */
  canHold(owner: string, older: OlderPress, key: string): boolean;
  /**
   * A control shows a value that the person did not give it. Each press that sends this value must
   * wait, and it does not go on when it started before. The person ends this with another change.
   */
  replaced(key: string): void;
  changed(key: string): void;
}

export function createPressGuards(cooldownMs: () => number, drafts: Drafts): PressGuards {
  const guards = new Map<string, Guard>();
  let isPointerDown = false;
  let draw = 0;
  /** The drafts that can explain a change, by the draw of the old action and by their new texts. */
  const movable = new Map<number, ReadonlyMap<string, readonly Draft[]>>();
  /** The answers of `follow` in this draw. Many values of a list ask the same. */
  const followers = new Map<string, readonly Follower[]>();
  /** The controls that show a value of another author since the last look at the presses, and the time. */
  const stale = new Set<string>();
  let staleAt = -Infinity;

  // A monotonic clock. The clock on the wall can jump, and then a wait never ends or never starts.
  const now = (): number => performance.now();
  const isWaiting = (since: number): boolean => now() - since < cooldownMs();
  const isActive = (slot: Slot | undefined): slot is Slot =>
    slot !== undefined && (slot.actions !== null || slot.href !== null);

  const listMovable = (since: number, to: string): readonly Draft[] => {
    const known = movable.get(since);
    if (known) {
      return known.get(to) ?? [];
    }
    const byText = new Map<string, Draft[]>();
    for (const draft of drafts.all()) {
      const { given, waited } = draft;
      if (!draft.place || !(hasMovedSince(draft, since) || given.length > 0 || waited.length > 0)) {
        continue;
      }
      const texts = [...given, ...waited].map(({ storedText }) => storedText);
      for (const name of new Set([...textsOf(drawnOf(draft)), ...texts])) {
        const list = byText.get(name);
        if (list) list.push(draft);
        else byText.set(name, [draft]);
      }
    }
    movable.set(since, byText);
    return byText.get(to) ?? [];
  };

  /** The drafts that went from one value to another one after that draw. */
  const follow =
    (key: string, since: number) =>
    (a: Json | undefined, b: Json | undefined): readonly Follower[] => {
      const from = draftText(a);
      const to = draftText(b);
      // An empty text, no choice and "off" have the same text, but they are of different controls.
      const empty = from === to ? (a ?? b ?? null) : undefined;
      const ask = (draft: Draft, isOwn: boolean): readonly Follower[] => {
        const isOther = empty !== undefined && !isSameData(drawnOf(draft).stored, empty);
        const by = isOther ? null : followedBy(draft, since, from, to, isOwn);
        const shown = newestOf(draft) ?? drawnOf(draft);
        const isSure = drafts.isInEvent(draft) || !(isFlag(from) && isFlag(to));
        return by ? [{ id: draft.id, by, shownBy: shown.by, shownAt: shown.at, isSure }] : [];
      };
      const name = JSON.stringify([since, from, to, empty]);
      const found = followers.get(name) ?? listMovable(since, to).flatMap((draft) => ask(draft, false));
      followers.set(name, found);
      // Only the control itself follows a value with no place.
      const own = drafts.get(key);
      return own && !found.some(({ id }) => id === own.id) ? [...found, ...ask(own, true)] : found;
    };

  const end = (key: string) => {
    const guard = guards.get(key);
    if (guard) {
      guard.press = null;
    }
  };

  const hold = (key: string, event: string, detail = '', sticky = false): Press => {
    const slot = guards.get(key)?.slots.get(event);
    const { swaps = 0, renewals = 0 } = slot ?? {};
    return { event, detail, sticky, swaps, renewals, isEmpty: !isActive(slot), isOld: false };
  };

  const isSame = (press: Press, event: string, detail: string, slot: Slot | undefined): boolean => {
    const { swaps = 0, renewals = 0 } = slot ?? {};
    if (press.event !== event || press.detail !== detail || press.swaps !== swaps) {
      return false;
    }
    // The person works on a value for a long time before a commit. A newer version of the data in
    // the meantime is no reason to lose that work, and the host still compares the version.
    const isOld = press.isOld || press.renewals !== renewals || (press.isEmpty && isActive(slot));
    return event === 'commit' || !isOld;
  };

  const compareSlot = (key: string, slot: Slot): Comparison => {
    const { last, actions, href } = slot;
    if (!last) {
      // An event can exist only while a draft has text. Then typing the text is what adds it.
      const own = drafts.get(key);
      const drawn = own && hasMovedSince(own, draw - 1) ? drawnOf(own) : null;
      return drawn?.by === 'person' ? only('none', drawn.at) : only('swap');
    }
    if (last.href !== href) {
      return only('swap');
    }
    return compareActions(last.actions, actions ?? [], follow(key, slot.seenIn));
  };

  /** True when the action moved like a draft, but that can be chance. */
  const apply = (
    slot: Slot,
    { change, typedAt, writtenAt, copies, isUnclear }: Comparison,
  ): boolean => {
    if (change === 'swap') {
      slot.swaps += 1;
      slot.swappedAt = now();
      slot.since = draw;
      slot.copies.clear();
      return false;
    }
    if (change === 'renewed') {
      slot.renewals += 1;
      slot.swappedAt = now();
    } else if (change === 'replaced') {
      slot.renewals += 1;
      slot.replacedAt = now();
    }
    if (writtenAt > slot.typedAt) slot.replacedAt = Math.max(slot.replacedAt, writtenAt);
    noteTyping(slot, typedAt);
    if (isUnclear) slot.since = draw;
    let isGuess = false;
    for (const copy of copies) {
      const name = JSON.stringify(copy.path);
      const isSure = copy.isSure || slot.copies.get(name)?.id === copy.id;
      slot.copies.set(name, { ...copy, isSure });
      isGuess ||= !isSure;
    }
    return isGuess;
  };

  /** The person changed a value of this action, so the next press means the new one. */
  const noteTyping = (slot: Slot, at: number) => {
    slot.typedAt = Math.max(slot.typedAt, at);
    if (at >= slot.replacedAt) slot.replacedAt = -Infinity;
  };

  /** A copy goes with each move of its draft. A value that stays behind is not a copy. */
  const checkCopies = (slot: Slot, actions: Actions) => {
    for (const [name, { path, id }] of slot.copies) {
      const draft = drafts.withId(id);
      if (draft && !hasMovedSince(draft, slot.seenIn)) {
        continue;
      }
      const text = draftText(valueAt(actions, path));
      if (!draft || !shows(drawnOf(draft), text)) slot.copies.delete(name);
    }
  };

  /** The presses that send the value of these controls: `submit` of a field, and each one with a copy. */
  const pressesWith = (keys: ReadonlySet<string>): { guard: Guard; event: string; slot: Slot }[] => {
    const ids = new Set(Array.from(keys, (key) => drafts.get(key)?.id));
    ids.delete(undefined);
    return Array.from(guards).flatMap(([owner, guard]) => {
      const isOwn = keys.has(owner) || ids.has(drafts.get(owner)?.id);
      return Array.from(guard.slots)
        .filter(([event, { copies }]) =>
          isOwn ? event === 'submit' : Array.from(copies.values()).some(({ id }) => ids.has(id)),
        )
        .map(([event, slot]) => ({ guard, event, slot }));
    });
  };

  /** The person holds this press now, and it started on another value. */
  const spoil = (guard: Guard, event: string) => {
    if (guard.press?.event === event) guard.press = { ...guard.press, isOld: true };
  };

  /** One draw can replace the values of many controls. So the presses learn it together, before the next one. */
  const settleReplaced = () => {
    if (stale.size === 0) return;
    for (const { guard, event, slot } of pressesWith(stale)) {
      slot.replacedAt = Math.max(slot.replacedAt, staleAt);
      spoil(guard, event);
    }
    stale.clear();
  };

  /** Put the newest value of each draft in the actions, because that is what the person sees. */
  const bringUpToDate = (key: string, event: string, slot: Slot, request: PressRequest): Verdict => {
    const { shown, older, immediate = false, isEdit = false } = request;
    if (!slot.actions) {
      return NOTHING;
    }
    const old = older?.isElsewhere ? older.actions : slot.actions;
    let actions = old;
    let isRepeated = false;
    const own = drafts.get(key)?.id;
    const holds = new Set<string>();
    /** The drafts with a copy that only the next draw of the host can bring up to date. */
    const open = new Set<string>();
    for (const { path, id, isSure } of slot.copies.values()) {
      const draft = drafts.withId(id);
      const newest = newestOf(draft);
      const then = older?.unclear.find((item) => item.id === id);
      const isOwn = id === own;
      if (!isSure || (isEdit && !isOwn && isChoice(draft))) {
        const wanted = then ? draftText(then.value) : newest?.storedText;
        if (draft && newest && drawnOf(draft).storedText !== wanted) open.add(id);
        continue;
      }
      holds.add(id);
      const before = then ? then.value : older && valueAt(older.actions, path);
      // The control shows the older value of the host again, but the answer to the person can still come.
      const isOpen =
        isEdit && older && draft && !newest && !drafts.isPassed(draft, draftText(before));
      let value: Json | undefined = newest?.stored;
      if (isOwn && shown !== undefined) {
        value = shown;
      } else if (older?.changed.has(id) || isOpen) {
        value = before;
      } else if (!newest) {
        value = valueAt(old, path);
      }
      const text = draftText(value);
      const isGone =
        newest?.by === 'press' &&
        newest.storedText === text &&
        text !== draftText(valueAt(old, path)) &&
        takesDraft(old, id);
      if (older ? then?.isGone : isGone) isRepeated = true;
      actions = setAt(actions, path, value) as Actions;
    }
    // This text went out with an older press. The next one must not send its empty place, unless the
    // person gave this press something new.
    if (isRepeated && (older || !(immediate || hasNewValue(old)))) {
      return { refused: 'action_cooldown' };
    }
    // The event holds the value of its own control, so that one needs no copy.
    if (own !== undefined && sendsValue(actions)) {
      holds.add(own);
    }
    /** The draft moved while this action was here, so the action shows if it holds a copy. */
    const isAnswered = (id: string): boolean =>
      holds.has(id) || (!open.has(id) && (drafts.withId(id)?.movedIn ?? -1) > slot.since);
    /** The same for an older press. Later draws can also show its value in another way. */
    const isOver = ({ id, isOwn, isGone, value, isChoice: isOtherRecord }: Unclear, by: OlderPress): boolean => {
      const draft = drafts.withId(id);
      if (isAnswered(id) || by.isElsewhere || !draft) {
        return isAnswered(id) || (by.isElsewhere && isOtherRecord);
      }
      // The host shows another value for good, so an edit takes that one. Only its own text stays.
      const text = draftText(value);
      const isPassed = by.isEdit && !isOwn && drafts.isPassed(draft, text);
      return isPassed || (!isGone && isDrawn(draft, text, old));
    };
    const unclear = older
      ? older.unclear.filter((item) => !isOver(item, older))
      : listUnclear(old, event, own, slot.copies, isAnswered).map((item) =>
          isEdit && !item.isOwn && isChoice(drafts.withId(item.id)) ? { ...item, places: null, isChoice: true } : item,
        );
    return { refused: null, actions, holds: Array.from(holds), unclear };
  };

  const isChoice = (draft: Draft | undefined): boolean =>
    draft !== undefined && CHOICES.has(guards.get(draft.key)?.type ?? '');

  /** The host draws this text of the draft now. So an action with a copy of it shows it too. */
  const isDrawn = (draft: Draft, text: string, actions: Actions): boolean =>
    drawnOf(draft).storedText === text || (draft.isUnbound && isStored(actions, draft.id, text));

  /** The control never shows this value, but the action does. */
  const isStored = (actions: Actions, id: string, text: string): boolean =>
    text !== NO_TEXT && findTexts(actions, id, [text]).found.length > 0;

  /** These actions take a value away that the person gave after the last press on them. */
  const hasNewValue = (actions: Actions): boolean =>
    drafts.all().some((draft) => newestOf(draft)?.by === 'person' && takesDraft(actions, draft.id));

  /** The drafts with a newer value than the host draws. The action can hold a copy of the old one. */
  const listUnclear = (
    actions: Actions,
    event: string,
    own: string | undefined,
    copies: ReadonlyMap<string, Copy>,
    isAnswered: (id: string) => boolean,
  ): Unclear[] => {
    const unclear = new Map<string, Unclear>();
    for (const draft of drafts.all()) {
      const { id, isLate, isUnbound } = draft;
      const newest = newestOf(draft);
      const drawn = drawnOf(draft);
      if (!draft.place || !newest || isAnswered(id) || draft !== drafts.withId(id)) {
        continue;
      }
      const isOwn = id === own;
      const isTaken = takesDraft(actions, id);
      // The person sees that this text went out already, also when the host never drew it.
      const isGone = isTaken && newest.by === 'press' && !hasNewValue(actions);
      if (newest.storedText === drawn.storedText && !isGone) {
        continue;
      }
      // The host had its time. Now only an action waits that would lose the text.
      if (isLate && !isTaken && !(isOwn && event === 'commit')) {
        continue;
      }
      const texts = textsOf(drawn);
      const { found, hasObject } = findTexts(actions, id, texts);
      // The resolver leaves out a value that the local state does not hold yet. So an object can miss it.
      const canHold = found.length > 0 || (hasObject && texts.includes(NO_TEXT));
      if (!canHold || (isUnbound && isStored(actions, id, newest.storedText))) {
        continue;
      }
      const copyAt = (path: Path) => copies.get(JSON.stringify(path));
      const isOther = (path: Path): boolean => {
        const copy = copyAt(path);
        return copy !== undefined && copy.isSure && copy.id !== id;
      };
      unclear.set(id, {
        id,
        isOwn,
        value: newest.stored,
        isOlder: found.some(
          ({ path, isNamed, isCommon }) =>
            !isOther(path) && (isNamed || !isCommon || copyAt(path)?.id === id),
        ),
        places: findPlaces(actions, id, texts, isOther),
        isChoice: false,
        isGone,
      });
    }
    return Array.from(unclear.values());
  };

  return {
    end,
    hold,

    canHold(owner, { actions, holds, unclear }, key) {
      const draft = drafts.get(key);
      if (!draft) {
        return false;
      }
      const { id, moves } = draft;
      const isWanted = [drafts.get(owner), ...unclear].some((item) => item?.id === id);
      return isWanted || holds.includes(id) || findTexts(actions, id, moves.flatMap(textsOf)).found.length > 0;
    },

    start(number) {
      settleReplaced();
      draw = number;
      movable.clear();
      followers.clear();
    },

    see(key, type, on, href) {
      const known = guards.get(key);
      const guard: Guard = known ?? { type, slots: new Map(), press: null, absentSince: null };
      // Another kind of control took this place, so a press can only mean the old one.
      const isOther = guard.type !== type;
      guard.type = type;
      guard.absentSince = null;
      guards.set(key, guard);

      const events = new Set([...guard.slots.keys(), ...Object.keys(on ?? {})]);
      if (href !== null) {
        events.add('open');
      }
      for (const event of events) {
        const list = on && Object.hasOwn(on, event) ? on[event] : undefined;
        let slot = guard.slots.get(event);
        if (!slot) {
          slot = {
            actions: null, href: null, last: null, seenIn: draw, since: draw, copies: new Map(),
            swaps: 0, renewals: 0, swappedAt: -Infinity, replacedAt: -Infinity, typedAt: -Infinity,
          };
          guard.slots.set(event, slot);
        }
        slot.actions = list && list.length > 0 ? list : null;
        slot.href = event === 'open' ? href : null;
        if (isOther) {
          apply(slot, only('swap'));
        }
        if (!isActive(slot)) {
          continue;
        }
        if (known && !isOther && apply(slot, compareSlot(key, slot))) {
          spoil(guard, event);
        }
        slot.last = { actions: slot.actions ?? [], href: slot.href };
        checkCopies(slot, slot.last.actions);
        slot.seenIn = draw;
      }
    },

    settle(present) {
      // A control can be absent for a draw and then come back with another action. So its guard
      // stays for the time of the wait. After that nobody can still mean the old action.
      for (const [key, guard] of guards) {
        if (present.has(key)) {
          continue;
        }
        if (guard.absentSince === null) {
          guard.absentSince = now();
        } else if (!isWaiting(guard.absentSince)) {
          guards.delete(key);
        }
      }
    },

    down(by) {
      for (const guard of guards.values()) {
        guard.press = null;
      }
      isPointerDown = by === 'pointer';
    },

    begin(key, event, { detail = '', sticky = false } = {}) {
      settleReplaced();
      const guard = guards.get(key);
      if (guard) {
        guard.press = hold(key, event, detail, sticky);
      }
    },

    up() {
      isPointerDown = false;
    },

    check(key, event, request) {
      const { held = false, byPointer = false, detail = '', immediate = false } = request;
      settleReplaced();
      const guard = guards.get(key);
      const slot = guard?.slots.get(event);
      const press = request.press ?? (held ? guard?.press : null);
      if (press) {
        if (press === guard?.press && !press.sticky) {
          end(key);
        }
        if (!isSame(press, event, detail, slot)) {
          return { refused: 'action_swapped' };
        }
      }
      if (!isActive(slot)) {
        return NOTHING;
      }
      if (byPointer && !press && isPointerDown) {
        return { refused: 'elsewhere' };
      }
      if (!immediate && (isWaiting(slot.swappedAt) || isWaiting(slot.replacedAt))) {
        return { refused: 'action_cooldown' };
      }
      return bringUpToDate(key, event, slot, request);
    },

    replaced(key) {
      stale.add(key);
      staleAt = now();
    },

    changed(key) {
      settleReplaced();
      for (const { slot } of pressesWith(new Set([key]))) noteTyping(slot, now());
    },
  };
}
