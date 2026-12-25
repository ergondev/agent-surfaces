// Deterministic core reducer for @ergondev/agent-surfaces: `reduce` and `view`. Pure: no clock, no random, no I/O.
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Op =
  { op: 'add' | 'replace'; path: string; value: Json } | { op: 'remove'; path: string } | { op: 'append'; path: string; value: string };
export interface SourceRef {
  source: string;
  params?: { [k: string]: Json };
}
export interface Err {
  code: string;
  message: string;
  retryable?: boolean;
  details?: { [k: string]: Json };
}
/** A position in one source. */
export interface At {
  epoch: string;
  seq: number;
}
/** The final outcome of one action. An error here is a late failure of an accepted action. `pending`: not final, the host still works on it (H3). */
export interface Settlement {
  actionId: string;
  revision?: string;
  error?: Err;
  pending?: true;
}
export type Link = 'connecting' | 'live' | 'polling' | 'reconnecting' | 'offline';
export type Frame =
  | { type: 'snapshot'; epoch: string; seq: number; value: Json; cursor?: string; settles?: Settlement[] }
  | { type: 'delta'; epoch: string; base: number; seq: number; ops: Op[]; cursor?: string; settles?: Settlement[] }
  /** Information only. The subscription stays open. */
  | { type: 'link'; state: Link }
  /** This connection ended. The core opens the next one. */
  | { type: 'lost'; retryAfterMs?: number }
  | { type: 'complete' }
  /** `clear` removes the last value, for example when access is revoked. */
  | { type: 'error'; error: Err; fatal: boolean; clear?: boolean };
/** The revision that the person saw, and a pointer to the thing that it protects. The core adds `own`: the ids of this person's other writes that can come after it (R8). */
export interface Expect {
  path: string;
  revision: string;
  own?: string[];
}
/** The core sets `epoch` when it sends: the epoch of the target source that it saw last. A host in a later run refuses the write (H9). It also sets `cancel`: writes that it gave up (R15). */
export interface Mutation {
  surfaceId: string;
  type: string;
  actionId: string;
  payload?: Json;
  target?: string;
  expect?: Expect;
  epoch?: string;
  cancel?: string[];
  timestamp?: string;
  source?: string;
  metadata?: { [k: string]: Json };
}
export interface MutationResult {
  ok: boolean;
  outcome: 'applied' | 'accepted' | 'rejected' | 'unknown';
  error?: Err;
  revision?: string;
  current?: Json;
  at?: At;
  readYourWrites?: true;
  status?: 'ok' | 'accepted' | 'ignored' | 'error';
  actionId?: string;
  data?: Json;
}
export interface Observer {
  (frame: Frame): void;
}
export interface SurfaceDataBindingV1 {
  subscribe(ref: SourceRef, observer: Observer, options?: { cursor?: string; awaiting?: string[] }): { close(): void };
  /** `on` is the source that `target` names. A host cannot resolve an alias, because the alias is local to the document. */
  mutate(mutation: Mutation, on?: SourceRef): Promise<MutationResult>;
  signal?(ref: SourceRef, value: Json): void;
}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const FAIL = Symbol('op failed');
export const MAX_POINTER_DEPTH = 64;
export const MAX_VALUE_DEPTH = 64;
export const MAX_OWN_EDITS = 256;
const VALID_LINKS = new Set<string>(['connecting', 'live', 'polling', 'reconnecting', 'offline']);
const VALID_OUTCOMES = new Set<string>(['applied', 'accepted', 'rejected', 'unknown']);
const VALID_OPS = new Set<string>(['add', 'replace', 'remove', 'append']);

