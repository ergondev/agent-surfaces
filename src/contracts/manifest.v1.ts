// Component manifest contract for @ergondev/agent-surfaces. One file for each component and major.
import type { BindV1, DensityV1, ValueV1 } from './surface.v1.js';
import type { TweakV1 } from './models.v1.js';

export type StateIdV1 = 'loading' | 'empty' | 'normal' | 'long-text' | 'error' | 'no-permission';

export interface ComponentManifestV1 {
  readonly schema: 'agent-surfaces.component-manifest.v1';
  readonly id: string;
  /** The contract. A new major when a field, an event or a meaning changes in a way that an old document does not expect. */
  readonly major: number;
  /** `major.minor.patch`. */
  readonly version: string;
  /** `template`: data only. `engine`: native code, and the template is the fallback. */
  readonly class: 'template' | 'engine';
  readonly region: 'shell' | 'feed' | 'canvas' | 'multiplayer';
  readonly label: 'draft' | 'review' | 'approved' | 'deprecated';
  readonly summary: string;
  /** Helps an agent choose the correct component without guessing. */
  readonly useWhen?: readonly string[];
  readonly notWhen?: readonly {
    readonly case: string;
    /** The id of a better component. */
    readonly use: string;
  }[];
  /** JSON Schema of the props. */
  readonly props: { readonly $ref: string };
  /** Each event, and the action type that a surface normally sends for it. */
  readonly events: Readonly<
    Record<
      string,
      {
        readonly action: string;
        readonly value: { readonly $ref: string };
        /** Fires while a person types or inspects, so it never goes to the host. */
        readonly quiet?: boolean;
      }
    >
  >;
  readonly densities: readonly DensityV1[];
  /** Controls for an inspector panel. Missing controls come from the schema. */
  readonly controls: Readonly<Record<string, TweakV1['control'] & { readonly tryLong?: boolean }>>;
  /** Six canonical states are required. A component can have more. */
  readonly states: readonly { readonly id: StateIdV1 | (string & {}); readonly file: string }[];
  /** The version in each renderer. Null: not built, so the fallback shows. */
  readonly platforms: Readonly<Record<'web' | 'rust' | 'compose' | 'swiftui', string | null>>;
  /** Migration descriptor from the previous major version. */
  readonly replaces?: {
    readonly major: number;
    /** Data, not code: each new prop is a value that reads the old props at `/props`. */
    readonly props: Readonly<Record<string, ValueV1>> | null;
    /** The same for saved state. Null: an open component with typed text stays on the old major. */
    readonly state: Readonly<Record<string, BindV1>> | null;
    /** Old event name to new event name. */
    readonly events: Readonly<Record<string, string>>;
    readonly notes: string;
  };
  readonly deprecated?: {
    readonly reason: string;
    readonly use: string;
    readonly until: string;
  };
  readonly changes: readonly { readonly version: string; readonly date: string; readonly text: string }[];
  /** Human review status. */
  readonly review: {
    readonly status: 'waiting' | 'approved' | 'change';
    readonly by: string | null;
    readonly date: string | null;
    readonly note: string | null;
  };
}
