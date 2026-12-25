// Deterministic fault simulation for the @ergondev/agent-surfaces core state machine.
// Tests all four host levels (listing, position, readYourWrites, none) under:
// - dropped frames
// - out-of-order / restarted epochs
// - reconnect and resync with cursors and awaiting
// - rejected writes and conflicts
// - duplicate actions (double-send idempotency)
// Asserts zero lost writes, zero double writes, zero false-saved states, zero pending left,
// zero diverged end states, and exact click-order preservation.
import {
  applyOps,
  canonical,
  initial,
  reduce,
  view,
  type Effect,
  type Frame,
  type Json,
  type Mutation,
  type MutationResult,
  type Op,
  type Settlement,
  type State,
} from '../runtime/core.js';

export type HostLevel = 'listing' | 'position' | 'readYourWrites' | 'none';

export interface FaultSimulationOptions {
  /** Number of randomized runs per host level. Default: 50. */
  readonly runs?: number;
  /** Deterministic PRNG seed. Default: 20261225. */
  readonly seed?: number;
  /** Maximum mutations per run. Default: 12. */
  readonly writesPerRun?: number;
  /** Host levels to test. Default: all four. */
  readonly levels?: readonly HostLevel[];
}

export interface FaultSimulationStats {
  readonly runs: number;
  readonly writes: number;
  readonly diverged: number;
  readonly doubleApplies: number;
  readonly lostWrites: number;
  readonly falseSaved: number;
  readonly missingDone: number;
  readonly duplicateDone: number;
  readonly pendingLeft: number;
  readonly wrongOrder: number;
  readonly failures: readonly string[];
}

class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    // xorshift32
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 0x100000000;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  int(max: number): number {
    return Math.floor(this.next() * max);
  }
}

interface SubEntry {
  sub: number;
  cursor: string | null;
  awaiting: string[];
  open: boolean;
  sentFirst: boolean;
}

interface InFlightMutation {
  mutation: Mutation;
  deliverAt: number;
  dropReply: boolean;
  duplicate: boolean;
}

interface InFlightFrame {
  sub: number;
  frame: Frame;
  deliverAt: number;
}

interface HistoryEntry {
  seq: number;
  value: Json;
  ops: Op[];
  settles: Settlement[];
}

/**
 * Simulates a single client + single source (`items`) against a host of the given level
 * with injected faults (dropped frames, epoch restarts, reconnects, rejections, duplicate sends).
 */
