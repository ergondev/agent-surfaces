// Host conformance kit for SurfaceDataBindingV1 implementations.
import type {
  SurfaceDataBindingV1,
  SurfaceFrameV1,
  SurfaceMutationV1,
  SurfaceSourceRefV1,
} from '../contracts/binding.v1.js';

export interface ConformanceCheckResult {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
}

export interface ConformanceReport {
  readonly passed: boolean;
  readonly checks: readonly ConformanceCheckResult[];
}

export interface ConformanceOptions {
  readonly binding: SurfaceDataBindingV1;
  readonly ref: SurfaceSourceRefV1;
  readonly makeMutation: (actionId: string) => SurfaceMutationV1;
  readonly timeoutMs?: number;
}

function waitForFrame(
  binding: SurfaceDataBindingV1,
  ref: SurfaceSourceRefV1,
  predicate: (frame: SurfaceFrameV1) => boolean,
  timeoutMs: number,
): Promise<SurfaceFrameV1> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      sub.close();
      reject(new Error(`Timed out waiting for frame after ${timeoutMs}ms`));
    }, timeoutMs);

    const sub = binding.subscribe(ref, (frame) => {
      if (done) return;
      if (predicate(frame)) {
        done = true;
        clearTimeout(timer);
        sub.close();
        resolve(frame);
      }
    });
  });
}

/**
 * Runs a basic conformance suite against a live `SurfaceDataBindingV1` implementation:
 * 1. First data frame arrives (snapshot).
 * 2. Mutation settles with a valid contract outcome.
 * 3. Duplicate mutation with the same `actionId` is idempotent (H1).
 */
export async function runBindingConformance(
  options: ConformanceOptions,
): Promise<ConformanceReport> {
  const { binding, ref, makeMutation, timeoutMs = 5000 } = options;
  const checks: ConformanceCheckResult[] = [];

  // 1. Initial snapshot check
  try {
    const frame = await waitForFrame(
      binding,
      ref,
      (f) => f.type === 'snapshot' || (f.type === 'error' && f.fatal),
      timeoutMs,
    );
    if (frame.type !== 'snapshot') {
      checks.push({
        name: 'initial-snapshot',
        passed: false,
        error: `Expected snapshot, received ${frame.type}`,
      });
    } else {
      checks.push({ name: 'initial-snapshot', passed: true });
    }
  } catch (err) {
    checks.push({
      name: 'initial-snapshot',
      passed: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Mutation contract check + 3. Idempotency check (H1)
  const actionId = `conformance-${Date.now()}`;
  const mutation = makeMutation(actionId);
  try {
    const first = await binding.mutate(mutation, ref);
    const validOutcomes = new Set(['applied', 'accepted', 'rejected', 'unknown']);
    if (!validOutcomes.has(first.outcome)) {
      checks.push({
        name: 'mutation-outcome',
        passed: false,
        error: `Invalid outcome: ${String(first.outcome)}`,
      });
    } else {
      checks.push({ name: 'mutation-outcome', passed: true });
    }

    const second = await binding.mutate(mutation, ref);
    if (second.outcome !== first.outcome) {
      checks.push({
        name: 'mutation-idempotency',
        passed: false,
        error: `Duplicate actionId returned different outcome: ${first.outcome} vs ${second.outcome}`,
      });
    } else {
      checks.push({ name: 'mutation-idempotency', passed: true });
    }
  } catch (err) {
    checks.push({
      name: 'mutation-outcome',
      passed: false,
      error: `mutate() must not reject: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
}