export const isObj = (v: unknown): v is { [k: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const index = (s: string, max: number) => (/^(0|[1-9][0-9]{0,8})$/.test(s) && Number(s) <= max ? Number(s) : -1);
const isWhole = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.floor(v) === v && v >= 0 && v <= 9007199254740991;

function isValidErr(v: unknown): boolean {
  if (!isObj(v)) return false;
  if (typeof v['code'] !== 'string' || typeof v['message'] !== 'string') return false;
  if (v['retryable'] !== undefined && v['retryable'] !== null && typeof v['retryable'] !== 'boolean') return false;
  if (v['details'] !== undefined && v['details'] !== null && !isObj(v['details'])) return false;
  return true;
}

function isValidSettlement(v: unknown): boolean {
  if (!isObj(v) || typeof v['actionId'] !== 'string') return false;
  if (v['revision'] !== undefined && v['revision'] !== null && typeof v['revision'] !== 'string') return false;
  if (v['error'] !== undefined && v['error'] !== null && !isValidErr(v['error'])) return false;
  if (v['pending'] !== undefined && v['pending'] !== null && typeof v['pending'] !== 'boolean') return false;
  return true;
}

function isValidOp(v: unknown): v is Op {
  if (!isObj(v) || typeof v['op'] !== 'string' || typeof v['path'] !== 'string') return false;
  const kind = v['op'];
  if (!VALID_OPS.has(kind)) return false;
  if (kind === 'append') return typeof v['value'] === 'string';
  if (kind === 'add' || kind === 'replace') return has(v, 'value');
  return true;
}

export function isValidAt(v: unknown): v is At {
  return isObj(v) && typeof v['epoch'] === 'string' && v['epoch'].length > 0 && isWhole(v['seq']);
}

export function isValidMutationResult(v: unknown): v is MutationResult {
  if (!isObj(v)) return false;
  if (typeof v['outcome'] !== 'string' || !VALID_OUTCOMES.has(v['outcome'])) return false;
  if (v['at'] !== undefined && v['at'] !== null && !isValidAt(v['at'])) return false;
  if (v['revision'] !== undefined && v['revision'] !== null && typeof v['revision'] !== 'string') return false;
  if (v['error'] !== undefined && v['error'] !== null && !isValidErr(v['error'])) return false;
  if (v['readYourWrites'] !== undefined && v['readYourWrites'] !== null && typeof v['readYourWrites'] !== 'boolean') {
    return false;
  }
  return true;
}

export function isValidFrame(v: unknown): v is Frame {
  if (!isObj(v) || typeof v['type'] !== 'string') return false;
  switch (v['type']) {
    case 'link':
      return typeof v['state'] === 'string' && VALID_LINKS.has(v['state']);
    case 'lost':
      return (
        v['retryAfterMs'] === undefined ||
        v['retryAfterMs'] === null ||
        (typeof v['retryAfterMs'] === 'number' && Number.isFinite(v['retryAfterMs']) && v['retryAfterMs'] >= 0)
      );
    case 'complete':
      return true;
    case 'error':
      return (
        isValidErr(v['error']) &&
        typeof v['fatal'] === 'boolean' &&
        (v['clear'] === undefined || v['clear'] === null || typeof v['clear'] === 'boolean')
      );
    case 'snapshot':
      return (
        typeof v['epoch'] === 'string' &&
        isWhole(v['seq']) &&
        has(v, 'value') &&
        !exceedsDepth(v['value'], MAX_VALUE_DEPTH) &&
        (v['cursor'] === undefined || v['cursor'] === null || typeof v['cursor'] === 'string') &&
        (v['settles'] === undefined ||
          v['settles'] === null ||
          (Array.isArray(v['settles']) && v['settles'].every(isValidSettlement)))
      );
    case 'delta':
      return (
        typeof v['epoch'] === 'string' &&
        isWhole(v['base']) &&
        isWhole(v['seq']) &&
        Array.isArray(v['ops']) &&
        v['ops'].every(isValidOp) &&
        (v['cursor'] === undefined || v['cursor'] === null || typeof v['cursor'] === 'string') &&
        (v['settles'] === undefined ||
          v['settles'] === null ||
          (Array.isArray(v['settles']) && v['settles'].every(isValidSettlement)))
      );
    default:
      return false;
  }
}

export function exceedsDepth(value: unknown, maxDepth = MAX_VALUE_DEPTH): boolean {
  const stack: { node: unknown; depth: number }[] = [{ node: value, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (node === null || typeof node !== 'object') continue;
    if (depth >= maxDepth) return true;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item !== null && typeof item === 'object') stack.push({ node: item, depth: depth + 1 });
      }
    } else {
      for (const k of Object.keys(node)) {
        const item = (node as Record<string, unknown>)[k];
        if (item !== null && typeof item === 'object') stack.push({ node: item, depth: depth + 1 });
      }
    }
  }
  return false;
}

export function normalizeMutationOutcome(outcome: unknown): MutationResult['outcome'] {
  return typeof outcome === 'string' && VALID_OUTCOMES.has(outcome)
    ? (outcome as MutationResult['outcome'])
    : 'unknown';
}

