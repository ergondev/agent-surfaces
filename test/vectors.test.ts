import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { runVectors, type TestVector } from '../src/testing/vector-runner.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadVectors(fileName: string): TestVector[] {
  const filePath = resolve(repoRoot, 'vectors', fileName);
  return JSON.parse(readFileSync(filePath, 'utf8')) as TestVector[];
}

describe('shared test vectors parity (TypeScript)', () => {
  it('passes all core.json vectors with 0 diffs', () => {
    const vectors = loadVectors('core.json');
    expect(vectors.length).toBeGreaterThan(0);
    const report = runVectors(vectors);
    expect(report.diffs).toEqual([]);
    expect(report.total).toBe(vectors.length);
  });

  it('passes all surface.json vectors with 0 diffs', () => {
    const vectors = loadVectors('surface.json');
    expect(vectors.length).toBeGreaterThan(0);
    const report = runVectors(vectors);
    expect(report.diffs).toEqual([]);
    expect(report.total).toBe(vectors.length);
  });
});