export function runFaultSimulation(options: FaultSimulationOptions = {}): FaultSimulationStats {
  const runs = options.runs ?? 50;
  const writesPerRun = options.writesPerRun ?? 12;
  const levels = options.levels ?? (['listing', 'position', 'readYourWrites', 'none'] as const);
  const rng = new Rng(options.seed ?? 20261225);

  const failures: string[] = [];
  let totalRuns = 0;
  let totalWrites = 0;
  let diverged = 0;
  let doubleApplies = 0;
  let lostWrites = 0;
  let falseSaved = 0;
  let missingDone = 0;
  let duplicateDone = 0;
  let pendingLeft = 0;
  let wrongOrder = 0;

  for (const level of levels) {
    for (let r = 0; r < runs; r++) {
      totalRuns++;
      const runId = `${level}#${r}`;

      // Host state
      let epochNum = 1;
      const epoch = () => `e${epochNum}`;
      let seq = 0;
      let serverVal: { [k: string]: Json } = { counter: 0, order: [], byId: {} };
      const history: HistoryEntry[] = [{ seq: 0, value: structuredClone(serverVal), ops: [], settles: [] }];
      const idempotency = new Map<string, MutationResult>();
      const rejectedByCancel = new Set<string>();
      const appliedIds: string[] = [];
      const appliedSet = new Set<string>();
      const clickOrder: string[] = [];
      const expectedCommitted = new Set<string>();
      const rejectedIds = new Set<string>();
      const acceptedPending = new Map<string, { mutation: Mutation; runAt: number }>();

      const subs = new Map<number, SubEntry>();
      let activeSub: number | null = null;
      const inFlightMutations: InFlightMutation[] = [];
      const inFlightFrames: InFlightFrame[] = [];
      const activeTimers = new Map<string, number>();
      const doneCounts = new Map<string, number>();
      const doneOutcomes = new Map<string, string>();
      let state: State = initial();
      let tick = 0;

      const makeSnapshot = (awaiting: string[]): Frame => {
        const frame: Frame = {
          type: 'snapshot',
          epoch: epoch(),
          seq,
          value: structuredClone(serverVal),
          cursor: `${epoch()}:${seq}`,
        };
        if (level === 'listing') {
          const settles: Settlement[] = [];
          for (const id of awaiting) {
            if (acceptedPending.has(id)) {
              settles.push({ actionId: id, pending: true });
            } else if (appliedSet.has(id)) {
              const rec = idempotency.get(id);
              settles.push(
                rec?.revision !== undefined
                  ? { actionId: id, revision: rec.revision }
                  : { actionId: id },
              );
            } else if (rejectedIds.has(id)) {
              settles.push({
                actionId: id,
                error: { code: 'REJECTED', message: 'Rejected' },
              });
            }
          }
          frame.settles = settles;
        }
        return frame;
      };

      const broadcastDelta = (ops: Op[], settles: Settlement[]): void => {
        if (activeSub === null) return;
        const s = subs.get(activeSub);
        if (!s || !s.open || !s.sentFirst) return;
        const frame: Frame = {
          type: 'delta',
          epoch: epoch(),
          base: seq - 1,
          seq,
          ops,
          cursor: `${epoch()}:${seq}`,
        };
        if (level === 'listing') {
          frame.settles = settles;
        }
        // Fault: randomly drop a delta frame (except after quiescing).
        if (rng.chance(0.25)) return;
        inFlightFrames.push({ sub: activeSub, frame, deliverAt: tick + 1 + rng.int(3) });
      };

      const applyOnServer = (m: Mutation): { rev: string; pos: { epoch: string; seq: number } } => {
        const id = m.actionId;
        if (appliedSet.has(id)) {
          doubleApplies++;
          failures.push(`${runId}: double apply for ${id}`);
        }
        appliedSet.add(id);
        appliedIds.push(id);

        const nextCounter = ((serverVal['counter'] as number) ?? 0) + 1;
        const payload = m.payload as { key?: string; value?: Json } | undefined;
        const key = payload?.key ?? id;
        const val = payload?.value ?? nextCounter;
        const ops: Op[] = [
          { op: 'replace', path: '/counter', value: nextCounter },
          { op: 'add', path: `/byId/${key}`, value: val },
          { op: 'add', path: '/order/-', value: key },
        ];
        const res = applyOps(serverVal, ops, false);
        if (res.ok) {
          serverVal = res.value as { [k: string]: Json };
        }
        seq++;
        const rev = `r${seq}`;
        const settles: Settlement[] = [{ actionId: id, revision: rev }];
        history.push({ seq, value: structuredClone(serverVal), ops, settles });
        broadcastDelta(ops, settles);
        return { rev, pos: { epoch: epoch(), seq } };
      };

      const executeMutation = (m: Mutation): MutationResult => {
        const id = m.actionId;
        // H1: idempotency check
        const cached = idempotency.get(id);
        if (cached) return cached;

        // H9: stale epoch check
        if (m.epoch !== undefined && m.epoch !== epoch()) {
          return {
            ok: false,
            outcome: 'unknown',
            error: { code: 'STALE_EPOCH', message: 'Epoch changed' },
            actionId: id,
          };
        }

        // H12: record cancelled IDs before processing
        if (m.cancel) {
          for (const cid of m.cancel) {
            if (!idempotency.has(cid)) {
              rejectedByCancel.add(cid);
              idempotency.set(cid, {
                ok: false,
                outcome: 'rejected',
                error: { code: 'CANCELLED', message: 'Cancelled by client' },
                actionId: cid,
              });
            }
          }
        }

        if (rejectedByCancel.has(id)) {
          return idempotency.get(id)!;
        }

        // Simulated conflict/rejection
        if (m.type === 'reject') {
          rejectedIds.add(id);
          const result: MutationResult = {
            ok: false,
            outcome: 'rejected',
            error: { code: 'CONFLICT', message: 'Rejected by host' },
            actionId: id,
          };
          idempotency.set(id, result);
          return result;
        }

        // Level 1 can accept async jobs; preserve FIFO order when jobs are already queued.
        if (level === 'listing' && (acceptedPending.size > 0 || rng.chance(0.25))) {
          let maxRunAt = tick + 1;
          for (const job of acceptedPending.values()) {
            if (job.runAt > maxRunAt) maxRunAt = job.runAt;
          }
          acceptedPending.set(id, { mutation: m, runAt: maxRunAt + 1 + rng.int(2) });
          const result: MutationResult = { ok: true, outcome: 'accepted', actionId: id };
          idempotency.set(id, result);
          return result;
        }

        const { rev, pos } = applyOnServer(m);
        expectedCommitted.add(id);
        const result: MutationResult = { ok: true, outcome: 'applied', actionId: id, revision: rev };
        if (level === 'position') {
          result.at = pos;
        } else if (level === 'readYourWrites') {
          result.readYourWrites = true;
        }
        idempotency.set(id, result);
        return result;
      };

      const processEffects = (effects: Effect[]): void => {
        for (const eff of effects) {
          switch (eff.kind) {
            case 'subscribe': {
              // Close previous active sub
              if (activeSub !== null) {
                const prev = subs.get(activeSub);
                if (prev) prev.open = false;
              }
              activeSub = eff.sub;
              const entry: SubEntry = {
                sub: eff.sub,
                cursor: eff.cursor,
                awaiting: [...eff.awaiting],
                open: true,
                sentFirst: false,
              };
              subs.set(eff.sub, entry);
              // Honour resume cursor when it belongs to the current epoch.
              let firstFrame: Frame | null = null;
              if (entry.cursor && entry.cursor.startsWith(`${epoch()}:`)) {
                const cursorSeq = Number(entry.cursor.slice(epoch().length + 1));
                const idx = history.findIndex((h) => h.seq === cursorSeq);
                if (idx >= 0 && idx < history.length - 1) {
                  const ops: Op[] = [];
                  const settles: Settlement[] = [];
                  for (let i = idx + 1; i < history.length; i++) {
                    ops.push(...history[i]!.ops);
                    settles.push(...history[i]!.settles);
                  }
                  firstFrame = {
                    type: 'delta',
                    epoch: epoch(),
                    base: cursorSeq,
                    seq,
                    ops,
                    cursor: `${epoch()}:${seq}`,
                    ...(level === 'listing' ? { settles } : {}),
                  };
                }
              }
              if (!firstFrame) {
                firstFrame = makeSnapshot(entry.awaiting);
              }
              entry.sentFirst = true;
              inFlightFrames.push({
                sub: eff.sub,
                frame: firstFrame,
                deliverAt: tick + 1 + rng.int(2),
              });
              break;
            }
            case 'close': {
              if (activeSub !== null) {
                const prev = subs.get(activeSub);
                if (prev) prev.open = false;
                activeSub = null;
              }
              break;
            }
            case 'send': {
              const dropReply = rng.chance(0.2);
              const duplicate = rng.chance(0.2);
              inFlightMutations.push({
                mutation: eff.mutation,
                deliverAt: tick + 1 + rng.int(3),
                dropReply,
                duplicate: false,
              });
              if (duplicate) {
                // Send a duplicate copy over the wire to verify host idempotency (H1).
                inFlightMutations.push({
                  mutation: eff.mutation,
                  deliverAt: tick + 1 + rng.int(4),
                  dropReply: true,
                  duplicate: true,
                });
              }
              break;
            }
            case 'timer': {
              activeTimers.set(eff.actionId, tick + 4);
              break;
            }
            case 'done': {
              const count = (doneCounts.get(eff.actionId) ?? 0) + 1;
              doneCounts.set(eff.actionId, count);
              doneOutcomes.set(eff.actionId, eff.outcome);
              activeTimers.delete(eff.actionId);
              if (count > 1) {
                duplicateDone++;
                failures.push(`${runId}: duplicate done for ${eff.actionId}`);
              }
              if (eff.outcome === 'confirmed' && !appliedSet.has(eff.actionId)) {
                falseSaved++;
                failures.push(`${runId}: false confirmed for ${eff.actionId}`);
              }
              break;
            }
            case 'persist':
              break;
          }
        }
      };

      const dispatch = (event: Parameters<typeof reduce>[1]): void => {
        const res = reduce(state, event);
        state = res.state;
        processEffects(res.effects);
      };

      // Open the single source `items`.
      dispatch({
        kind: 'open',
        sources: { items: { source: 'items' } },
        limits: { attempts: 8 },
      });

      // Run main event loop with fault injection.
      const totalClicks = 1 + rng.int(writesPerRun);
      let clicked = 0;

      for (tick = 1; tick <= 120; tick++) {
        // Trigger new clicks
        if (clicked < totalClicks && rng.chance(0.45)) {
          clicked++;
          totalWrites++;
          const actionId = `a${clicked}`;
          clickOrder.push(actionId);
          const reject = rng.chance(0.15);
          const ops: Op[] = reject
            ? [{ op: 'add', path: `/byId/${actionId}`, value: 'temp' }]
            : [
                { op: 'add', path: `/byId/${actionId}`, value: clicked },
                { op: 'add', path: '/order/-', value: actionId },
              ];
          dispatch({
            kind: 'mutate',
            mutation: {
              surfaceId: 'sim',
              type: reject ? 'reject' : 'add',
              actionId,
              target: 'items',
              payload: { key: actionId, value: clicked },
            },
            optimistic: ops,
          });
        }

        // Complete accepted async jobs
        for (const [id, job] of Array.from(acceptedPending.entries())) {
          if (job.runAt <= tick) {
            acceptedPending.delete(id);
            applyOnServer(job.mutation);
            expectedCommitted.add(id);
          }
        }

        // Inject occasional epoch restart (H8: ends old sub with `lost` first)
        if (clicked < totalClicks && rng.chance(0.05) && activeSub !== null) {
          epochNum++;
          seq = 0;
          // Roll back history to the new epoch baseline so stale cursors cannot match.
          history.length = 0;
          history.push({ seq: 0, value: structuredClone(serverVal), ops: [], settles: [] });
          // Drop dead-epoch `at` positions from cached idempotency replies so a
          // position-level host never asks the client to wait on a vanished epoch.
          for (const [cid, cached] of idempotency.entries()) {
            if (cached.at && cached.at.epoch !== epoch()) {
              const { at: _oldAt, ...rest } = cached;
              idempotency.set(cid, rest);
            }
          }
          const oldSub = activeSub;
          const s = subs.get(oldSub);
          if (s && s.open) {
            s.open = false;
            inFlightFrames.push({
              sub: oldSub,
              frame: { type: 'lost' },
              deliverAt: tick,
            });
          }
        }

        // Deliver frames
        for (let i = inFlightFrames.length - 1; i >= 0; i--) {
          const item = inFlightFrames[i]!;
          if (item.deliverAt > tick) continue;
          inFlightFrames.splice(i, 1);
          dispatch({ kind: 'frame', alias: 'items', sub: item.sub, frame: item.frame });
        }

        // Deliver mutations
        for (let i = inFlightMutations.length - 1; i >= 0; i--) {
          const item = inFlightMutations[i]!;
          if (item.deliverAt > tick) continue;
          inFlightMutations.splice(i, 1);
          const result = executeMutation(item.mutation);
          if (!item.dropReply) {
            dispatch({ kind: 'result', actionId: item.mutation.actionId, result });
          } else if (!item.duplicate) {
            // Transport returns unknown when reply is dropped (T1)
            dispatch({
              kind: 'result',
              actionId: item.mutation.actionId,
              result: { ok: false, outcome: 'unknown', actionId: item.mutation.actionId },
            });
          }
        }

        // Fire timers
        for (const [actionId, fireAt] of Array.from(activeTimers.entries())) {
          if (fireAt <= tick) {
            activeTimers.delete(actionId);
            dispatch({ kind: 'timer', actionId });
          }
        }

        // Stop early once all clicks sent and everything settled cleanly
        if (
          clicked === totalClicks &&
          inFlightMutations.length === 0 &&
          inFlightFrames.length === 0 &&
          acceptedPending.size === 0 &&
          state.pending.length === 0
        ) {
          break;
        }
      }

      // Quiesce: deliver any remaining jobs, frames, mutations, and timers until settled.
      for (let settleStep = 0; settleStep < 200; settleStep++) {
        tick++;

        // Complete pending async jobs in FIFO order.
        for (const [id, job] of Array.from(acceptedPending.entries())) {
          if (job.runAt <= tick) {
            acceptedPending.delete(id);
            applyOnServer(job.mutation);
            expectedCommitted.add(id);
          }
        }

        // Deliver all pending frames.
        for (let i = inFlightFrames.length - 1; i >= 0; i--) {
          const item = inFlightFrames[i]!;
          if (item.deliverAt > tick) continue;
          inFlightFrames.splice(i, 1);
          dispatch({ kind: 'frame', alias: 'items', sub: item.sub, frame: item.frame });
        }

        // Deliver all pending mutations.
        for (let i = inFlightMutations.length - 1; i >= 0; i--) {
          const item = inFlightMutations[i]!;
          if (item.deliverAt > tick) continue;
          inFlightMutations.splice(i, 1);
          const result = executeMutation(item.mutation);
          if (!item.duplicate) {
            dispatch({ kind: 'result', actionId: item.mutation.actionId, result });
          }
        }

        // Fire due timers.
        for (const [actionId, fireAt] of Array.from(activeTimers.entries())) {
          if (fireAt <= tick) {
            activeTimers.delete(actionId);
            dispatch({ kind: 'timer', actionId });
          }
        }

        if (
          acceptedPending.size === 0 &&
          inFlightMutations.length === 0 &&
          inFlightFrames.length === 0 &&
          state.pending.length === 0
        ) {
          if (activeSub !== null) {
            dispatch({
              kind: 'frame',
              alias: 'items',
              sub: activeSub,
              frame: makeSnapshot([]),
            });
          }
          break;
        }
      }

      // Final invariants check
      if (state.pending.length > 0) {
        pendingLeft += state.pending.length;
        failures.push(`${runId}: ${state.pending.length} pending writes left`);
      }

      for (const id of clickOrder) {
        if ((doneCounts.get(id) ?? 0) !== 1) {
          missingDone++;
          failures.push(`${runId}: write ${id} done count=${doneCounts.get(id) ?? 0}`);
        }
        const outcome = doneOutcomes.get(id);
        if (expectedCommitted.has(id) && outcome === 'rejected') {
          lostWrites++;
          failures.push(`${runId}: committed write ${id} reported rejected`);
        }
        if (outcome === 'confirmed' && !appliedSet.has(id)) {
          falseSaved++;
          failures.push(`${runId}: unapplied write ${id} reported confirmed`);
        }
        if (outcome === 'unconfirmed') {
          lostWrites++;
          failures.push(`${runId}: write ${id} ended unexpectedly as unconfirmed`);
        }
      }

      // Check click order matches server apply order (ignoring rejected writes).
      const expectedOrder = clickOrder.filter((id) => appliedSet.has(id));
      if (canonical(appliedIds) !== canonical(expectedOrder)) {
        wrongOrder++;
        failures.push(
          `${runId}: server order ${JSON.stringify(appliedIds)} != click order ${JSON.stringify(expectedOrder)}`,
        );
      }

      // Final view value must equal server value.
      const finalView = view(state);
      if (canonical(finalView.data['items']) !== canonical(serverVal)) {
        diverged++;
        failures.push(
          `${runId}: diverged client=${canonical(finalView.data['items'])} server=${canonical(serverVal)}`,
        );
      }
    }
  }

  return {
    runs: totalRuns,
    writes: totalWrites,
    diverged,
    doubleApplies,
    lostWrites,
    falseSaved,
    missingDone,
    duplicateDone,
    pendingLeft,
    wrongOrder,
    failures,
  };
}