export function parsePointer(p: string): string[] | null {
  if (p === '') return [];
  if (p[0] !== '/') return null;
  const parts = p.slice(1).split('/');
  if (parts.length > MAX_POINTER_DEPTH) return null;
  const out = parts.map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  return out.some((s) => UNSAFE.has(s)) ? null : out;
}
/** Parses an internal JSON pointer constructed by the resolver without the wire depth cap. */
export function parseInternalPointer(p: string): string[] | null {
  if (p === '') return [];
  if (p[0] !== '/') return null;
  const out = p.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  return out.some((s) => UNSAFE.has(s)) ? null : out;
}
export function get(doc: Json | undefined, path: string[]): Json | undefined {
  let cur: Json | undefined = doc;
  for (const k of path) {
    if (Array.isArray(cur)) {
      const i = index(k, cur.length - 1);
      if (i < 0) return undefined;
      cur = cur[i];
    } else if (isObj(cur) && has(cur, k)) cur = cur[k];
    else return undefined;
  }
  return cur;
}
function edit(node: Json, path: string[], i: number, op: Op, overlay: boolean): Json {
  if (i === path.length) {
    if (op.op === 'append') {
      if (overlay || typeof node !== 'string') throw FAIL; // R11: the frame can have the text already
      return node + op.value;
    }
    if (op.op === 'remove') throw FAIL;
    return op.value;
  }
  const k = path[i]!,
    last = i === path.length - 1;
  if (Array.isArray(node)) {
    if (overlay && !(last && op.op === 'add' && k === '-')) throw FAIL; // R11: another writer can move the row
    if (overlay && op.op === 'add') {
      // R11: a key goes in one time only. An object has no key that the core knows
      if (typeof op.value !== 'string' && typeof op.value !== 'number') throw FAIL;
      if (node.includes(op.value)) return node;
    }
    if (last && op.op === 'add') {
      const at = k === '-' ? node.length : index(k, node.length);
      if (at < 0) throw FAIL;
      return [...node.slice(0, at), op.value, ...node.slice(at)];
    }
    const at = index(k, node.length - 1);
    if (at < 0) throw FAIL;
    if (last && op.op === 'remove') return node.filter((_, j) => j !== at);
    const copy = node.slice();
    copy[at] = edit(node[at]!, path, i + 1, op, overlay);
    return copy;
  }
  if (!isObj(node)) throw FAIL;
  if (last && op.op === 'remove' && overlay && !has(node, k)) return node; // the row is already gone, so the overlay is satisfied
  if (last && op.op === 'add') return { ...node, [k]: op.value };
  if (!has(node, k)) throw FAIL;
  if (last && op.op === 'remove') {
    const { [k]: _gone, ...rest } = node;
    return rest;
  }
  return { ...node, [k]: edit(node[k]!, path, i + 1, op, overlay) };
}
/** Atomic: all operations apply or none does. */
export function applyOps(doc: Json, ops: readonly Op[], overlay = false): { ok: true; value: Json } | { ok: false } {
  let value = doc;
  try {
    for (const op of ops) {
      if (!isValidOp(op)) return { ok: false };
      const p = parsePointer(op.path);
      if (!p) return { ok: false };
      if ((op.op === 'add' || op.op === 'replace') && exceedsDepth(op.value, MAX_VALUE_DEPTH - p.length)) {
        return { ok: false };
      }
      value = edit(value, p, 0, op, overlay);
    }
    return { ok: true, value };
  } catch (e) {
    if (e === FAIL) return { ok: false };
    throw e;
  }
}

