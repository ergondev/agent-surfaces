import { canonical, get, parseInternalPointer, type Json } from '../runtime/core.js';
import type { Action, Back } from '../runtime/surface.js';

/**
 * The values that a person gives to the controls, and what the host shows of them.
 *
 * A host stores a value and draws again. Some hosts do this at once. Others need a moment, for
 * example while an answer streams in, and in the meantime they draw the tree with an older value.
 * For the person both hosts are the same: a control keeps its new value, and a press sends it.
 *
 * A host works through the values in their order. So a value that it draws is the answer to the
 * oldest one that fits, and the newer ones are still on their way. A value that fits to none of them
 * is a change of the host itself, and the answer to the person is still on its way too.
 */

/** Who gave a control its value: the person in this control, a press on another one, or the host. */
export type Author = 'person' | 'press' | 'host';

/**
 * The time that a host has to show a new value. When it draws an older one in that time and nothing
 * else, that is its answer.
 */
export const LATE_MS = 1_000;

/** A slow host can still show an older value of the person after that time. */
export const FORGET_MS = 30_000;

/**
 * The microtasks after an event in which a draw is the answer to this event. A host can use some
 * promises before it draws. A draw from a timer never runs in between, and it can show old data.
 */
const ANSWER_STEPS = 64;

/** Enough for a host that answers each key late, and for a control that is absent for some draws. */
const MAX_VALUES = 256;
const MAX_MOVES = 64;
/** The limit for long texts, in characters. */
const MAX_SIZE = 1_000_000;

/**
 * One text for each value. An empty text, no choice, "off" and no value are the same draft, because
 * the resolver leaves out a value that the local state does not hold.
 */
export const draftText = (value: unknown): string => {
  if (typeof value === 'string') {
    return `"${value}`;
  }
  if (value === undefined || value === null || value === false) {
    return '"';
  }
  const items = Array.isArray(value) ? value : [value];
  if (items.length === 0) {
    return '"';
  }
  // No control holds a nested value. An action can, and without any limit for its depth.
  return items.some((item) => typeof item === 'object') ? NESTED : canonical(value);
};
const NESTED = '{';
export const NO_TEXT = draftText(null);
const YES_TEXT = draftText(true);

/** Many values in a surface are only on or off. So two of them can easily change at the same time. */
export const isFlag = (text: string): boolean => text === NO_TEXT || text === YES_TEXT;

