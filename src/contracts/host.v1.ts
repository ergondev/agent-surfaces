// Host adapter contract for @ergondev/agent-surfaces. All new fields are optional so 0.1.0 hosts continue to work.
import type { SurfaceHostAdapterV1 } from '../core/contracts.js';
import type { SurfaceDataBindingV1 } from './binding.v1.js';
import type { SurfaceAssetsV1 } from './models.v1.js';
import type { SurfaceLimitsV1 } from './surface.v1.js';

/**
 * `open`: changes the view. It goes through `dispatch`, with no optimistic change and no retry.
 * `write`: goes through `mutate`.
 * `guarded`: approves, deletes, pays, publishes, sends to another person, or changes rights.
 * A surface from an agent cannot send it directly; it can only ask for it.
 */
export type ActionKindV1 = 'open' | 'write' | 'guarded';

export interface SurfaceHostV1 extends SurfaceHostAdapterV1 {
  readonly binding?: SurfaceDataBindingV1;
  readonly assets?: SurfaceAssetsV1;
  /** Missing or empty: no links and no images from data. */
  readonly allow?: {
    readonly linkSchemes: readonly string[];
    readonly imageOrigins: readonly string[];
  };
  readonly limits?: SurfaceLimitsV1;
  /** An action type that is not in the list is refused. */
  readonly actions?: Readonly<Record<string, ActionKindV1>>;
  /** What this host knows. An agent reads it before it writes a surface. */
  readonly knows?: {
    readonly schemas: readonly string[];
    readonly components: Readonly<Record<string, readonly number[]>>;
  };
}
