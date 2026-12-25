import { describe, expect, it } from 'vitest';

import { runFaultSimulation } from '../src/testing/fault-simulator.js';

describe('core fault simulation', () => {
  it('maintains all invariants across all 4 host levels under injected faults', () => {
    const stats = runFaultSimulation({
      runs: 100,
      writesPerRun: 12,
      seed: 20261225,
      levels: ['listing', 'position', 'readYourWrites', 'none'],
    });

    expect(stats.runs).toBe(400);
    expect(stats.writes).toBeGreaterThan(1000);
    expect(stats.failures).toEqual([]);
    expect(stats.diverged).toBe(0);
    expect(stats.doubleApplies).toBe(0);
    expect(stats.lostWrites).toBe(0);
    expect(stats.falseSaved).toBe(0);
    expect(stats.missingDone).toBe(0);
    expect(stats.duplicateDone).toBe(0);
    expect(stats.pendingLeft).toBe(0);
    expect(stats.wrongOrder).toBe(0);
  });

  it('passes with an independent random seed', () => {
    const stats = runFaultSimulation({
      runs: 50,
      writesPerRun: 10,
      seed: 987654321,
      levels: ['listing', 'position', 'readYourWrites', 'none'],
    });

    expect(stats.failures).toEqual([]);
    expect(stats.lostWrites).toBe(0);
    expect(stats.doubleApplies).toBe(0);
    expect(stats.falseSaved).toBe(0);
    expect(stats.diverged).toBe(0);
  });
});
