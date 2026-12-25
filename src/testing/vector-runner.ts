// Shared vector runner for @ergondev/agent-surfaces.
// Compares canonical JSON output byte-for-byte against stored expectations.
import {
  canonical,
  initial,
  reduce,
  view,
  type Effect,
  type Event,
} from '../runtime/core.js';
import {
  press,
  putBack,
  resolve,
  sourceRefs,
  type Action,
  type Back,
  type Limits,
  type Options,
  type SurfaceDoc,
  type ViewIn,
} from '../runtime/surface.js';
import type { Json } from '../runtime/core.js';

export interface ReduceVector {
  readonly kind: 'reduce';
  readonly name: string;
  readonly events: readonly Event[];
  readonly view: string;
  readonly effects: string;
}

export interface ResolveVector {
  readonly kind: 'resolve';
  readonly name: string;
  readonly doc: SurfaceDoc;
  readonly view: ViewIn;
  readonly options: Options;
  readonly expect: string;
}

export interface PressVector {
  readonly kind: 'press';
  readonly name: string;
  readonly actions: readonly Action[];
  readonly event: { readonly value: Json; readonly actionId: string; readonly time: string };
  readonly surfaceId: string;
  readonly page: Record<string, Json>;
  readonly expect: string;
}

export interface PutBackVector {
  readonly kind: 'putback';
  readonly name: string;
  readonly local: Json;
  readonly back: readonly Back[];
  readonly expect: string;
}

export interface SourcesVector {
  readonly kind: 'sources';
  readonly name: string;
  readonly doc: SurfaceDoc;
  readonly local: Json;
  readonly limits: Limits;
  readonly expect: string;
}

export type TestVector =
  | ReduceVector
  | ResolveVector
  | PressVector
  | PutBackVector
  | SourcesVector;

export interface VectorDiff {
  readonly name: string;
  readonly field: string;
  readonly got: string;
  readonly want: string;
}

export interface VectorRunReport {
  readonly total: number;
  readonly diffs: VectorDiff[];
}

export function runVectorCase(vector: TestVector): VectorDiff[] {
  const diffs: VectorDiff[] = [];
  const check = (field: string, got: string, want: string): void => {
    if (got !== want) {
      diffs.push({ name: vector.name, field, got, want });
    }
  };

  switch (vector.kind) {
    case 'reduce': {
      let state = initial();
      const effects: Effect[] = [];
      for (const event of vector.events) {
        const r = reduce(state, event);
        state = r.state;
        effects.push(...r.effects);
      }
      check('view', canonical(view(state)), vector.view);
      check('effects', canonical(effects), vector.effects);
      break;
    }
    case 'resolve':
      check('expect', canonical(resolve(vector.doc, vector.view, vector.options)), vector.expect);
      break;
    case 'press':
      check(
        'expect',
        canonical(
          press(
            vector.actions as Action[],
            vector.event,
            vector.surfaceId,
            vector.page,
          ),
        ),
        vector.expect,
      );
      break;
    case 'putback':
      check('expect', canonical(putBack(vector.local, vector.back as Back[])), vector.expect);
      break;
    case 'sources':
      check('expect', canonical(sourceRefs(vector.doc, vector.local, vector.limits)), vector.expect);
      break;
  }

  return diffs;
}

export function runVectors(vectors: readonly TestVector[]): VectorRunReport {
  const diffs: VectorDiff[] = [];
  for (const vector of vectors) {
    diffs.push(...runVectorCase(vector));
  }
  return { total: vectors.length, diffs };
}
