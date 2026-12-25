// Deterministic surface resolver for @ergondev/agent-surfaces: `resolve`, `sourceRefs`, `press` and `putBack`. Pure: no clock, no random, no I/O.
// Structure comes from the document only. Data is never read as structure, so data cannot add an action, a message or a value from an event.
// What this version does not know fails closed: a hidden node, a control that is not available, a source that is not open.
import { isSafeSurfaceUrl } from '../core/contracts.js';
import { canonical, get, isObj, parseInternalPointer, parsePointer, type Json, type Op, type SourceRef } from './core.js';
type Obj = { [k: string]: Json };
export type Density = 'line' | 'card' | 'full';
export interface Each {
  each: string;
  key?: string;
  node: string;
  from?: 'start' | 'end';
}
export interface Test {
  value: Json;
  equals?: Json;
  not?: boolean;
}
export interface Node {
  type: string;
  v?: number;
  props?: Json;
  name?: Json;
  description?: Json;
  density?: Density;
  announce?: boolean;
  first?: boolean;
  children?: string[] | Each;
  when?: Test | Test[];
  on?: Obj;
  fallback?: string;
}
export interface SurfaceDoc {
  schema: string;
  id: string;
  sources?: { [alias: string]: { source: string; params?: Obj } };
  root: string;
  nodes: { [id: string]: Node };
}
/** A component as data. It sees only /props, /on and /state. */
export interface Template {
  state?: Obj;
  roots: { line?: string; card?: string; full?: string };
  nodes: { [id: string]: Node };
}
/** Fill the place `at` in the action with the value `from` of the event { value, actionId, time }. */
export interface Hole {
  at: string;
  from: string;
}
export interface Text {
  at: string;
  key: string;
  args: Json;
}
/** A path is a list of segments, and the first one is the source. A segment that only the press knows is null and has a hole. */
export interface HostAction {
  type: string;
  payload?: Json;
  target?: string;
  expect?: { path: Json[]; revision: Json; look?: true };
  optimistic?: { op: string; path: Json[]; value?: Json }[];
  holes?: Hole[];
}
export interface SetAction {
  set: { path: string; value: Json }[];
  holes?: Hole[];
}
export type Action = HostAction | SetAction;
export type Write = 'saving' | 'queued';
export interface Resolved {
  key: string;
  type: string;
  v: number;
  props: Obj;
  name?: Json;
  description?: Json;
  density?: Density;
  announce?: true;
  first?: true;
  texts?: Text[];
  /** `rows` is the length of the full list. `row` is the id and the position of this row in it. */
  children: Resolved[];
  rows?: number;
  row?: { id: string; at: number };
  on?: { [event: string]: Action[] };
  /** `write`: a write on this row. `writes`: the places in the props that a write changes now. */
  write?: Write;
  writes?: { at: string; write: Write }[];
  unknown?: string;
  body?: Resolved;
}
export interface Window {
  first?: string;
  count?: number;
  keep?: string[];
}
export interface ViewIn {
  data: Obj;
  links?: Obj;
  pending?: { target?: string; paths: string[]; status: string }[];
  windows?: { [listKey: string]: Window };
}
/** `rows` is one budget for all lists that have no window of the renderer. `work` counts values that are read, copied or compared. */
export interface Limits {
  depth: number;
  nodes: number;
  rows: number;
  work: number;
}
export interface Options {
  registry: { [type: string]: number[] };
  templates?: { [typeAtMajor: string]: Template };
  limits: Limits;
  density?: Density;
  /** The action types that the author of this document can send. */ actions?: string[];
}
export interface Diagnostic {
  code: string;
  node: string;
}
interface Scope {
  path: string[];
  key: string | null;
  up: Scope | null;
}
interface Mark {
  at: string[];
  write: Write;
}
interface Out {
  holes: Hole[] | null;
  texts: Text[] | null;
  origins: { at: string[]; path: string[] }[] | null;
}

export const SCHEMA = 'agent-surfaces.surface.v1';
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']),
  DENSITIES: unknown[] = ['line', 'card', 'full'];
/** These events come while a person types, looks or closes something. They never send anything to the host. */
const QUIET: { [type: string]: string[] } = {
  field: ['change', 'cancel'],
  editable_text: ['change', 'cancel', 'reset', 'modeChange'],
  slider: ['change'],
  overlay: ['close'],
  disclosure: ['change'],
  tabs: ['change'],
  group: ['cancel'],
  list: ['cancel'],
  text: ['select'],
  markdown: ['select'],
};
/** The live forms and the fields that each one can have. Any other object with a `$` name is a form of a later version. */
const FORMS: { [form: string]: string[] } = {
  $bind: ['else'],
  $count: ['filled'],
  $keys: [],
  $map: ['of', 'else'],
  $is: [],
  $msg: ['args'],
  $event: [],
  $literal: [],
};
const NODE = ['type', 'v', 'props', 'name', 'description', 'density', 'announce', 'first', 'children', 'when', 'on', 'fallback'];
const TOP: Scope = { path: [], key: null, up: null },
  NONE: Out = { holes: null, texts: null, origins: null };