/** The letters and digits of a text, without capitals, spaces and signs. */
const plainText = (value: Json): string =>
  draftText(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/**
 * A host can store a value in its own form: a list in another order, and a typed text for example as
 * `ABC` for ` abc`, or as `10.00` for 10. An id has no other form, because `r-1` and `r1` are two rows.
 */
function isSameInForm(first: Json, second: Json, isText: boolean): boolean {
  if (Array.isArray(first) && Array.isArray(second)) {
    const [a, b] = [first, second].map((list) => JSON.stringify(list.map(draftText).sort()));
    return a === b;
  }
  if (!isText || plainText(first) === '') {
    return false;
  }
  const [a, b] = [Number(first), Number(second)];
  return Number.isFinite(a) && Number.isFinite(b) ? a === b : plainText(first) === plainText(second);
}

/** The place in the local state where a control keeps its value, and the part of the value there. */
export interface Place {
  readonly path: string;
  readonly from: readonly string[];
}

/** A value of a control, and the same value at the place where the control stores it. */
interface Value {
  readonly value: Json;
  readonly text: string;
  readonly stored: Json;
  readonly storedText: string;
  readonly by: Author;
  /** The time when the person, the press or the host gave it. */
  readonly at: number;
  /** The time when the host heard about it. An event can wait for a draw first. */
  readonly sentAt: number;
}

interface Drawn extends Value {
  readonly draw: number;
  /** The text in the form of the tree, for example `10.50` for the number 10.5. */
  readonly rawText: string;
  /** The host drew exactly a value that the control had already. */
  readonly isEcho: boolean;
  /** The state can hold no value then, and the control shows a default one. */
  canBeUnset: boolean;
}

/** Where a value that the host draws comes from. */
type Origin = Pick<Drawn, 'by' | 'at' | 'isEcho'>;
const originOf = ({ by, at }: Value): Origin => ({ by, at, isEcho: false });

export interface Draft {
  readonly key: string;
  /** Two controls with the same place share their value, so they share this id. */
  readonly id: string;
  readonly place: Place | null;
  /** The host never showed a value here. The document can store it and show it at another place. */
  isUnbound: boolean;
  /** What the host drew, oldest first. */
  readonly moves: Drawn[];
  /** The last draw with a value that came from the person or from a press. */
  movedIn: number;
  /** The values that the host did not draw yet, oldest first. */
  given: Value[];
  /** The same list at the start of the last draw, when that draw did not change the text. */
  waited: readonly Value[];
  givenAt: number;
  /** The host drew the text of the newest value. So the next value that nobody gave is its own. */
  isReached: boolean;
  /** A press sent the newest value. So the next value that nobody gave is the answer to that press. */
  isSent: boolean;
  /** The host drew an older value after the newest one. */
  isStale: boolean;
  /** The time for an answer is over. */
  isLate: boolean;
  /** The control shows the value of the host again. */
  isOver: boolean;
  turn: number;
  /** The host saves the value now, so its old value on the screen is not the answer. */
  isSaving: boolean;
  /** The event with the newest value waits for a draw. So the host does not know the value yet. */
  isUnsent: boolean;
  /** The person types this value letter by letter. */
  isText: boolean;
}

/** What the host draws in a control now. */
export interface Shown {
  readonly value: Json;
  /** The same value as the tree holds it. */
  readonly raw: Json | undefined;
  /** The tree holds no value for this control. */
  readonly isMissing: boolean;
  readonly place: Place | null;
  readonly isSaving: boolean;
  /** The person types this value letter by letter, and it can stay in its box after the time. */
  readonly isText: boolean;
}

export interface Drafts {
  /** A new draw starts. `isAgain` is true when it only repeats the last tree of the host. */
  start(isAgain?: boolean): number;
  /**
   * The host draws this in a control now. True when the control loses the value of the person and
   * shows an older one of the host again. A field keeps its text until `end`.
   */
  see(key: string, shown: Shown): boolean;
  /** The end of the values of this draw. `present` holds the keys that it draws. */
  settle(present: ReadonlySet<string>): void;
  /**
   * An accepted event changed the value of its own control, or the places in `back`. The result
   * holds the controls whose place it wrote, by their key.
   */
  give(event: GivenEvent): Map<string, Write>;
  /** An event that waited is over. If its value is still the newest one, the host gets its time now. */
  release(key: string, value: Json): void;
  /** The newest value of a control, while the host still draws an older one. */
  newest(key: string): { readonly value: Json } | null;
  /** The answer to the newest value is still on its way. */
  isWaiting(key: string): boolean;
  /** The host shows a value that a field must take over, and no newer one is on its way. */
  isNews(key: string): boolean;
  /** The host never showed a value here, so the field keeps the text of the person. */
  isUnbound(key: string): boolean;
  /** A field shows the text of the host again. False when this text comes from the person. */
  end(key: string): boolean;
  get(key: string): Draft | undefined;
  /** The draft with this id. When two controls share it, the one with the newest value that still waits. */
  withId(id: string): Draft | undefined;
  all(): readonly Draft[];
  /** The host draws now, inside the event that gave the newest value. So nothing else moved by chance. */
  isInEvent(draft: Draft): boolean;
  /**
   * The host will not show this text of the control any more. It works in the order of the events, so
   * it went past a value when it draws a later one of any control. It can also draw the newest value
   * of this control, or a new one of its own, for the whole time. A control without text that shows
   * the older value again was refused. A text can still come, because a busy host draws old data too.
   */
  isPassed(draft: Draft, storedText: string): boolean;
  destroy(): void;
}

/** What an accepted event wrote at the place of a control. */
export interface Write {
  readonly value: Json;
  readonly by: Author;
  /** The control had another value before. */
  readonly isChange: boolean;
}

export interface GivenEvent {
  readonly key: string;
  /** The event sends the value of the control. Any other event is a press. */
  readonly isValue: boolean;
  /** The control had this value already when the event started to wait for a draw. */
  readonly isKnown?: boolean;
  /** The event starts to wait now. */
  readonly isHeld?: boolean;
  readonly value: Json;
  readonly back: readonly Back[];
  /** The ids of the drafts that went out with this press. */
  readonly sent?: readonly string[];
}

const lastOf = <T>(list: readonly T[]): T | undefined => list[list.length - 1];

function findLast<T>(list: readonly T[], fits: (item: T) => boolean): T | undefined {
  let at = list.length - 1;
  while (at >= 0 && !fits(list[at]!)) at -= 1;
  return list[at];
}

/** The newest value of a control, while the host still draws an older one. */
export const newestOf = (draft: Draft | undefined): Value | undefined =>
  !draft || draft.isOver ? undefined : lastOf(draft.given);
export const drawnOf = (draft: Draft): Drawn => lastOf(draft.moves)!;

const drawnIn = (draft: Draft, draw: number): Drawn | undefined =>
  findLast(draft.moves, (move) => move.draw <= draw);

/** The texts that a copy can have when the host draws this value in the control. */
export const textsOf = ({ storedText, rawText, canBeUnset }: Drawn): readonly string[] =>
  canBeUnset ? [storedText, rawText, NO_TEXT] : [storedText, rawText];
export const shows = (drawn: Drawn, copy: string): boolean => textsOf(drawn).includes(copy);

/** A press removed the value from the state. */
const isUnset = ({ by, stored }: Value): boolean => by === 'press' && stored === null;

/** The host drew another value in this control after that draw. */
export const hasMovedSince = (draft: Draft, draw: number): boolean => drawnOf(draft).draw > draw;

/**
 * A value of an action went from the text `from` to the text `to` after that draw. When it is a copy
 * of this draft, tell who changed it. A copy moves in the same draw as its draft. `isOwn` is true for
 * an action of the control itself.
 */
export function followedBy(
  draft: Draft,
  draw: number,
  from: string,
  to: string,
  isOwn: boolean,
): Author | null {
  const now = drawnOf(draft);
  const before = drawnIn(draft, draw);
  if (!before) {
    return null;
  }
  if (now !== before) {
    // The control and its own action can have different default values, for example `10 EUR` and 10.
    const isDefault = isOwn && before.canBeUnset && now.by === 'person' && !isFlag(to);
    return (shows(before, from) || isDefault) && shows(now, to) ? now.by : null;
  }
  if (!draft.isUnbound) {
    // The state changed and the text did not. The default text of the control is the same, or the
    // person typed a letter and removed it.
    const reason = draft.waited.find((value) =>
      to === NO_TEXT && from !== NO_TEXT
        ? isUnset(value)
        : value.storedText === to && to === now.storedText,
    );
    return reason && shows(now, from) ? reason.by : null;
  }
  const isFrom =
    from === NO_TEXT || from === now.storedText || draft.given.some((old) => old.storedText === from);
  const given = findLast(draft.given, ({ storedText }) => storedText === to);
  return isFrom && given ? given.by : null;
}

/**
 * The place where a control stores its value: the path that one of its events fills with the new
 * value. `change` comes first, because it stores each step. One event can fill more than one path.
 * Then the one that another action writes too is the draft, for example to empty it.
 */
export function findPlace(
  on: Readonly<Record<string, readonly Action[]>> | undefined,
  isWritten: (path: string) => boolean,
): Place | null {
  for (const event of ['change', 'commit', 'select']) {
    const found: Place[] = [];
    for (const action of (on && Object.hasOwn(on, event) && on[event]) || []) {
      if (!('set' in action)) {
        continue;
      }
      for (const hole of action.holes ?? []) {
        const at = parseInternalPointer(hole.at);
        const from = parseInternalPointer(hole.from);
        const entry = at?.[0] === 'set' && at[2] === 'value' ? action.set[Number(at[1])] : undefined;
        if (at && entry && from?.[0] === 'value') {
          const rest = at.slice(3).map((name) => `/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`);
          found.push({ path: entry.path + rest.join(''), from });
        }
      }
    }
    if (found.length > 0) {
      return (found.length > 1 && found.find((place) => isWritten(place.path))) || found[0]!;
    }
  }
  return null;
}

/** The value that these writes leave at `path`, or undefined when they do not touch it. */
export function writtenAt(path: string, writes: readonly { path: string; set: Json }[]): Json | undefined {
  let result: Json | undefined;
  for (const write of writes) {
    if (write.path === path) {
      result = write.set;
    } else if (path.startsWith(`${write.path}/`)) {
      const rest = parseInternalPointer(path.slice(write.path.length));
      result = (rest && get(write.set, rest)) ?? null;
    }
  }
  return result;
}

/**
 * These actions take the draft at `path` away. They write another value there than the one of their
 * own event, for example an empty text after they sent the old one.
 */
export function takesDraft(actions: readonly Action[], path: string): boolean {
  let isTaken = false;
  for (const action of actions) {
    if (!('set' in action)) {
      continue;
    }
    action.set.forEach((entry, i) => {
      if (entry.path !== path && !path.startsWith(`${entry.path}/`)) return;
      const at = `/set/${i}/value${path.slice(entry.path.length)}`;
      isTaken = !action.holes?.some((hole) => hole.at === at && hole.from.startsWith('/value'));
    });
  }
  return isTaken;
}

/**
 * Collect every target path in `action.set` where `takesDraft([action], path)` is true,
 * indexing `set` entries and value holes once so large `set` lists stay linear.
 */
export function collectTakenDraftPaths(action: Action, out: Set<string>): void {
  if (!('set' in action) || action.set.length === 0) return;
  const lastIndexByPath = new Map<string, number>();
  for (let i = 0; i < action.set.length; i++) {
    lastIndexByPath.set(action.set[i]!.path, i);
  }
  const valueHoles = new Set<string>();
  if (action.holes) {
    for (const hole of action.holes) {
      if (hole.from.startsWith('/value')) valueHoles.add(hole.at);
    }
  }
  for (const path of lastIndexByPath.keys()) {
    let bestIdx = lastIndexByPath.get(path)!;
    let bestPath = path;
    for (let slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1)) {
      const prefix = path.slice(0, slash);
      const idx = lastIndexByPath.get(prefix);
      if (idx !== undefined && idx > bestIdx) {
        bestIdx = idx;
        bestPath = prefix;
      }
    }
    const at = `/set/${bestIdx}/value${path.slice(bestPath.length)}`;
    if (!valueHoles.has(at)) out.add(path);
  }
}

