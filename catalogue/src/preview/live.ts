// Runs a surface document on the core of the package: `resolve` gives the tree, `press` gives the events, and `applyOps` changes the local state.
import type { PlacementV1, PrimitiveNameV1, PrimitivesV1, ValueV1 } from '../../../src/contracts/index.js';
import {
  SURFACE_DOCUMENT_SCHEMA_V1,
  applyOps,
  press,
  resolve,
  type Action,
  type CoreEvent,
  type Json,
  type Node as DocNode,
  type Resolved,
  type SurfaceDoc,
} from '../../../src/runtime/index.js';
import { draw } from './draw.js';

type Data = { [k: string]: Json };
export type Mutation = Extract<CoreEvent, { kind: 'mutate' }>['mutation'];

// ---------------------------------------------------------------- writing a document as a tree

type Live = { readonly $bind: string; readonly else?: unknown } | { readonly $event: string } | { readonly $map: ValueV1 } | { readonly $is: readonly [ValueV1, ValueV1] };
export type Bound<P> = { readonly [K in keyof P]: P[K] | Live };

interface Test {
  readonly value: unknown;
  readonly equals?: unknown;
  readonly not?: boolean;
}
export interface Tree {
  readonly type: PrimitiveNameV1;
  readonly props: object;
  readonly name?: string;
  /** With a list, all of them must be true. */
  readonly when?: Test | readonly Test[];
  readonly on?: Readonly<Record<string, unknown>>;
  readonly children?: readonly Tree[] | { readonly each: string; readonly node: Tree };
}

/** One node of a document. The compiler checks the props against the contract. */
export const t = <T extends PrimitiveNameV1>(type: T, props: Bound<PrimitivesV1[T] & PlacementV1>, more: Omit<Tree, 'type' | 'props'> = {}): Tree => ({ type, props, ...more });

export function documentOf(id: string, tree: Tree, sources?: SurfaceDoc['sources']): SurfaceDoc {
  const nodes: { [id: string]: DocNode } = {};
  const add = (node: Tree, at: string): string => {
    const { children, props, ...rest } = node;
    nodes[at] = {
      ...(rest as Omit<DocNode, 'props' | 'children'>),
      props: props as Json,
      ...(children === undefined
        ? {}
        : { children: 'each' in children ? { each: children.each, node: add(children.node, `${at}-row`) } : children.map((child, i) => add(child, `${at}-${i + 1}`)) }),
    };
    return at;
  };
  add(tree, 'root');
  return { schema: SURFACE_DOCUMENT_SCHEMA_V1, id, ...(sources ? { sources } : {}), root: 'root', nodes };
}

// ---------------------------------------------------------------- running it

const NAMES: { readonly [T in PrimitiveNameV1]: true } = {
  stack: true, grid: true, list: true, card: true, group: true, tabs: true, disclosure: true, overlay: true, divider: true,
  text: true, markdown: true, code: true, image: true, icon: true, media: true, badge: true, status: true, avatar: true, link: true,
  progress: true, sparkline: true, table: true, time: true,
  button: true, field: true, toggle: true, select: true, slider: true, editable_text: true,
};
/** The closed list of the contract. The compiler refuses this file when a name is missing or not known. */
export const PRIMITIVES = Object.keys(NAMES) as readonly PrimitiveNameV1[];

const OPTIONS = {
  registry: Object.fromEntries(PRIMITIVES.map((name) => [name, [1]])),
  limits: { depth: 32, nodes: 2000, rows: 200, work: 200_000 },
};

export interface Host {
  /** The data of the sources, by alias. */
  readonly data?: Data;
  /** The action types that this document can send. */
  readonly actions?: readonly string[];
  act?(mutation: Mutation): void;
}

export const resolveDocument = (doc: SurfaceDoc, host: Host, local: Json = {}): ReturnType<typeof resolve> =>
  resolve(doc, { data: { ...host.data, local } }, { ...OPTIONS, actions: [...(host.actions ?? [])] });

export interface EventLine {
  readonly event: string;
  readonly value: unknown;
  /** Set when the event goes to the host. */
  readonly mutation?: Mutation;
}

export class Surfaces {
  /** What the core refused in the last drawing of each document. */
  readonly refused = new Map<string, readonly string[]>();
  private readonly local = new Map<string, Json>();
  private sent = 0;

  constructor(private readonly changed: (line: EventLine) => void) {}

  reset(id: string): void {
    this.local.delete(id);
    this.refused.delete(id);
  }

  /** Opens a document in a state that a person could reach by hand. */
  start(id: string, local: Json): void {
    this.reset(id);
    this.local.set(id, local);
  }

  /** A text that the person changed in the document, or nothing. */
  textOf(id: string, name: string): string | undefined {
    const local = this.local.get(id);
    const value = typeof local === 'object' && local !== null && !Array.isArray(local) ? local[name] : undefined;
    return typeof value === 'string' ? value : undefined;
  }

  draw(doc: SurfaceDoc, host: Host = {}): HTMLElement {
    const local = this.local.get(doc.id) ?? {};
    const { tree, diagnostics } = resolveDocument(doc, host, local);
    this.refused.set(doc.id, diagnostics.map(({ code }) => code));
    if (!tree) throw new Error(`Surface ${doc.id} has no tree`);
    const page: Data = { ...host.data, local };
    const fire = (event: string, actions: Action[]) => (value: unknown) => {
      const out = press(actions, { value: value as Json, actionId: `demo-${++this.sent}`, time: new Date().toISOString() }, doc.id, page);
      let next: Json = this.local.get(doc.id) ?? {},
        mutation: Mutation | undefined;
      for (const e of out.events) {
        if (e.kind === 'mutate') mutation = e.mutation;
        else {
          const done = applyOps(next, e.ops);
          if (done.ok) next = done.value;
        }
      }
      this.local.set(doc.id, next);
      if (mutation) host.act?.(mutation);
      this.changed({ event, value, ...(mutation ? { mutation } : {}) });
    };
    const build = (node: Resolved): HTMLElement => {
      const { grow, from, upTo, stick, ...props } = node.props as Data & PlacementV1;
      const el = draw(
        {
          type: node.type as PrimitiveNameV1,
          key: node.key,
          name: typeof node.name === 'string' ? node.name : undefined,
          scope: doc.id,
          on: Object.fromEntries(Object.entries(node.on ?? {}).map(([event, actions]) => [event, fire(event, actions)])),
          children: node.children.map(build),
          place: { ...(grow ? { grow } : {}), ...(from ? { from } : {}), ...(upTo ? { upTo } : {}), ...(stick ? { stick } : {}) },
        },
        props as never,
      );
      if (node.row) el.dataset['row'] = node.row.id;
      return el;
    };
    return build(tree);
  }
}