const esc = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1');
const ptr = (p: string[]) => p.map((s) => `/${esc(s)}`).join('');
const has = (o: unknown, k: string): boolean => typeof o === 'object' && o !== null && Object.prototype.hasOwnProperty.call(o, k);
/** An id inside a key. The signs that a key uses for its own parts are written as a code. */
const part = (id: string) => id.replace(/[%/:#[\]]/g, (x) => `%${x.charCodeAt(0).toString(16)}`);
/** `local` and `links` are reserved, and a name with `@` is for the rows and the press. */
const aliasOk = (a: string) => a !== 'local' && a !== 'links' && a[0] !== '@' && !UNSAFE.has(a);
const starts = (p: string[], head: string[]) => head.length <= p.length && head.every((s, i) => p[i] === s);
const only = (o: Obj, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const hasUnsafeUrlScheme = (s: string): boolean => {
  const m = s.replace(/[\x00-\x20\x7f]+/g, '').match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  return m !== null && !['http', 'https', 'mailto'].includes(m[1]!.toLowerCase());
};
const put = <T>(doc: T, at: string, value: Json): T => {
  if (at === '') return value as T;
  const p = parseInternalPointer(at);
  if (!p) throw new Error(`no place ${at}`);
  const cloneAt = (node: Json, i: number): Json => {
    if (i === p.length) return value;
    const k = p[i]!;
    if (Array.isArray(node)) {
      const idx = Number(k);
      if (!Number.isInteger(idx) || idx < 0 || idx >= node.length) throw new Error(`no place ${at}`);
      const copy = node.slice();
      copy[idx] = cloneAt(node[idx]!, i + 1);
      return copy;
    }
    if (isObj(node) && has(node, k)) return { ...node, [k]: cloneAt(node[k]!, i + 1) };
    throw new Error(`no place ${at}`);
  };
  return cloneAt(doc as Json, 0) as T;
};
const setLocalAt = (doc: Json, p: string[], value: Json): Json => {
  if (p.length === 0) return value;
  const cloneAt = (node: Json, i: number): Json => {
    if (i === p.length) return value;
    const k = p[i]!;
    if (Array.isArray(node)) {
      const idx = k === '-' ? node.length : Number(k);
      if (!Number.isInteger(idx) || idx < 0 || idx > node.length) return node;
      const copy = node.slice();
      if (i === p.length - 1) copy.splice(idx, 0, value);
      else if (idx < node.length) copy[idx] = cloneAt(node[idx]!, i + 1);
      return copy;
    }
    if (isObj(node)) {
      if (i === p.length - 1) return { ...node, [k]: value };
      if (has(node, k)) return { ...node, [k]: cloneAt(node[k]!, i + 1) };
    }
    return node;
  };
  return cloneAt(doc, 0);
};
/** False, 0, an empty text, and a list or an object with nothing filled in it are not filled. */
const filled = (v: Json | undefined): boolean =>
  Array.isArray(v)
    ? v.some(filled)
    : isObj(v)
      ? Object.values(v).some(filled)
      : v !== undefined && v !== null && v !== false && v !== 0 && v !== '';
/** The rows of a list: `{ order, byId }`, or an array with a key field. Null: not a list. */
const rowsOf = (x: Json | undefined, key = 'id'): { id: string; at: string[]; value: Json }[] | null => {
  if (Array.isArray(x))
    return x.map((value, i) => {
      const k = isObj(value) && has(value, key) ? value[key] : undefined;
      return { id: typeof k === 'string' || Number.isSafeInteger(k) ? String(k) : `#${i}`, at: [String(i)], value };
    });
  if (!isObj(x) || !Array.isArray(x['order'])) return null;
  return x['order'].flatMap((k) => {
    const value = typeof k === 'string' ? get(x, ['byId', k]) : undefined;
    return value === undefined ? [] : [{ id: k as string, at: ['byId', k as string], value }];
  });
};
const close = <A extends Action>(a: A, holes: Hole[]): A => {
  const { holes: _old, ...rest } = a;
  return (holes.length ? { ...rest, holes } : rest) as A;
};
const under = (h: Hole, at: string) => h.at === at || h.at.startsWith(`${at}/`);
/** A place that stays the same when another person adds a row: names and ids only, never a position. `-` can end an `add`. */
const safe = (p: Json[], page: Json, add: boolean) =>
  p.every(
    (s, i) =>
      typeof s === 'string' &&
      s !== '' &&
      !UNSAFE.has(s) &&
      !(i > 0 && !(add && i === p.length - 1 && s === '-') && Array.isArray(get(page, p.slice(0, i) as string[]))),
  );
/** The checks on places and revisions. They run as soon as the press has nothing more to fill: in `resolve`, or in `press`. */
function finish(a: HostAction, page: Json): { action: HostAction | null; code: string | null } {
  const holes = a.holes ?? [],
    open = (at: string) => holes.some((h) => under(h, at));
  let x = a,
    code: string | null = null;
  if (x.expect && !open('/expect')) {
    const p = x.expect.path,
      rev = !safe(p, page, false) ? null : x.expect.look ? get(page, p as string[]) : x.expect.revision;
    if (typeof rev !== 'string' || rev === '') return { action: null, code: 'no_revision' };
    x = { ...x, expect: { path: p, revision: rev } };
  }
  if (x.optimistic?.some((op, i) => !open(`/optimistic/${i}/path`) && !safe(op.path, page, op.op === 'add'))) {
    const { optimistic: _gone, ...rest } = x; // the action still goes out, but nothing changes early
    x = close(
      rest as HostAction,
      holes.filter((h) => !under(h, '/optimistic')),
    );
    code = 'unsafe_optimistic_path';
  }
  return { action: x, code };
}

export function resolve(
  doc: SurfaceDoc,
  view: ViewIn,
  o: Options,
): { tree: Resolved | null; complete: boolean; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [],
    said = new Set<string>(),
    used = new Set<string>(),
    templates = o.templates ?? {};
  if (doc.schema !== SCHEMA) return { tree: null, complete: false, diagnostics: [{ code: 'unknown_schema', node: '' }] };
  interface Env {
    nodes: { [id: string]: Node };
    data: Json;
    prefix: string;
    state: string | null;
    on: { [event: string]: Action[] };
    blocked: string[];
    texts: { at: string[]; key: string; args: Json }[];
    writes: Mark[];
    slot: { children: Resolved[]; free: boolean } | null;
  }
  const { $state: _private, ...own } = isObj(view.data['local']) ? view.data['local'] : {}; // only a component sees its state
  const page: Obj = { ...view.data, local: own, links: view.links ?? {} };
  const marks: Mark[] = (view.pending ?? []).flatMap((p) =>
    p.paths.flatMap((x): Mark[] => {
      const at = parsePointer(x);
      return at && p.target !== undefined ? [{ at: [p.target, ...at], write: p.status === 'queued' ? 'queued' : 'saving' }] : [];
    }),
  );
  let env: Env = { nodes: doc.nodes, data: page, prefix: '', state: null, on: {}, blocked: [], texts: [], writes: marks, slot: null };
  let count = 0,
    steps = 0,
    spare = o.limits.rows,
    complete = true,
    cut = false,
    strange = false;
  const say = (code: string, node: string) => {
    const at = env.prefix + node,
      k = `${code} ${at}`;
    if (!said.has(k)) {
      said.add(k);
      diagnostics.push({ code, node: at });
    }
  };
  const over = () => steps > o.limits.work,
    isSource = (alias: Json | undefined): alias is string => typeof alias === 'string' && aliasOk(alias) && has(doc.sources, alias);
  const weigh = (v: Json | undefined, deep = 0): void => {
    // one step for each value, one more for each 64 letters, and one more for each 16 levels around it, so the limit comes before the end of the stack
    steps += 1 + Math.floor(deep / 16);
    if (over()) return;
    if (typeof v === 'string') steps += Math.floor(v.length / 64);
    else if (Array.isArray(v))
      for (const x of v) {
        if (over()) return;
        weigh(x, deep + 1);
      }
    else if (isObj(v))
      for (const k of Object.keys(v)) {
        if (over()) return;
        steps += Math.floor(k.length / 64);
        weigh(v[k], deep + 1);
      }
  };
  /** With no leading slash, a path starts at the row, and `@up` is the row around it. A segment `@key` is the key of that row. */
  const path = (scope: Scope, p: string): string[] | null => {
    const got = parsePointer(p === '' || p[0] === '/' ? p : `/${p}`);
    let row: Scope | null = scope,
      i = 0;
    if (!got) return null;
    steps += Math.floor(got.length / 8);
    if (p[0] !== '/')
      while (row && got[i] === '@up') {
        row = row.up;
        i++;
      }
    const rest = got.slice(i);
    if (!row || rest.includes('@up') || (rest.includes('@key') && row.key === null)) return null;
    const mine = rest.map((s) => (s === '@key' ? row!.key! : s));
    return p[0] === '/' ? mine : [...row.path, ...mine];
  };
  /** The path `@key` alone, or `@up/@key`, is the key of the row as a text. */
  const read = (scope: Scope, p: string, id: string): { value: Json | undefined; path: string[] | null } => {
    if (/^(@up\/)*@key$/.test(p)) {
      let row: Scope | null = scope;
      for (let i = p.split('/').length; row && i > 1; i--) row = row.up;
      return { value: row?.key ?? undefined, path: null };
    }
    const at = path(scope, p);
    if (at && env.state === null && at[0] === 'local' && at[1] === '$state') say('private_state', id);
    return { value: at ? get(env.data, at) : undefined, path: at };
  };
  const form = (v: Obj): string | null | undefined => {
    const names = Object.keys(v),
      live = names.filter((k) => k[0] === '$'),
      f = live[0];
    if (f === undefined) return undefined;
    if (live.length > 1 || !has(FORMS, f) || !names.every((k) => k === f || FORMS[f]!.includes(k))) return null;
    if (f === '$is') return Array.isArray(v[f]) && v[f].length === 2 ? f : null;
    if (f === '$map') return isObj(v['of']) ? f : null;
    return f === '$literal' || typeof v[f] === 'string' ? f : null;
  };
  /** The value of one place in the document. `strange` tells the caller that a part of it is not known, so a check or an action cannot use it. */
  const value = (v: Json, scope: Scope, at: string, out: Out, id: string): Json | undefined => {
    if (over()) return undefined; // the size of the document part is counted for each visit of a node, in `walk`
    if (Array.isArray(v)) return v.map((x, i) => value(x, scope, `${at}/${i}`, out, id) ?? null);
    if (!isObj(v)) return v;
    const f = form(v),
      odd = (code: string) => {
        strange = true;
        say(code, id);
        return undefined;
      };
    const other = () => (has(v, 'else') ? value(v['else']!, scope, at, out, id) : undefined);
    if (f === null) return odd('unknown_form');
    if (f === '$bind') {
      const r = read(scope, v[f] as string, id),
        carried = r.path ? env.texts.filter((t) => starts(t.at, r.path!)) : []; // a message that the surface gave to this component
      weigh(r.value);
      if (r.path) steps += env.texts.length;
      if (carried.length) {
        if (!out.texts) return odd('message_in_action');
        for (const t of carried)
          if ((weigh(t.key), weigh(t.args), !over()))
            out.texts.push({ at: at + ptr(t.at.slice(r.path!.length)), key: t.key, args: t.args });
        return r.value ?? null;
      }
      if (r.value === undefined || r.value === null) return other();
      if (r.path && out.origins && env.writes.length) {
        const parsedAt = parseInternalPointer(at);
        if (parsedAt) out.origins.push({ at: parsedAt, path: r.path });
      }
      return r.value;
    }
    if (f === '$count' || f === '$keys') {
      const x = read(scope, v[f] as string, id).value,
        rows = rowsOf(x),
        names = isObj(x) ? Object.keys(x) : [];
      steps += rows ? rows.length : names.length;
      if (rows ? v['filled'] === true : f === '$keys' || v['filled'] === true) weigh(x); // `filled` looks into each value
      if (over()) return undefined;
      if (f === '$count')
        return v['filled'] === true
          ? rows
            ? rows.filter((r) => filled(r.value)).length
            : names.filter((k) => filled((x as Obj)[k])).length
          : rows
            ? rows.length
            : names.length;
      return rows ? rows.map((r) => r.id) : names.filter((k) => filled((x as Obj)[k])).sort();
    }
    if (f === '$map') {
      const k = value(v[f]!, scope, '', NONE, id),
        name = typeof k === 'boolean' ? String(k) : k;
      return typeof name === 'string' && has(v['of'], name) ? value((v['of'] as Obj)[name]!, scope, at, out, id) : other();
    }
    if (f === '$is') {
      const [a, b] = (v[f] as Json[]).map((x) => canonical(value(x, scope, '', NONE, id) ?? null));
      return a === b;
    }
    if (f === '$literal') {
      weigh(v[f]);
      return v[f];
    }
    if (f === '$event') {
      const from = parsePointer(v[f] as string);
      if (!out.holes || !from) return odd('event_outside_on');
      out.holes.push({ at, from: v[f] as string });
      return null;
    }
    if (f === '$msg') {
      if (!out.texts) return odd('message_in_action');
      out.texts.push({ at, key: v[f] as string, args: value(v['args'] ?? {}, scope, '', NONE, id) ?? {} });
      return null;
    }
    const r: Obj = {};
    for (const k of Object.keys(v).sort()) {
      if (UNSAFE.has(k)) {
        say('unsafe_name', id);
        continue;
      }
      const x = value(v[k]!, scope, `${at}/${esc(k)}`, out, id);
      if (x !== undefined) r[k] = x;
    }
    return r;
  };
  /** Put the value of an inner event into an action of the surface. The result has only places that the first event fills. */
  const compose = (a: Action, inner: Json, innerHoles: Hole[]): Action => {
    let next = a;
    const holes: Hole[] = [];
    for (const h of a.holes ?? []) {
      const from = parsePointer(h.from)!;
      if (from[0] !== 'value') {
        holes.push(h);
        continue;
      }
      const rest = from.slice(1);
      next = put(next, h.at, get(inner, rest) ?? null);
      for (const i of innerHoles) {
        const at = parseInternalPointer(i.at)!;
        if (starts(at, rest)) holes.push({ at: h.at + ptr(at.slice(rest.length)), from: i.from });
        else if (starts(rest, at)) holes.push({ at: h.at, from: i.from + ptr(rest.slice(at.length)) });
      }
    }
    return close(next, holes);
  };
  const settled = (a: Action, id: string): Action | null => {
    if (!('type' in a)) return a;
    const r = finish(a, page);
    if (r.code) say(r.code, id);
    return r.action;
  };
  /** The actions of one event. Null: one part is not available, so the event does nothing at all. A send that cannot go out never clears a draft. */
  const action = (a: Json, scope: Scope, id: string, quiet: boolean, top = true): Action[] | null => {
    const refuse = (code: string) => {
      say(code, id);
      return null;
    };
    if (Array.isArray(a) && top) {
      const all: Action[] = [];
      for (const x of a) {
        const r = action(x, scope, id, quiet, false);
        if (!r) return null;
        all.push(...r);
      }
      return all.filter((x) => 'type' in x).length > 1 ? refuse('two_host_actions') : all;
    }
    if (!isObj(a)) return refuse('unknown_action');
    const holes: Hole[] = [],
      out: Out = { holes, texts: null, origins: null };
    strange = false;
    if (typeof a['emit'] === 'string' && only(a, ['emit', 'value'])) {
      if (env.blocked.includes(a['emit'])) return null;
      if (env.state === null || !has(env.on, a['emit'])) {
        say('unbound_event', id);
        return [];
      }
      const inner = has(a, 'value') ? (value(a['value']!, scope, '', out, id) ?? null) : undefined,
        all: Action[] = [];
      if (strange) return null;
      for (const x of env.on[a['emit']]!) {
        if (quiet && 'type' in x) {
          say('quiet_event', id);
          continue;
        }
        const places = x.holes?.length ?? 0;
        weigh(x as unknown as Json);
        steps += places * (1 + holes.length + Math.floor(places / 64));
        if (over()) return null;
        const r = settled(inner === undefined ? x : compose(x, inner, holes), id);
        if (!r) return null;
        all.push(r);
      }
      return all;
    }
    if (isObj(a['set']) && only(a, ['set'])) {
      const set: { path: string; value: Json }[] = [],
        root = env.state === null ? 'local' : 'state';
      for (const p of Object.keys(a['set']).sort()) {
        const at = p[0] === '/' ? path(scope, p) : null;
        if (!at || at.length < 2 || at[0] !== root || (env.state === null && at[1] === '$state')) return refuse('unsafe_set_path');
        steps += at.length;
        if (over()) return null;
        set.push({
          path: (env.state === null ? '' : `/$state/${esc(env.state)}`) + ptr(at.slice(1)),
          value: value(a['set'][p]!, scope, `/set/${set.length}/value`, out, id) ?? null,
        });
      }
      return strange ? null : set.length ? [close({ set }, holes)] : [];
    }
    if (typeof a['type'] !== 'string' || !only(a, ['type', 'payload', 'target', 'expect', 'optimistic'])) return refuse('unknown_action');
    if (env.state !== null) return refuse('template_action'); // a component asks, only the surface sends
    if (quiet) {
      say('quiet_event', id);
      return [];
    }
    if (!Array.isArray(o.actions) || !o.actions.includes(a['type'])) return refuse('action_not_allowed');
    const x: HostAction = { type: a['type'] };
    /** A place in one source. Only the press knows a segment `@value`, `@value.name` or `@action`. */
    const place = (p: Json | undefined, at: string): Json[] | null => {
      const all = typeof p === 'string' ? path(scope, p) : null;
      if (
        !all ||
        !isSource(all[0]) ||
        (x.target ?? all[0]) !== all[0] ||
        all.some((s) => s.startsWith('@value.') && UNSAFE.has(s.slice(7)))
      )
        return null;
      return all.map((s, i) => {
        const from =
          s === '@action' ? '/actionId' : s === '@value' ? '/value' : s.startsWith('@value.') ? `/value/${esc(s.slice(7))}` : null;
        if (!from) return s;
        holes.push({ at: `${at}/${i}`, from });
        return null;
      });
    };
    if (has(a, 'payload')) x.payload = value(a['payload']!, scope, '/payload', out, id) ?? null;
    if (has(a, 'target')) {
      if (!isSource(a['target'])) return refuse('unknown_source');
      x.target = a['target'];
    }
    if (has(a, 'expect')) {
      const e = a['expect']!,
        seen = isObj(e) && has(e, 'seen') && only(e, ['path', 'seen']) ? e : null,
        p = place(seen ? seen['path'] : e, '/expect/path');
      if (!p || p.length < 2) return refuse('no_revision');
      x.target = p[0] as string; // `seen` is the revision from the start of a long edit
      x.expect = seen
        ? { path: p, revision: value(seen['seen']!, scope, '/expect/revision', out, id) ?? null }
        : { path: p, revision: null, look: true };
    }
    if (has(a, 'optimistic')) {
      const before = x.target,
        held = holes.length,
        list = Array.isArray(a['optimistic']) ? a['optimistic'] : [null];
      if (list.some((op) => isObj(op) && !only(op, ['op', 'path', 'value']))) return refuse('unknown_action');
      const ops = list.map((op, i) => {
        const kind = isObj(op) ? op['op'] : null,
          p = isObj(op) && (kind === 'add' || kind === 'replace' || kind === 'remove') ? place(op['path'], `/optimistic/${i}/path`) : null;
        if (!p || !isObj(op)) return null;
        x.target = p[0] as string;
        return kind === 'remove'
          ? { op: 'remove', path: p }
          : { op: kind as string, path: p, value: value(op['value'] ?? null, scope, `/optimistic/${i}/value`, out, id) ?? null };
      });
      if (ops.every((op) => op !== null)) {
        if (ops.length) x.optimistic = ops;
        if (!x.expect && ops.some((op) => op.op !== 'add')) say('no_expect', id);
      } else {
        say('unsafe_optimistic_path', id);
        holes.length = held;
        if (before === undefined) delete x.target;
        else x.target = before;
      }
    }
    if (strange) return null;
    const r = settled(close(x, holes), id);
    return r && [r];
  };
  const passes = (n: Node, scope: Scope, id: string): boolean => {
    if (!has(n, 'when')) return true;
    for (const t of (Array.isArray(n.when) ? n.when : [n.when]) as unknown as Json[]) {
      if (!isObj(t) || !has(t, 'value') || !only(t, ['value', 'equals', 'not'])) {
        say('unknown_form', id);
        return false;
      }
      strange = false;
      const got = value(t['value']!, scope, '', NONE, id),
        hit = has(t, 'equals') ? canonical(got ?? null) === canonical(value(t['equals']!, scope, '', NONE, id) ?? null) : filled(got);
      if (strange || hit === (t['not'] === true)) return false;
    }
    return true;
  };
  const walk = (id: string, scope: Scope, suffix: string, depth: number, as = id): Resolved | null => {
    if (cut) return null;
    const n = typeof id === 'string' && has(env.nodes, id) && isObj(env.nodes[id]) ? env.nodes[id]! : null;
    if (!n || typeof n.type !== 'string') {
      say('missing_node', typeof id === 'string' ? id : '');
      return null;
    }
    if (depth > o.limits.depth) {
      complete = false;
      say('limit', id);
      return null;
    }
    if (count >= o.limits.nodes || (weigh(n as unknown as Json), over())) {
      cut = true;
      complete = false;
      say('limit', id);
      return null;
    }
    count++; // a hidden node counts too
    if (!passes(n, scope, id)) return null;
    const key = env.prefix + part(as) + suffix,
      v = n.v ?? 1,
      known = has(o.registry, n.type) && o.registry[n.type]!.includes(v);
    if (!known) {
      say('unknown_component', id);
      if (typeof n.fallback === 'string') return walk(n.fallback, scope, suffix, depth + 1, as);
    }
    if (used.has(key)) {
      say('duplicate_key', id);
      return null;
    } // one key is one place, so state and focus cannot mix
    used.add(key);
    steps += Math.floor(key.length / 64);
    const odd = !only(n as unknown as Obj, NODE);
    if (odd) say('unknown_field', id); // the node is drawn, but its events do nothing
    const texts: Text[] = [],
      origins: { at: string[]; path: string[] }[] = [],
      out: Out = { holes: null, texts, origins },
      got = value(n.props ?? {}, scope, '/props', out, id);
    let props: Obj = isObj(got) ? got : {};
    if (known && n.type === 'table' && Array.isArray(props['rows']) && Array.isArray(props['columns'])) {
      steps += props['rows'].length * props['columns'].length;
      if (over()) {
        cut = true;
        complete = false;
        say('limit', id);
        return null;
      }
    }
    if (known && has(props, 'href') && props['href'] !== null && props['href'] !== undefined) {
      if (typeof props['href'] !== 'string' || !isSafeSurfaceUrl(props['href'])) {
        say('unsafe_url', id);
        const { href: _bad, ...safeProps } = props;
        props = safeProps;
      }
    }
    if (known) {
      const hrefMsgIdx = texts.findIndex((t) => t.at === '/props/href');
      if (hrefMsgIdx >= 0 && hasUnsafeUrlScheme(texts[hrefMsgIdx]!.key)) {
        say('unsafe_url', id);
        const { href: _bad, ...safeProps } = props;
        props = safeProps;
        texts.splice(hrefMsgIdx, 1);
      }
    }
    if (known && n.type === 'overlay' && has(props, 'open')) {
      // it opens only from a state that a person changed
      const raw = isObj(n.props) ? n.props['open'] : undefined,
        root = env.state === null ? '/local/' : '/state/';
      const own =
        isObj(raw) && typeof raw['$bind'] === 'string' && raw['$bind'].startsWith(root) && (!has(raw, 'else') || raw['else'] === false);
      if (!own && props['open'] !== false) say('overlay_without_press', id);
      props = { ...props, open: own && props['open'] === true };
    }
    const r: Resolved = { key, type: known ? n.type : 'group', v: known ? v : 1, props, children: [] };
    for (const k of ['name', 'description'] as const)
      if (has(n, k)) {
        const x = value(n[k]!, scope, `/${k}`, out, id);
        if (x !== undefined) r[k] = x;
      }
    if (!known) {
      r.unknown = n.type;
      r.props = { label: props['label'] ?? props['title'] ?? n.type };
      texts.length = 0;
    }
    if (texts.length) r.texts = texts;
    if (known && DENSITIES.includes(n.density)) r.density = n.density!;
    if (n.announce === true) r.announce = true;
    if (n.first === true) r.first = true;
    const changed = new Map<string, Mark>();
    if (known) steps += origins.length * env.writes.length;
    if (known && !over())
      for (const w of env.writes)
        for (const x of origins) {
          const at = starts(w.at, x.path) ? [...x.at, ...w.at.slice(x.path.length)] : starts(x.path, w.at) ? x.at : null;
          if (!at) continue;
          const old = changed.get(ptr(at));
          if (!old) changed.set(ptr(at), { at, write: w.write });
          else if (w.write === 'saving') old.write = 'saving';
        }
    const writes = [...changed.values()];
    if (writes.length) r.writes = writes.map((w) => ({ at: ptr(w.at), write: w.write }));
    const blocked: string[] = [];
    if (known && isObj(n.on)) {
      r.on = {};
      for (const e of Object.keys(n.on).sort()) {
        if (UNSAFE.has(e)) {
          say('unsafe_name', id);
          continue;
        }
        const a = odd ? null : action(n.on[e]!, scope, id, (QUIET[n.type] ?? []).includes(e));
        if (!a) blocked.push(e);
        else if (a.length) r.on[e] = a;
      }
    }
    if (Array.isArray(n.children))
      for (const c of n.children) {
        const slot = typeof c === 'string' && has(env.nodes, c) && env.nodes[c]?.type === 'slot' ? env.slot : null;
        if (slot) {
          weigh(env.nodes[c] as unknown as Json);
          if (!passes(env.nodes[c]!, scope, c)) continue;
          if (slot.free) r.children.push(...slot.children);
          else say('duplicate_key', c);
          slot.free = false;
          continue;
        }
        const x = walk(c, scope, suffix, depth + 1);
        if (x) r.children.push(x);
      }
    else if (isObj(n.children)) {
      const e = n.children as unknown as Each,
        strictly =
          only(n.children as Obj, ['each', 'key', 'node', 'from']) &&
          typeof e.each === 'string' &&
          typeof e.node === 'string' &&
          (e.key === undefined || typeof e.key === 'string'),
        base = strictly ? path(scope, e.each) : null,
        rows: { id: string; scope: Scope }[] = [],
        seen = new Set<string>();
      if (!strictly) say('unknown_field', id); // for example a filter of a later version: no rows, and not all rows
      for (const x of rowsOf(base ? get(env.data, base) : undefined, e.key) ?? []) {
        if (++steps > o.limits.work) break;
        if (seen.has(x.id) || x.id === '' || x.id[0] === '@' || UNSAFE.has(x.id)) {
          say(seen.has(x.id) ? 'duplicate_key' : 'bad_key', id);
          continue;
        }
        seen.add(x.id);
        rows.push({ id: x.id, scope: { path: [...base!, ...x.at], key: x.id, up: scope } });
      }
      // Only the rows of the window are resolved. The renderer moves the window. It keeps the row with the focus or with an open edit.
      // With no count, a list takes its rows from one budget of the surface, and it stops at half of the nodes. So a long list leaves room for the part after it.
      // A count with a fraction is rounded up, so a row that is half visible is drawn.
      const w = (has(view.windows, key) ? view.windows![key] : undefined) ?? {},
        asked = Number.isFinite(w.count) ? Math.ceil(w.count!) : null,
        first = w.first === undefined ? -1 : rows.findIndex((x) => x.id === w.first),
        back = first < 0 && e.from === 'end';
      const start = first >= 0 ? first : back && asked !== null ? Math.max(0, rows.length - asked) : 0;
      r.rows = rows.length;
      for (let n = 0; n < rows.length; n++) {
        const i = back ? rows.length - 1 - n : n,
          row = rows[i]!,
          inside = i >= start && (asked === null ? spare > 0 && count * 2 < o.limits.nodes : i < start + asked);
        if (!inside && !w.keep?.includes(row.id)) continue;
        if (inside && asked === null) spare--;
        const child = walk(e.node, row.scope, `${suffix}[${part(as)}:${part(row.id)}]`, depth + 1);
        if (!child) continue; // the key names the list too, so two lists can use one row node
        child.row = { id: row.id, at: i };
        const mine = env.writes.filter((x) => starts(x.at, row.scope.path));
        if (mine.length) child.write = mine.every((x) => x.write === 'queued') ? 'queued' : 'saving';
        r.children.push(child);
      }
      if (back) r.children.reverse();
    }
    const t = known && has(templates, `${n.type}@${v}`) ? templates[`${n.type}@${v}`]! : undefined;
    if (t) {
      // the component gets its own closed world: /props, /on and /state
      const outer = env,
        on = r.on ?? {},
        want = r.density ?? o.density ?? 'card',
        root = t.roots[want] ?? t.roots.card ?? t.roots.line ?? t.roots.full;
      const state = `${key}:${n.type}@${v}${typeof props['id'] === 'string' || Number.isSafeInteger(props['id']) ? `#${props['id']}` : ''}`,
        kept = get(view.data['local'] ?? {}, ['$state', state]); // another record or another major starts with a new state
      env = {
        nodes: t.nodes,
        data: {
          props,
          on: Object.fromEntries(Object.keys(on).map((e) => [e, true])),
          state: { ...(t.state ?? {}), ...(isObj(kept) ? kept : {}) },
        },
        prefix: `${key}/`,
        state,
        on,
        blocked,
        texts: texts
          .map((x) => ({ at: parseInternalPointer(x.at) ?? [], key: x.key, args: x.args }))
          .filter((x) => x.at[0] === 'props'),
        writes,
        slot: { children: r.children, free: true },
      };
      const body = root ? walk(root, TOP, '', depth + 1) : null;
      env = outer;
      r.children = [];
      if (body) r.body = body;
    }
    return r;
  };
  for (const alias of Object.keys(doc.sources ?? {}).sort()) if (alias === 'local' || alias === 'links') say('reserved_source', alias);
  const tree = walk(doc.root, TOP, '', 1);
  if (over() && complete) {
    complete = false;
    say('limit', doc.root);
  }
  // A person cannot judge a surface with missing parts, so it sends nothing to the host. Local changes still work.
  const quiet = (r: Resolved): void => {
    for (const e of Object.keys(r.on ?? {})) if (r.on![e]!.some((x) => 'type' in x)) delete r.on![e];
    r.children.forEach(quiet);
    if (r.body) quiet(r.body);
  };
  if (!complete && tree) quiet(tree);
  return { tree, complete, diagnostics };
}

/** The sources to open. A param can read `/local`, so a filter, a sort order or a page needs no host action. A source with a part that is not known stays closed. */
export function sourceRefs(
  doc: SurfaceDoc,
  local: Json,
  limits: Limits,
): { refs: { [alias: string]: SourceRef }; diagnostics: Diagnostic[] } {
  const refs: { [alias: string]: SourceRef } = {},
    diagnostics: Diagnostic[] = [];
  for (const alias of Object.keys(doc.sources ?? {}).sort()) {
    const s = doc.sources![alias]!;
    if (
      !aliasOk(alias) ||
      !isObj(s) ||
      typeof s.source !== 'string' ||
      (has(s, 'params') && !isObj(s.params)) ||
      !only(s as unknown as Obj, ['source', 'params'])
    ) {
      diagnostics.push({ code: alias === 'local' || alias === 'links' ? 'reserved_source' : 'unknown_source', node: alias });
      continue;
    }
    if (!s.params) {
      refs[alias] = { source: s.source };
      continue;
    }
    const r = resolve(
      { schema: SCHEMA, id: doc.id, root: alias, nodes: { [alias]: { type: 'stack', props: s.params } } },
      { data: { local } },
      { registry: { stack: [1] }, limits },
    );
    diagnostics.push(...r.diagnostics);
    if (r.tree && !r.tree.texts && !r.diagnostics.length) refs[alias] = { source: s.source, params: r.tree.props };
  }
  return { refs, diagnostics };
}

export type CoreEvent =
  | { kind: 'local'; ops: Op[] }
  | {
      kind: 'mutate';
      mutation: {
        surfaceId: string;
        type: string;
        actionId: string;
        payload?: Json;
        target?: string;
        expect?: { path: string; revision: string };
      };
      optimistic?: Op[];
    };
/** What a press changed on this screen, and the value before it. */
export interface Back {
  path: string;
  set: Json;
  was?: Json;
}
/** What one press gives to the core. The shell supplies `actionId` and `time`, because the core has no random and no clock. `page` is the data of the drawn tree. */
export function press(
  actions: Action[],
  event: { value: Json; actionId: string; time: string },
  surfaceId: string,
  page: Obj,
): { events: CoreEvent[]; back: Back[]; problem: string | null } {
  const events: CoreEvent[] = [],
    back: Back[] = [];
  let now: Json = page['local'] ?? {},
    problem: string | null = null;
  for (const a of actions) {
    let x = close(a, []);
    for (const h of a.holes ?? []) x = put(x, h.at, get(event, parseInternalPointer(h.from)!) ?? null);
    if ('set' in x) {
      const ops: Op[] = [],
        add = (op: Op) => {
          ops.push(op);
          if (op.op === 'add') {
            const target = parseInternalPointer(op.path);
            if (target) now = setLocalAt(now, target, op.value);
          }
        };
      for (const s of x.set) {
        const p = parseInternalPointer(s.path)!,
          was = get(now, p);
        for (let i = 1; i < p.length; i++) if (!isObj(get(now, p.slice(0, i)))) add({ op: 'add', path: ptr(p.slice(0, i)), value: {} });
        add({ op: 'add', path: s.path, value: s.value });
        back.push(was === undefined ? { path: s.path, set: s.value } : { path: s.path, set: s.value, was });
      }
      events.push({ kind: 'local', ops });
      continue;
    }
    const r = finish(x, page);
    problem = r.code ?? problem;
    if (!r.action) return { events: [], back: [], problem };
    const { optimistic, expect, ...m } = r.action,
      mutation = {
        surfaceId,
        actionId: event.actionId,
        ...m,
        ...(expect ? { expect: { path: ptr(expect.path.slice(1, -1) as string[]), revision: expect.revision as string } } : {}),
      };
    events.push(
      optimistic
        ? { kind: 'mutate', mutation, optimistic: optimistic.map((op) => ({ ...op, path: ptr(op.path.slice(1) as string[]) }) as Op) }
        : { kind: 'mutate', mutation },
    );
  }
  return { events, back, problem };
}
/** Puts a draft back when the host refuses the write. It never changes a place that the person changed again. */
export const putBack = (local: Json, back: Back[]): Op[] =>
  [...back].reverse().flatMap((b): Op[] => {
    const now = get(local, parseInternalPointer(b.path)!);
    return now === undefined || canonical(now) !== canonical(b.set)
      ? []
      : [has(b, 'was') ? { op: 'replace', path: b.path, value: b.was! } : { op: 'remove', path: b.path }];
  });