export type Reason = 'open' | 'lost' | 'gap' | 'bad_delta' | 'epoch' | 'settle' | 'params';
/** One own write that was sent. `path` is from its `expect`. `revision` is its result, when known. */
interface Edit {
  id: string;
  path?: string;
  revision?: string;
}
/** The own writes to one source, in the order of the clicks. Two aliases can show one source. `dropped`: the core gave them up, and the host possibly gets them later. */
interface Own {
  edits: Edit[];
  dropped: string[];
}
export interface SourceState {
  ref: SourceRef;
  sub: number;
  reason: Reason;
  attempt: number;
  epoch: string | null;
  seq: number;
  cursor: string | null; // the position of `value`, or null when the next frame must be a snapshot
  seen: At | null; // the position of the last good data frame. It stays when `epoch` is cleared
  has: boolean;
  value: Json;
  link: Link;
  error: Err | null;
  done: boolean;
  fatal: boolean; // the stream ended, or it ended with a fatal error
  fresh: boolean; // no data frame came yet in this subscription
  again: boolean; // read once more after the read that is in progress
  lists: boolean; // the last data frame had `settles`
  short: boolean; // a one-shot source: it sent `complete`
  missed: boolean; // a write ended in this subscription, and only `complete` shows that no later frame has it
}
export type Status = 'queued' | 'sending' | 'unknown' | 'waiting';
export interface Pending {
  mutation: Mutation;
  ops: Op[];
  status: Status;
  tries: number;
  epoch?: string | null; // the epoch of `seen` at the last send. Absent: it was never sent
  cancel?: string[]; // `dropped` at the last send
  held?: number | undefined; // `tries` at the last moment that did not count: no connection, or the host said that it still works on it
  armed?: boolean; // it waits for the first epoch of the source, and it has a timer
  at?: At | undefined;
  after?: number | undefined; // the proof: a position, or the first snapshot of a subscription later than `after`
  revision?: string | undefined;
}
export interface Limits {
  attempts: number;
}
export interface State {
  sources: { [alias: string]: SourceState };
  own: { [source: string]: Own };
  subs: number;
  local: Json;
  pending: Pending[];
  limits: Limits;
}
export type Event =
  /** The set of sources. A later `open` keeps what did not change (R16). */
  | { kind: 'open'; sources: { [alias: string]: SourceRef }; local?: Json; limits?: Limits }
  | { kind: 'frame'; alias: string; sub: number; frame: Frame }
  | { kind: 'mutate'; mutation: Mutation; optimistic?: Op[] }
  | { kind: 'result'; actionId: string; result: MutationResult }
  | { kind: 'timer'; actionId: string }
  | { kind: 'params'; alias: string; params?: { [k: string]: Json } }
  | { kind: 'local'; ops: Op[] };
export type Outcome = 'confirmed' | 'sent' | 'queued' | 'rejected' | 'unconfirmed';
export type Effect =
  | {
      kind: 'subscribe';
      alias: string;
      ref: SourceRef;
      sub: number;
      cursor: string | null;
      awaiting: string[];
      reason: Reason;
      attempt: number;
      retryAfterMs?: number;
    }
  /** The alias is gone. Close its subscription. */
  | { kind: 'close'; alias: string }
  | { kind: 'send'; mutation: Mutation; on?: SourceRef }
  /** The shell keeps one timer for each action. A new effect replaces the old timer. */
  | { kind: 'timer'; actionId: string; attempt: number }
  | { kind: 'done'; actionId: string; outcome: Outcome; error?: Err; current?: Json; revision?: string }
  | { kind: 'persist'; value: Json };

export const DEFAULT_LIMITS: Limits = { attempts: 8 };
export const initial = (): State => ({ sources: {}, own: {}, subs: 0, local: {}, pending: [], limits: DEFAULT_LIMITS });
const newSource = (ref: SourceRef): SourceState => ({
  ref,
  sub: 0,
  reason: 'open',
  attempt: 0,
  epoch: null,
  seq: 0,
  cursor: null,
  seen: null,
  has: false,
  value: null,
  link: 'connecting',
  error: null,
  done: false,
  fatal: false,
  fresh: true,
  again: false,
  lists: false,
  short: false,
  missed: false,
});
const LOST_PLACE = { epoch: null, seq: 0, cursor: null },
  NOTHING: Own = { edits: [], dropped: [] };

const cleanErr = (e: Err): Err => {
  const out: Err = { code: e.code, message: e.message };
  if (e.retryable != null) out.retryable = e.retryable;
  if (e.details != null) out.details = e.details;
  return out;
};
const cleanRef = (ref: SourceRef): SourceRef =>
  ref.params != null ? { source: ref.source, params: ref.params } : { source: ref.source };
const cleanMutation = (m: Mutation): Mutation => {
  const out: Mutation = { surfaceId: m.surfaceId, type: m.type, actionId: m.actionId };
  if (has(m, 'payload') && m.payload !== undefined) out.payload = m.payload;
  if (m.target != null) out.target = m.target;
  if (m.expect != null) {
    out.expect =
      m.expect.own != null
        ? { path: m.expect.path, revision: m.expect.revision, own: m.expect.own }
        : { path: m.expect.path, revision: m.expect.revision };
  }
  if (m.epoch != null) out.epoch = m.epoch;
  if (m.cancel != null && m.cancel.length > 0) out.cancel = m.cancel;
  if (m.timestamp != null) out.timestamp = m.timestamp;
  if (m.source != null) out.source = m.source;
  if (m.metadata != null) out.metadata = m.metadata;
  return out;
};