export function createDrafts(onExpire: () => void): Drafts {
  const drafts = new Map<string, Draft>();
  let byId = new Map<string, Draft[]>();
  let draw = 0;
  let isAgain = false;
  let turn = 0;
  let answerSteps = 0;
  /** The host answered all events that it heard until this time. */
  let answeredAt = -Infinity;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;

  const now = (): number => performance.now();
  const isWaiting = (draft: Draft): boolean => newestOf(draft) !== undefined && !draft.isLate;
  const isInEvent = (draft: Draft): boolean => draft.turn === turn;

  const withId = (id: string): Draft | undefined => {
    const timeOf = (draft: Draft): number => newestOf(draft)?.at ?? -Infinity;
    return byId.get(id)?.reduce((best, draft) => (timeOf(draft) > timeOf(best) ? draft : best));
  };

  const read = (place: Place | null, value: Json, by: Author): Value => {
    const stored = place ? (get({ value }, [...place.from]) ?? null) : value;
    const at = now();
    return { value, text: draftText(value), stored, storedText: draftText(stored), by, at, sentAt: at };
  };

  /** The value of a control when its place gets `stored`. Null when it does not follow from that. */
  const fromPlace = ({ from }: Place, stored: Json): { readonly value: Json } | null => {
    if (from.length === 1) {
      return { value: stored };
    }
    // The one choice of a list or of a menu.
    return from.length === 2 && from[1] === '0' ? { value: stored === null ? [] : [stored] } : null;
  };

  const nextStep = () => {
    answerSteps -= 1;
    if (answerSteps > 0) queueMicrotask(nextStep);
    else turn += 1;
  };

  /** The host hears about the newest value now. */
  const startTime = (draft: Draft) => {
    draft.givenAt = now();
    draft.isStale = draft.isLate = draft.isOver = draft.isUnsent = false;
    draft.turn = turn;
    if (answerSteps === 0) queueMicrotask(nextStep);
    answerSteps = ANSWER_STEPS;
  };

  /** False when the control has this value already. */
  const add = (draft: Draft, value: Value, isHeld = false): boolean => {
    if ((newestOf(draft) ?? drawnOf(draft)).text === value.text) {
      return false;
    }
    draft.given.push(value);
    let size = draft.given.reduce((sum, item) => sum + item.text.length, 0);
    while (draft.given.length > 1 && (draft.given.length > MAX_VALUES || size > MAX_SIZE)) {
      size -= draft.given.shift()!.text.length;
    }
    draft.isReached = draft.isSent = false;
    draft.isSaving = false; // Only a draw after this value can tell that the host saves it.
    startTime(draft);
    if (isHeld) {
      draft.isUnsent = true;
      draft.turn = -1;
    }
    return true;
  };

  /** Match what the host draws with the values that wait for their answer. */
  const take = (draft: Draft, next: Value, { isSaving, isText }: Shown): Origin => {
    const { isSaving: wasSaving, isReached: wasReached } = draft;
    const ofHost: Origin = { by: 'host', at: next.at, isEcho: false };
    draft.isSaving = isSaving;
    const age = now() - draft.givenAt;
    if (age >= FORGET_MS) {
      // A field can still show the last text.
      draft.given = isText && !draft.isOver ? draft.given.slice(-1) : [];
    }
    const { given } = draft;
    const newest = lastOf(given);
    draft.isReached = newest?.text === next.text;
    if (!newest) {
      return ofHost;
    }
    const drawn = drawnOf(draft);
    const isMoved = next.text !== drawn.text;
    if (isMoved) {
      const exact = given.findIndex(({ text }) => text === next.text);
      if (exact === -1 && (wasReached || draft.isSent)) {
        draft.given = [];
        return ofHost;
      }
      const index = exact === -1 ? findAnswered(draft, next.value, isText) : exact;
      if (index !== -1) {
        // The newer values get more time.
        draft.given = given.slice(index + 1);
        draft.givenAt = now();
        draft.isStale = draft.isLate = false;
        if (!isText) draft.isOver = false;
        const answered = given[index]!;
        // Only the local state has one order. The data can come from more than one place.
        if (draft.place) answeredAt = Math.max(answeredAt, answered.sentAt);
        return { ...originOf(answered), isEcho: exact !== -1 };
      }
    }
    if (!isAgain) draft.isStale = true;
    if (isSaving || draft.isUnsent) {
      return ofHost;
    }
    // A draw inside the event answers it, whatever it shows. An old value means that the host refused
    // the new one. Only a text stays: a host can also draw old data to show that it is busy, and then
    // the person would lose the letters.
    if (!isText && (isInEvent(draft) || wasSaving)) {
      draft.given = [];
    } else if (wasSaving || (draft.isStale && age >= LATE_MS)) {
      draft.isLate = true;
      // A field shows the last text of the person until the person leaves it. But when the host drew a
      // new text of its own after it, that one is the answer.
      const isAnswered = isMoved || (drawn.by === 'host' && drawn.at > draft.givenAt);
      const isEmptied = newest.by === 'press' && !draft.isUnbound;
      if (!isText || isAnswered || isEmptied) draft.isOver = true;
    }
    return ofHost;
  };

  /**
   * The value that the host answers with another one: any value inside the event, a default one after
   * a press that removed the value, or the same value in the form that the host stores.
   */
  const findAnswered = (draft: Draft, answer: Json, isText: boolean): number =>
    isInEvent(draft)
      ? draft.given.length - 1
      : draft.given.findIndex((item) => isUnset(item) || isSameInForm(item.value, answer, isText));

  const watchExpiry = () => {
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    const waiting = Array.from(drafts.values()).filter(
      (draft) => isWaiting(draft) && draft.isStale && !draft.isSaving && !draft.isUnsent,
    );
    if (waiting.length === 0) {
      return;
    }
    const first = Math.min(...waiting.map(({ givenAt }) => givenAt));
    expiryTimer = setTimeout(
      () => {
        expiryTimer = null;
        onExpire();
      },
      Math.max(0, first + LATE_MS - now()),
    );
  };

  return {
    withId,
    start(isRepeated = false) {
      isAgain = isRepeated;
      return (draw += 1);
    },

    see(key, shown) {
      const known = drafts.get(key);
      // A control can lose its events for a time, for example while it is locked.
      const nextPlace = shown.place ?? known?.place ?? null;
      const id = nextPlace?.path ?? `@${key}`;
      const next = read(nextPlace, shown.value, 'host');
      const isPart = nextPlace !== null && nextPlace.from.length > 1;
      const rawText = shown.raw === undefined || isPart ? next.storedText : draftText(shown.raw);
      if (!known || known.id !== id) {
        drafts.set(key, {
          key, id, place: nextPlace, isUnbound: shown.isMissing, isSaving: shown.isSaving,
          moves: [{ ...next, rawText, draw, isEcho: false, canBeUnset: true }], movedIn: -1,
          given: [], waited: [], givenAt: 0,
          isReached: false, isSent: false, isStale: false, isLate: false, isOver: false,
          isUnsent: false, isText: shown.isText, turn: -1,
        });
        return false;
      }
      const last = newestOf(known);
      const { given } = known;
      const origin = take(known, next, shown);
      const isMoved = next.text !== drawnOf(known).text;
      known.waited = isMoved ? [] : given;
      known.isText = shown.isText;
      if (!shown.isMissing) known.isUnbound = false;
      if (isMoved) {
        known.moves.push({ ...next, ...origin, rawText, draw, canBeUnset: origin.by !== 'person' });
        if (known.moves.length > MAX_MOVES) known.moves.shift();
        if (origin.by !== 'host') known.movedIn = draw;
      } else if (given.some(isUnset)) {
        drawnOf(known).canBeUnset = true;
      }
      const isLost = last !== undefined && last.text !== next.text && !newestOf(known);
      return isLost && origin.by === 'host' && !shown.isText;
    },

    settle(present) {
      byId = new Map();
      for (const draft of drafts.values()) {
        if (!present.has(draft.key)) drafts.delete(draft.key);
        else byId.set(draft.id, [...(byId.get(draft.id) ?? []), draft]);
      }
      watchExpiry();
    },

    give({ key, isValue, isKnown = false, isHeld = false, value, back, sent = [] }) {
      const writes = new Map<string, Write>();
      const sender = drafts.get(key);
      const own = sender && isValue ? read(sender.place, value, 'person') : null;
      if (sender && own && !isKnown) add(sender, own, isHeld);
      for (const draft of drafts.values()) {
        if (sent.includes(draft.id)) draft.isSent = true;
        const stored = draft.place ? writtenAt(draft.place.path, back) : undefined;
        const next = stored === undefined ? null : fromPlace(draft.place!, stored);
        if (!next) {
          continue;
        }
        // An event stores its own value here. Any other text comes from the press, for example the
        // empty one after a commit that takes the text with it.
        const isOwn = draft.id === sender?.id && draftText(stored) === own?.storedText;
        if (isOwn && draft === sender) {
          continue;
        }
        const by = isOwn ? 'person' : 'press';
        const isChange = add(draft, read(draft.place, next.value, by));
        writes.set(draft.key, { value: next.value, by, isChange });
      }
      return writes;
    },

    release(key, value) {
      const draft = drafts.get(key);
      const newest = newestOf(draft);
      if (!draft?.isUnsent || newest?.text !== draftText(value)) return;
      draft.given[draft.given.length - 1] = { ...newest, sentAt: now() };
      startTime(draft);
    },

    newest(key) {
      const draft = drafts.get(key);
      return (draft && newestOf(draft)) ?? null;
    },
    isWaiting(key) {
      const draft = drafts.get(key);
      return draft !== undefined && isWaiting(draft);
    },
    isNews(key) {
      const draft = drafts.get(key);
      return !draft || draft.isOver || (!drawnOf(draft).isEcho && !isWaiting(draft));
    },
    isUnbound: (key) => drafts.get(key)?.isUnbound === true,
    end(key) {
      const draft = drafts.get(key);
      if (draft) draft.isOver = true;
      return !draft || drawnOf(draft).by !== 'person';
    },
    get: (key) => drafts.get(key),
    all: () => Array.from(drafts.values()),
    isInEvent,
    isPassed(draft, storedText) {
      const value = findLast(draft.given, (item) => item.storedText === storedText);
      if (!value || (draft.isUnsent && value === lastOf(draft.given))) return !value;
      const drawn = drawnOf(draft);
      const isNew = drawn.by === 'host' && drawn.at > draft.givenAt;
      const isRefused = draft.isOver && !draft.isText;
      return isRefused || answeredAt > value.sentAt || (draft.isLate && (draft.isReached || isNew));
    },

    destroy() {
      if (expiryTimer !== null) clearTimeout(expiryTimer);
      expiryTimer = null;
      drafts.clear();
      byId.clear();
    },
  };
}
