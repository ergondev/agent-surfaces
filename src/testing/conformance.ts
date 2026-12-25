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
  /** Optional observer returning how many times `actionId` actually took effect on the host. */
  readonly getEffectCount?: (actionId: string) => number | Promise<number>;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function waitForFrame(
  binding: SurfaceDataBindingV1,
  ref: SurfaceSourceRefV1,
  predicate: (frame: SurfaceFrameV1) => boolean,
  timeoutMs: number,
): Promise<SurfaceFrameV1> {
  return new Promise((resolve, reject) => {
    let done = false;
    let sub: { close(): void } | undefined;
    let syncedClose = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      sub?.close();
      reject(new Error(`Timed out waiting for frame after ${timeoutMs}ms`));
    }, timeoutMs);

    sub = binding.subscribe(ref, (frame) => {
      if (done) return;
      if (predicate(frame)) {
        done = true;
        clearTimeout(timer);
        if (sub) sub.close();
        else syncedClose = true;
        resolve(frame);
      }
    });
    if (syncedClose) {
      sub.close();
    }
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
  const { binding, ref, makeMutation, timeoutMs = 5000, getEffectCount } = options;
  const checks: ConformanceCheckResult[] = [];
  let initialSnapshot: (SurfaceFrameV1 & { type: 'snapshot' }) | null = null;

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
      initialSnapshot = frame;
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
    const first = await withTimeout(binding.mutate(mutation, ref), timeoutMs, 'first mutate');
    const validOutcomes = new Set(['applied', 'accepted', 'rejected', 'unknown']);
    if (!validOutcomes.has(first.outcome)) {
      checks.push({
        name: 'mutation-outcome',
        passed: false,
        error: `Invalid outcome: ${String(first.outcome)}`,
      });
    } else if (first.outcome === 'unknown') {
      checks.push({
        name: 'mutation-outcome',
        passed: false,
        error: 'Mutation returned outcome "unknown"; conformance requires a determinate outcome',
      });
    } else {
      checks.push({ name: 'mutation-outcome', passed: true });
    }

    const second = await withTimeout(binding.mutate(mutation, ref), timeoutMs, 'duplicate mutate');
    let effectCountError: string | undefined;
    if (getEffectCount) {
      const effects = await getEffectCount(actionId);
      if (effects > 1) {
        effectCountError = `Duplicate actionId applied ${effects} times (expected <= 1)`;
      }
    } else if (first.outcome === 'applied' && initialSnapshot) {
      // Best-effort check: if snapshot seq advances between duplicate calls with identical epoch
      // and the host doesn't supply `getEffectCount`, verify the second call returned the same result.
      try {
        const afterDup = await waitForFrame(
          binding,
          ref,
          (f) => f.type === 'snapshot' || (f.type === 'error' && f.fatal),
          timeoutMs,
        );
        if (
          afterDup.type === 'snapshot' &&
          afterDup.epoch === initialSnapshot.epoch &&
          afterDup.seq > initialSnapshot.seq + 1
        ) {
          effectCountError = `Duplicate actionId advanced seq from ${initialSnapshot.seq} to ${afterDup.seq} (expected <= ${initialSnapshot.seq + 1})`;
        }
      } catch {
        // Ignore timeout on post-duplicate snapshot probe.
      }
    }

    if (effectCountError) {
      checks.push({
        name: 'mutation-idempotency',
        passed: false,
        error: effectCountError,
      });
    } else if (second.outcome === 'unknown') {
      checks.push({
        name: 'mutation-idempotency',
        passed: false,
        error: 'Duplicate actionId returned outcome "unknown"',
      });
    } else if (second.outcome !== first.outcome) {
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