export function reduce(before: State, event: Event): { state: State; effects: Effect[] } {
  let state = before;
  const effects: Effect[] = [],
    end = () => {
      pump();
      return { state, effects };
    };
  const source = (alias: string, patch: Partial<SourceState>) => {
    state = { ...state, sources: { ...state.sources, [alias]: { ...state.sources[alias]!, ...patch } } };
  };
  const write = (id: string, patch: Partial<Pending>) => {
    state = { ...state, pending: state.pending.map((p) => (p.mutation.actionId === id ? { ...p, ...patch } : p)) };
  };
  const find = (id: string) => state.pending.find((p) => p.mutation.actionId === id);
  const writes = (alias: string) => state.pending.filter((p) => p.mutation.target === alias);
  const at = (alias?: string) => (alias !== undefined && has(state.sources, alias) ? state.sources[alias] : undefined);
  const on = (p: Pending) => at(p.mutation.target);
  const ownOf = (name: string) => (has(state.own, name) ? state.own[name]! : NOTHING);
  const setOwn = (name: string, patch: Partial<Own>) => {
    state = { ...state, own: { ...state.own, [name]: { ...ownOf(name), ...patch } } };
  };
  const timer = (id: string) => effects.push({ kind: 'timer', actionId: id, attempt: find(id)!.tries });
  /** The core has no epoch yet, and a write without an epoch can go into a wrong history. */
  const closed = (s?: SourceState) => s !== undefined && s.seen === null && !s.done;

  const subscribe = (alias: string, reason: Reason, attempt: number, resume: boolean, retryAfterMs?: number | null) => {
    const s = state.sources[alias]!,
      sub = state.subs + 1,
      mine = writes(alias);
    const cursor = resume && !mine.some((p) => p.after !== undefined) ? s.cursor : null; // R3 needs a snapshot
    const awaiting = mine.filter((p) => p.status !== 'queued').map((p) => p.mutation.actionId); // R14
    state = { ...state, subs: sub };
    source(alias, { sub, reason, attempt, fresh: true, again: false, missed: false, done: false, fatal: false });
    effects.push({
      kind: 'subscribe',
      alias,
      ref: s.ref,
      sub,
      cursor,
      awaiting,
      reason,
      attempt,
      ...(retryAfterMs != null ? { retryAfterMs } : {}),
    });
  };
  /** Read the source again. One read at a time, so that many writes cannot starve the view. */
  const read = (alias: string) => {
    const s = state.sources[alias]!;
    if (s.fatal) return;
    if (s.fresh && !s.done) source(alias, { again: true });
    else subscribe(alias, 'settle', 0, false);
  };
  const learn = (p: Pending, revision?: string | null) => {
    if (revision == null) return;
    const id = p.mutation.actionId,
      name = on(p)?.ref.source;
    write(id, { revision });
    if (name !== undefined) setOwn(name, { edits: ownOf(name).edits.map((x) => (x.id === id ? { ...x, revision } : x)) });
  };
  /** R10: the only place that ends an action. */
  const finish = (id: string, outcome: Outcome, extra: { error?: Err; current?: Json } = {}) => {
    const p = find(id)!,
      name = on(p)?.ref.source;
    state = { ...state, pending: state.pending.filter((x) => x.mutation.actionId !== id) };
    effects.push({
      kind: 'done',
      actionId: id,
      outcome,
      ...extra,
      ...(p.revision != null && outcome !== 'rejected' ? { revision: p.revision } : {}),
    });
    if (name === undefined) return;
    if (outcome === 'unconfirmed') {
      if (p.status !== 'waiting') setOwn(name, { dropped: [...ownOf(name).dropped, id] });
    } // R15: the host possibly gets it later
    else if (outcome !== 'rejected' && p.cancel) setOwn(name, { dropped: ownOf(name).dropped.filter((x) => !p.cancel!.includes(x)) });
    for (const alias of Object.keys(state.sources).sort()) {
      // R17: no other frame shows the end of this write
      const s = state.sources[alias]!;
      if (s.ref.source !== name) continue;
      const quiet = alias !== p.mutation.target || outcome === 'rejected'; // the target itself has a frame or gets a read in the other cases
      if (quiet && !s.short) source(alias, { missed: true });
      else if (quiet || outcome !== 'confirmed') read(alias);
    }
  };
  const giveUp = (p: Pending) =>
    p.epoch === undefined
      ? finish(p.mutation.actionId, 'rejected', { error: { code: 'NOT_SENT', message: 'The write was never sent' } })
      : finish(p.mutation.actionId, 'unconfirmed');
  /** R7: for each source, send the next write when no earlier one is open. It runs at the end of each event. */
  const pump = () => {
    const line = new Map<string, string | null>(); // source -> the only alias that later writes can use now. null: none
    for (const p of state.pending) {
      const m = p.mutation,
        s = on(p),
        name = s?.ref.source;
      if (p.status === 'queued' && closed(s) && !p.armed) {
        write(m.actionId, { armed: true });
        timer(m.actionId);
      } // R9: the first frame possibly never comes
      if (name !== undefined) {
        const via = line.get(name),
          free = via === undefined || via === m.target;
        line.set(name, free && p.status === 'waiting' ? m.target! : null);
        if (!free) continue;
      }
      if (p.status !== 'queued' || closed(s)) continue;
      let expect = m.expect,
        cancel: string[] = [];
      if (name !== undefined) {
        const { edits, dropped } = ownOf(name),
          path = expect?.path;
        cancel = dropped;
        if (expect) {
          // R8. The writes before the one that made the seen revision are not necessary
          let from = -1;
          for (let i = edits.length - 1; i >= 0; i--) {
            const x = edits[i]!;
            if (x.path === path && x.revision === expect!.revision) {
              from = i;
              break;
            }
          }
          const own = edits
            .slice(Math.max(0, from))
            .filter((x) => x.id !== m.actionId && (x.path === path || x.path === undefined))
            .map((x) => x.id);
          if (own.length > 0) expect = { ...expect, own };
        }
        if (!edits.some((x) => x.id === m.actionId)) {
          let nextEdits = [...edits, { id: m.actionId, ...(path !== undefined ? { path } : {}) }];
          if (nextEdits.length > MAX_OWN_EDITS) {
            const activeIds = new Set(state.pending.map((x) => x.mutation.actionId));
            let drop = nextEdits.length - MAX_OWN_EDITS;
            nextEdits = nextEdits.filter((x) => {
              if (drop > 0 && !activeIds.has(x.id)) {
                drop--;
                return false;
              }
              return true;
            });
          }
          setOwn(name, { edits: nextEdits });
        }
      }
      const last = s?.seen?.epoch,
        epoch = s?.fatal ? undefined : last; // no frame will give a new epoch, and H9 refuses an old one
      write(m.actionId, { status: 'sending', epoch: last ?? null, cancel, armed: false });
      effects.push({
        kind: 'send',
        mutation: {
          ...m,
          ...(expect ? { expect } : {}),
          ...(epoch !== undefined ? { epoch } : {}),
          ...(cancel.length > 0 ? { cancel } : {}),
        },
        ...(s ? { on: s.ref } : {}),
      });
    }
  };
  /** R5: sent in another epoch, so the write is possibly not in this one. */
  const stale = (p: Pending, position: At | undefined, epoch?: string) => p.epoch !== (epoch ?? null) && position?.epoch !== epoch;
  const requeue = (id: string) => write(id, { status: 'queued', at: undefined, after: undefined, revision: undefined }); // the same actionId
  /** A filter, a sort or a page changed: a new query, but the last value stays on screen. */
  const query = (alias: string, params?: { [k: string]: Json } | null) => {
    source(alias, {
      ref: { source: state.sources[alias]!.ref.source, ...(params != null ? { params } : {}) },
      link: 'connecting',
      error: null,
      ...LOST_PLACE,
    });
    subscribe(alias, 'params', 0, false);
  };

  switch (event.kind) {
    case 'open': {
      // R16
      state = { ...state, local: event.local ?? state.local, limits: event.limits ?? state.limits };
      for (const alias of Object.keys(state.sources).sort()) {
        if (has(event.sources, alias) && event.sources[alias]!.source === state.sources[alias]!.ref.source) continue;
        source(alias, { done: true, fatal: true }); // no more reads
        for (const p of writes(alias)) giveUp(p);
        const { [alias]: _gone, ...rest } = state.sources;
        state = { ...state, sources: rest };
        effects.push({ kind: 'close', alias });
      }
      for (const alias of Object.keys(event.sources).sort()) {
        const ref = cleanRef(event.sources[alias]!),
          s = at(alias);
        if (!s) {
          state = { ...state, sources: { ...state.sources, [alias]: newSource(ref) } };
          subscribe(alias, 'open', 0, false);
        } else if (canonical(s.ref.params ?? null) !== canonical(ref.params ?? null)) query(alias, ref.params);
      }
      return end();
    }
    case 'frame': {
      const { alias, sub, frame: f } = event,
        s = at(alias);
      if (!s || s.sub !== sub || s.done) return end(); // a late frame from a closed subscription
      if (!isValidFrame(f)) {
        source(alias, {
          error: { code: 'INVALID_FRAME', message: 'Received malformed frame', retryable: false },
          done: true,
          fatal: true,
        });
        for (const p of writes(alias)) if (p.status === 'waiting') finish(p.mutation.actionId, 'unconfirmed');
        return end();
      }
      if (f.type === 'link') {
        source(alias, { link: f.state });
        return end();
      }
      if (f.type === 'lost') {
        // R13
        source(alias, { link: 'reconnecting' });
        subscribe(alias, 'lost', s.attempt + 1, true, f.retryAfterMs);
        return end();
      }
      if (f.type === 'complete') {
        source(alias, { done: true, short: true });
        if (s.again || s.missed) read(alias);
        return end();
      }
      if (f.type === 'error') {
        source(alias, {
          error: cleanErr(f.error),
          done: f.fatal,
          fatal: f.fatal,
          ...(f.clear ? { has: false, value: null, fresh: true, ...LOST_PLACE } : {}),
        });
        if (f.fatal) for (const p of writes(alias)) if (p.status === 'waiting') finish(p.mutation.actionId, 'unconfirmed');
        return end();
      }
      const first = s.fresh,
        snapshot = f.type === 'snapshot';
      if (!first && f.epoch !== s.epoch) {
        // R6: a host error
        source(alias, { link: 'reconnecting' });
        subscribe(alias, 'epoch', s.attempt + 1, false);
        return end();
      }
      const behind = first && snapshot && f.epoch === s.seen?.epoch && f.seq < s.seen.seq; // a replica that has less than the person saw
      if (behind && s.epoch === null && s.attempt + 1 < state.limits.attempts) {
        subscribe(alias, 'settle', s.attempt + 1, false);
        return end();
      } // R18
      const same = f.epoch === s.epoch,
        old = same && f.seq <= s.seq; // old: a duplicate, or a read that found nothing newer
      let value = s.value;
      if (!old && snapshot) value = f.value;
      if (!old && f.type === 'delta') {
        const inOrder = same && f.base === s.seq,
          r = inOrder ? applyOps(s.value, f.ops) : ({ ok: false } as const);
        if (!r.ok) {
          source(alias, { link: 'reconnecting', ...(inOrder ? LOST_PLACE : first ? { cursor: null } : {}) }); // a cursor that failed once is not used again
          subscribe(alias, inOrder ? 'bad_delta' : 'gap', s.attempt + 1, !inOrder);
          return end();
        }
        value = r.value;
      }
      const calm = first && (s.reason === 'open' || s.reason === 'lost' || s.reason === 'params'); // R13
      source(alias, {
        fresh: false,
        again: false,
        lists: f.settles != null,
        link: s.link === 'polling' ? 'polling' : 'live',
        error: null,
        attempt: calm || (!snapshot && !old) ? 0 : s.attempt,
        ...(old ? {} : { value, has: true, epoch: f.epoch, seq: f.seq, seen: { epoch: f.epoch, seq: f.seq }, cursor: f.cursor ?? null }),
      });
      const now = state.sources[alias]!;
      const settles = Array.isArray(f.settles) ? f.settles : undefined;
      for (const p of writes(alias)) {
        const { actionId } = p.mutation,
          listed = settles?.find((x) => x.actionId === actionId);
        if (listed?.pending)
          write(actionId, { held: p.tries, epoch: f.epoch }); // R9: the host has it, so it does not count
        else if (listed) {
          // R1
          learn(p, listed.revision ?? undefined);
          if (listed.error) finish(actionId, 'rejected', { error: cleanErr(listed.error) });
          else finish(actionId, 'confirmed');
        } else if (p.status !== 'waiting') continue;
        else if (p.at && p.at.epoch === now.epoch && p.at.seq <= now.seq)
          finish(actionId, 'confirmed'); // R2
        else if (p.after !== undefined) {
          if (first && snapshot && !behind && sub > p.after) finish(actionId, 'confirmed');
        } // R3
        else if (stale(p, p.at, f.epoch)) requeue(actionId); // R5
      }
      if (behind && writes(alias).some((p) => p.after !== undefined))
        subscribe(alias, 'settle', s.attempt + 1, false); // R3: the replica is behind
      else if (s.again) read(alias);
      return end();
    }
    case 'mutate': {
      // R12: the only event that creates an action
      const m = cleanMutation(event.mutation),
        s = at(m.target);
      if (find(m.actionId) || (s && ownOf(s.ref.source).edits.some((x) => x.id === m.actionId))) return end(); // a double press
      state = { ...state, pending: [...state.pending, { mutation: m, ops: event.optimistic ?? [], status: 'queued', tries: 0 }] };
      return end();
    }
    case 'result': {
      const id = event.actionId,
        r = event.result,
        p = find(id);
      if (!p || (p.status !== 'sending' && p.status !== 'unknown')) return end(); // a frame already ended it
      const alias = p.mutation.target!,
        s = on(p),
        valid = isValidMutationResult(r),
        outcome = valid ? r.outcome : 'unknown',
        applied = outcome === 'applied';
      if (outcome === 'unknown') {
        write(id, { status: 'unknown' });
        timer(id);
        if (s?.done) read(alias); // R5: a one-shot source must give the new epoch, because H9 refuses the old one
        return end();
      }
      if (outcome === 'rejected') {
        finish(id, 'rejected', {
          error: r.error != null ? cleanErr(r.error) : { code: 'REJECTED', message: '' },
          ...(r.current !== undefined ? { current: r.current } : {}),
        });
        return end();
      }
      learn(p, r.revision ?? undefined);
      const position = applied ? (r.at ?? undefined) : undefined;
      if (!s) finish(id, applied ? 'sent' : 'queued');
      else if (position && position.epoch === s.epoch && position.seq <= s.seq)
        finish(id, 'confirmed'); // R2
      else if (stale(p, position, s.seen?.epoch))
        requeue(id); // R5
      else if (!s.fatal && (position || s.lists || (applied && r.readYourWrites))) {
        const after = applied && !position && !s.lists && r.readYourWrites ? s.sub : undefined;
        write(id, { status: 'waiting', at: position, after });
        timer(id);
        if (after !== undefined || s.done) read(alias); // R3, or a source that sends no more frames
      } else finish(id, applied ? 'sent' : 'queued'); // R4
      return end();
    }
    case 'timer': {
      // R9
      const id = event.actionId,
        p = find(id),
        s = p && on(p);
      if (!p || p.status === 'sending' || (p.status === 'queued' && !closed(s))) {
        if (p) write(id, { armed: false });
        return end();
      }
      const tries = p.tries + 1,
        held = p.status !== 'queued' && s?.fresh && s.reason === 'lost' ? tries : p.held; // no connection, so this attempt does not count
      if (tries - (held ?? 0) >= state.limits.attempts) giveUp(p);
      else if (p.status === 'unknown') write(id, { tries, held, status: 'queued' });
      else {
        write(id, { tries, held });
        timer(id);
        if (p.status === 'queued') return end();
        const alias = p.mutation.target!,
          head = writes(alias).find((x) => x.status === 'waiting')!.mutation.actionId === id;
        if (!s!.fresh || s!.done || (head && s!.reason !== 'lost')) subscribe(alias, 'settle', 0, s!.lists); // only the oldest write can replace a read that has no answer
      }
      return end();
    }
    case 'params': {
      if (at(event.alias)) query(event.alias, event.params);
      return end();
    }
    case 'local': {
      const r = applyOps(state.local, event.ops);
      if (r.ok) {
        state = { ...state, local: r.value };
        effects.push({ kind: 'persist', value: r.value });
      }
      return end();
    }
  }
}

export interface View {
  data: { [alias: string]: Json };
  links: { [alias: string]: { state: Link; done: boolean; error: Err | null } };
  pending: { actionId: string; status: string; unplaced: boolean }[];
}
/** view = confirmed value plus every pending overlay, in order. An overlay that no longer fits is skipped and flagged. */
export function view(state: State): View {
  const data: View['data'] = Object.assign(Object.create(null) as View['data'], { local: state.local }),
    links: View['links'] = Object.create(null) as View['links'],
    bad = new Set<string>();
  for (const [alias, s] of Object.entries(state.sources)) {
    links[alias] = { state: s.link, done: s.done, error: s.error };
    if (!s.has) continue;
    let v = s.value;
    for (const p of state.pending) {
      if (p.mutation.target !== alias) continue;
      const r = applyOps(v, p.ops, true);
      if (r.ok) v = r.value;
      else bad.add(p.mutation.actionId);
    }
    data[alias] = v;
  }
  return {
    data,
    links,
    pending: state.pending.map((p) => ({ actionId: p.mutation.actionId, status: p.status, unplaced: bad.has(p.mutation.actionId) })),
  };
}
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .filter((k) => (v as any)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}
