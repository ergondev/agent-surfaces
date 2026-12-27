import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  AS_BASE_TOKEN_VALUES,
  AS_CSS_TOKENS,
  AS_CSS_TOKEN_NAMES,
  AS_DARK_TOKEN_VALUES,
  AS_LAYOUT_CLASSES,
  AS_LIGHT_TOKEN_VALUES,
  AS_SEVERITY_KEYS,
  AS_STATUS_KEYS,
  AS_TOKEN_PREFIX,
  getBaseTokensCss,
} from '../src/core/index.js';
import { SURFACE_SCHEMES } from '../src/tokens/index.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cssFilePath = resolve(repoRoot, 'src/core/tokens.css');

describe('--as-* theme tokens and base responsive primitives', () => {
  it('keeps src/core/tokens.css byte-for-byte aligned with getBaseTokensCss()', () => {
    const fileCss = readFileSync(cssFilePath, 'utf8');
    expect(fileCss).toBe(getBaseTokensCss());
  });

  it('prefixes every token with --as- and defines both light and dark values for colour tokens', () => {
    expect(AS_TOKEN_PREFIX).toBe('--as-');
    expect(AS_CSS_TOKEN_NAMES.length).toBeGreaterThan(0);

    for (const tokenName of AS_CSS_TOKEN_NAMES) {
      expect(tokenName.startsWith(AS_TOKEN_PREFIX)).toBe(true);
    }

    const lightKeys = Object.keys(AS_LIGHT_TOKEN_VALUES).sort();
    const darkKeys = Object.keys(AS_DARK_TOKEN_VALUES).sort();
    expect(darkKeys).toEqual(lightKeys);

    const baseKeys = Object.keys(AS_BASE_TOKEN_VALUES);
    expect(AS_CSS_TOKEN_NAMES.length).toBe(baseKeys.length + lightKeys.length);
  });

  it('includes all required status, severity, surface, text, accent, radius, spacing, and typography tokens', () => {
    const css = getBaseTokensCss();

    expect(AS_STATUS_KEYS).toEqual([
      'auto_fixed',
      'fixed',
      'needs_decision',
      'open',
      'in_progress',
      'parked',
      'deferred',
    ]);
    expect(AS_SEVERITY_KEYS).toEqual(['critical', 'high', 'medium', 'low', 'info']);

    for (const statusKey of AS_STATUS_KEYS) {
      const token = AS_CSS_TOKENS.status[statusKey];
      expect(token).toBeDefined();
      expect(css).toContain(`${token}:`);
    }

    for (const severityKey of AS_SEVERITY_KEYS) {
      const token = AS_CSS_TOKENS.severity[severityKey];
      expect(token).toBeDefined();
      expect(css).toContain(`${token}:`);
    }

    for (const tokenName of AS_CSS_TOKEN_NAMES) {
      expect(css).toContain(`${tokenName}:`);
    }
  });

  it('defines light, dark, and prefers-color-scheme theme selectors', () => {
    const css = getBaseTokensCss();

    expect(css).toContain(':root,');
    expect(css).toContain('[data-as-theme="light"]');
    expect(css).toContain('[data-as-theme="dark"]');
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain('[data-as-theme="auto"]');
  });

  it('defines responsive overflow-safe layout primitives for mobile (360px) and desktop', () => {
    const css = getBaseTokensCss();

    expect(AS_LAYOUT_CLASSES).toEqual({
      surface: 'as-surface',
      row: 'as-row',
      divider: 'as-divider',
      chip: 'as-chip',
    });

    for (const className of Object.values(AS_LAYOUT_CLASSES)) {
      expect(css).toContain(`.${className} {`);
    }

    expect(css).toContain('min-width: 0;');
    expect(css).toContain('overflow-x: clip;');
    expect(css).toContain('overflow-wrap: anywhere;');
    expect(css).toContain('max-width: 100%;');
  });

  it('remains strictly host-agnostic and Ergon-agnostic', () => {
    const css = getBaseTokensCss();

    expect(css).not.toMatch(/dynacom\.dev/i);
    expect(css).not.toMatch(/momento/i);
    expect(css).not.toMatch(/t3\.widget\.v1/i);
  });

  it('exposes the typed multi-scheme list with default plus t3, ergon, and demo', () => {
    expect(SURFACE_SCHEMES).toEqual(['default', 't3', 'ergon', 'demo']);
  });
});
