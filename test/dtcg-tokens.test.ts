import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  AGNOSTIC_SKIN_NAME,
  AGNOSTIC_TOKENS,
  AGNOSTIC_TOKENS_CSS,
  GLASS_OPACITY_LIMITS,
  INNER_CORNER_FORMULA,
  MOTION_TIMINGS_MS,
  PARTICIPANT_COLOURS,
  PARTICIPANT_NAMES,
  SEMANTIC_ROLE_TABLE,
  SURFACE_SCHEMES,
  compositeOver,
  computeInnerRadius,
  contrastRatio,
  getAgnosticTokensCss,
} from '../src/tokens/index.js';
import {
  AS_BASE_TOKEN_VALUES,
  AS_CSS_TOKEN_NAMES,
  AS_DARK_TOKEN_VALUES,
  AS_LIGHT_TOKEN_VALUES,
} from '../src/core/index.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const GENERATED_FILES = [
  'generated/agnostic.tokens.json',
  'generated/tokens.css',
  'generated/tokens.rs',
  'generated/AgentSurfacesTokens.kt',
  'generated/AgentSurfacesTokens.swift',
  'src/tokens/generated.ts',
] as const;

interface CssRule {
  sel: string;
  media: string | null;
  order: number;
  decl: Record<string, string>;
}

interface MockElement {
  root?: boolean;
  a: Record<string, string>;
  parent?: MockElement;
}

function parseCssRules(rawCss: string): CssRule[] {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  let order = 0;

  function parseBlock(src: string, media: string | null): void {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf('{', i);
      if (open < 0) break;
      const sel = src.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (depth > 0 && j < src.length) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      const body = src.slice(open + 1, j - 1);
      if (sel.startsWith('@media')) {
        parseBlock(body, sel);
      } else {
        const decl: Record<string, string> = {};
        for (const match of body.matchAll(/(--as-[\w-]+):\s*([^;]+);/g)) {
          if (match[1] !== undefined && match[2] !== undefined) {
            decl[match[1]] = match[2].trim();
          }
        }
        rules.push({ sel, media, order: order++, decl });
      }
      i = j;
    }
  }

  parseBlock(css, null);
  return rules;
}

function compoundSpecificity(sel: string, el: MockElement): number {
  let sp = 0;
  const re = /:not\(\[([\w-]+)(?:="([\w-]+)")?\]\)|\[([\w-]+)(?:="([\w-]+)")?\]|(:root)/g;
  const matches = [...sel.matchAll(re)];
  if (matches.map((m) => m[0]).join('') !== sel) return -1;
  for (const m of matches) {
    sp++;
    if (m[1]) {
      if (m[2] !== undefined) {
        if (el.a[m[1]] === m[2]) return -1;
      } else if (m[1] in el.a) {
        return -1;
      }
    }
    if (m[3]) {
      if (m[4] !== undefined) {
        if (el.a[m[3]] !== m[4]) return -1;
      } else if (!(m[3] in el.a)) {
        return -1;
      }
    }
    if (m[5] && !el.root) return -1;
  }
  return sp;
}

function selectorSpecificity(sel: string, el: MockElement): number {
  const parts = sel.trim().split(/\s+/);
  const last = parts[parts.length - 1];
  if (!last) return -1;
  let total = compoundSpecificity(last, el);
  if (total < 0) return -1;
  let cur = el.parent;
  for (let i = parts.length - 2; i >= 0; i--) {
    const part = parts[i]!;
    let matched = -1;
    while (cur) {
      const sp = compoundSpecificity(part, cur);
      cur = cur.parent;
      if (sp >= 0) {
        matched = sp;
        break;
      }
    }
    if (matched < 0) return -1;
    total += matched;
  }
  return total;
}

function resolveRawProp(
  rules: CssRule[],
  el: MockElement,
  prop: string,
  env: readonly string[],
): string | undefined {
  let best: { sp: number; o: number; v: string } | null = null;
  for (const r of rules) {
    if (!(prop in r.decl)) continue;
    if (r.media && !env.some((e) => r.media!.includes(e))) continue;
    for (const s of r.sel.split(',')) {
      const sp = selectorSpecificity(s.trim(), el);
      if (sp < 0) continue;
      const val = r.decl[prop];
      if (val !== undefined && (!best || sp > best.sp || (sp === best.sp && r.order > best.o))) {
        best = { sp, o: r.order, v: val };
      }
    }
  }
  return best?.v ?? (el.parent ? resolveRawProp(rules, el.parent, prop, env) : undefined);
}

function resolveComputedProp(
  rules: CssRule[],
  el: MockElement,
  prop: string,
  env: readonly string[],
  depth = 0,
): string | undefined {
  if (depth > 8) {
    throw new Error(`Cyclic CSS custom property resolution for ${prop}`);
  }
  const raw = resolveRawProp(rules, el, prop, env);
  if (!raw) return undefined;
  // A custom property resolves at the element that declares it, and its children inherit the result.
  let owner = el;
  while (owner.parent && !hasOwnProp(rules, owner, prop, env)) owner = owner.parent;
  return resolveValue(rules, owner, raw, env, depth);
}

function hasOwnProp(rules: CssRule[], el: MockElement, prop: string, env: readonly string[]): boolean {
  return rules.some(
    (r) =>
      prop in r.decl &&
      (!r.media || env.some((e) => r.media!.includes(e))) &&
      r.sel.split(',').some((s) => selectorSpecificity(s.trim(), el) >= 0),
  );
}

function resolveValue(rules: CssRule[], el: MockElement, raw: string, env: readonly string[], depth: number): string | undefined {
  const varMatch = raw.match(/^var\((--as-[\w-]+)(?:\s*,\s*(.+))?\)$/);
  if (!varMatch || varMatch[1] === undefined) return raw;
  const referenced = resolveComputedProp(rules, el, varMatch[1], env, depth + 1);
  return referenced ?? (varMatch[2] === undefined ? undefined : resolveValue(rules, el, varMatch[2].trim(), env, depth + 1));
}

describe('DTCG token source and deterministic multi-platform generator', () => {
  it('stays in sync with generated artifacts (tokens:check zero drift)', () => {
    const output = execFileSync(
      process.execPath,
      [resolve(repoRoot, 'scripts/generate-tokens.mjs'), '--check'],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(output).toContain('tokens:check passed');
  });

  it('preserves all 60 legacy --as-* token names in generated CSS', () => {
    const css = getAgnosticTokensCss();
    for (const tokenName of AS_CSS_TOKEN_NAMES) {
      expect(css, `missing ${tokenName} in generated CSS`).toContain(`${tokenName}:`);
    }
  });

  it('maintains exact value parity between legacy core tokens and DTCG source (M4)', () => {
    const cssByVar = (map: Record<string, { readonly value: unknown; readonly cssVar: string }>) => {
      const out = new Map<string, string>();
      for (const entry of Object.values(map)) {
        const val = entry.value;
        if (typeof val === 'string') {
          out.set(entry.cssVar, val);
        } else if (typeof val === 'number') {
          out.set(entry.cssVar, String(val));
        } else if (Array.isArray(val)) {
          out.set(
            entry.cssVar,
            val.map((family) => (/\s/.test(family) ? `"${family}"` : family)).join(', '),
          );
        } else if (val && typeof val === 'object' && 'value' in val && 'unit' in val) {
          const dim = val as { value: number; unit: string };
          out.set(entry.cssVar, `${dim.value}${dim.unit}`);
        }
      }
      return out;
    };

    const dtcgBase = cssByVar(
      AGNOSTIC_TOKENS.base as Record<string, { readonly value: unknown; readonly cssVar: string }>,
    );
    const dtcgLight = cssByVar(
      AGNOSTIC_TOKENS.modes.light as Record<
        string,
        { readonly value: unknown; readonly cssVar: string }
      >,
    );
    const dtcgDark = cssByVar(
      AGNOSTIC_TOKENS.modes.dark as Record<
        string,
        { readonly value: unknown; readonly cssVar: string }
      >,
    );

    for (const [cssVar, legacyVal] of Object.entries(AS_BASE_TOKEN_VALUES)) {
      expect(dtcgBase.get(cssVar), `base drift for ${cssVar}`).toBe(legacyVal);
    }
    for (const [cssVar, legacyVal] of Object.entries(AS_LIGHT_TOKEN_VALUES)) {
      expect(dtcgLight.get(cssVar), `light drift for ${cssVar}`).toBe(legacyVal);
    }
    for (const [cssVar, legacyVal] of Object.entries(AS_DARK_TOKEN_VALUES)) {
      expect(dtcgDark.get(cssVar), `dark drift for ${cssVar}`).toBe(legacyVal);
    }

    // Verify src/core/tokens.css declarations also match DTCG source values.
    const legacyCssRules = parseCssRules(readFileSync(resolve(repoRoot, 'src/core/tokens.css'), 'utf8'));
    const rootRule = legacyCssRules.find((r) => r.sel.includes(':root') && !r.media);
    const darkRule = legacyCssRules.find((r) => r.sel === '[data-as-theme="dark"]' && !r.media);
    expect(rootRule).toBeDefined();
    expect(darkRule).toBeDefined();

    for (const [cssVar, cssVal] of Object.entries(rootRule!.decl)) {
      const expected = dtcgBase.get(cssVar) ?? dtcgLight.get(cssVar);
      expect(expected, `core tokens.css light/base drift for ${cssVar}`).toBe(cssVal);
    }
    for (const [cssVar, cssVal] of Object.entries(darkRule!.decl)) {
      expect(dtcgDark.get(cssVar), `core tokens.css dark drift for ${cssVar}`).toBe(cssVal);
    }
  });

  it('emits light, dark, reduced-motion, reduced-transparency, and TV CSS profiles', () => {
    const css = getAgnosticTokensCss();
    expect(css).toContain('[data-as-theme="light"]');
    expect(css).toContain('[data-as-theme="dark"]');
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain('[data-as-motion="reduced"]');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('[data-as-transparency="reduced"]');
    expect(css).toContain('@media (prefers-reduced-transparency: reduce)');
    expect(css).toContain('[data-as-device="tv"]');
    expect(css).toContain('--as-glass-opacity: 1;');
    expect(css).toContain('--as-glass-opacity-override: 1;');
    expect(css).toBe(AGNOSTIC_TOKENS_CSS);
  });

  it('resolves reduced-transparency, reduced-motion, and TV cascade correctly on nested themes (H1)', () => {
    const rules = parseCssRules(getAgnosticTokensCss());
    const DK = 'prefers-color-scheme: dark';
    const RM = 'prefers-reduced-motion: reduce';
    const RT = 'prefers-reduced-transparency: reduce';

    const check = (
      rootAttrs: Record<string, string>,
      nestedAttrs: Record<string, string>,
      env: string[],
    ) => {
      const root: MockElement = { root: true, a: rootAttrs };
      const nested: MockElement = { a: nestedAttrs, parent: root };
      return {
        root: {
          glass: resolveComputedProp(rules, root, '--as-glass-opacity', env),
          motionNormal: resolveComputedProp(rules, root, '--as-motion-normal', env),
          fontSizeMd: resolveComputedProp(rules, root, '--as-font-size-md', env),
          sizeTarget: resolveComputedProp(rules, root, '--as-size-target', env),
        },
        nested: {
          glass: resolveComputedProp(rules, nested, '--as-glass-opacity', env),
          motionNormal: resolveComputedProp(rules, nested, '--as-motion-normal', env),
          fontSizeMd: resolveComputedProp(rules, nested, '--as-font-size-md', env),
          sizeTarget: resolveComputedProp(rules, nested, '--as-size-target', env),
        },
      };
    };

    // Case 1: OS reduced transparency + nested theme="dark"
    const case1 = check({}, { 'data-as-theme': 'dark' }, [RT]);
    expect(case1.root.glass).toBe('1');
    expect(case1.nested.glass).toBe('1');

    // Case 2: OS reduced transparency & motion + nested theme="light"
    const case2 = check({}, { 'data-as-theme': 'light' }, [RM, RT]);
    expect(case2.root.glass).toBe('1');
    expect(case2.nested.glass).toBe('1');
    expect(case2.root.motionNormal).toBe('0ms');
    expect(case2.nested.motionNormal).toBe('0ms');

    // Case 3: <html data-as-transparency="reduced"> + OS dark
    const case3 = check({ 'data-as-transparency': 'reduced' }, {}, [DK]);
    expect(case3.root.glass).toBe('1');
    expect(case3.nested.glass).toBe('1');

    // Case 4: <html data-as-device="tv"> + nested theme="light"
    const case4 = check({ 'data-as-device': 'tv' }, { 'data-as-theme': 'light' }, []);
    expect(case4.root.fontSizeMd).toBe('1.8125rem');
    expect(case4.nested.fontSizeMd).toBe('1.8125rem');
    expect(case4.root.sizeTarget).toBe('64px');
    expect(case4.nested.sizeTarget).toBe('64px');

    // Baseline defaults still resolve properly
    const defaultLight = check({}, {}, []);
    expect(defaultLight.root.glass).toBe('0.84');
    const defaultDark = check({}, {}, [DK]);
    expect(defaultDark.root.glass).toBe('0.86');
  });

  it('exports the neutral agnostic skin with all Section 9.2 values', () => {
    expect(AGNOSTIC_SKIN_NAME).toBe('agnostic');

    // Text muted and action/accent values
    expect(AGNOSTIC_TOKENS.modes.light['text.muted'].value).toBe('#485465');
    expect(AGNOSTIC_TOKENS.modes.dark['text.muted'].value).toBe('#a8b5c6');
    expect(AGNOSTIC_TOKENS.modes.light['action'].value).toBe('#1e40af');
    expect(AGNOSTIC_TOKENS.modes.light['action.hover'].value).toBe('#1e3a8a');
    expect(AGNOSTIC_TOKENS.modes.dark['action'].value).toBe('#93c5fd');
    expect(AGNOSTIC_TOKENS.modes.dark['action.hover'].value).toBe('#bfdbfe');
    expect(AGNOSTIC_TOKENS.modes.light['accent'].value).toBe('#2563eb');
    expect(AGNOSTIC_TOKENS.modes.dark['accent'].value).toBe('#60a5fa');

    // Distinct action.hover in both modes
    expect(AGNOSTIC_TOKENS.modes.light['action.hover'].value).not.toBe(
      AGNOSTIC_TOKENS.modes.light['action'].value,
    );
    expect(AGNOSTIC_TOKENS.modes.dark['action.hover'].value).not.toBe(
      AGNOSTIC_TOKENS.modes.dark['action'].value,
    );

    // Skeleton fill
    expect(AGNOSTIC_TOKENS.modes.light['skeleton.fill'].value).toBe('#ebebeb');
    expect(AGNOSTIC_TOKENS.modes.dark['skeleton.fill'].value).toBe('#1d2537');

    // Extended spacing scale after 24px
    expect(AGNOSTIC_TOKENS.base['space.8'].value).toEqual({ value: 32, unit: 'px' });
    expect(AGNOSTIC_TOKENS.base['space.10'].value).toEqual({ value: 40, unit: 'px' });
    expect(AGNOSTIC_TOKENS.base['space.12'].value).toEqual({ value: 48, unit: 'px' });
    expect(AGNOSTIC_TOKENS.base['space.16'].value).toEqual({ value: 64, unit: 'px' });

    // 8 quiet participant colours
    expect(PARTICIPANT_NAMES).toEqual([
      'blue',
      'olive',
      'magenta',
      'teal',
      'violet',
      'steel',
      'slate',
      'brown',
    ]);
    expect(PARTICIPANT_COLOURS.light.blue).toBe('#2f5fae');
    expect(PARTICIPANT_COLOURS.light.olive).toBe('#5e6426');
    expect(PARTICIPANT_COLOURS.light.magenta).toBe('#9c3f7c');
    expect(PARTICIPANT_COLOURS.light.teal).toBe('#1f6f6b');
    expect(PARTICIPANT_COLOURS.light.violet).toBe('#6a4fb0');
    expect(PARTICIPANT_COLOURS.light.steel).toBe('#2b6782');
    expect(PARTICIPANT_COLOURS.light.slate).toBe('#475569');
    expect(PARTICIPANT_COLOURS.light.brown).toBe('#7a5230');

    expect(PARTICIPANT_COLOURS.dark.blue).toBe('#8fb4e6');
    expect(PARTICIPANT_COLOURS.dark.olive).toBe('#bfc58a');
    expect(PARTICIPANT_COLOURS.dark.magenta).toBe('#dd9cc4');
    expect(PARTICIPANT_COLOURS.dark.teal).toBe('#7fc4bd');
    expect(PARTICIPANT_COLOURS.dark.violet).toBe('#b5a3e6');
    expect(PARTICIPANT_COLOURS.dark.steel).toBe('#8fc3da');
    expect(PARTICIPANT_COLOURS.dark.slate).toBe('#9fb0c5');
    expect(PARTICIPANT_COLOURS.dark.brown).toBe('#d0aa86');

    // Motion timings & delays
    expect(MOTION_TIMINGS_MS).toEqual({
      fast: 120,
      normal: 200,
      slow: 320,
      skeletonDelay: 150,
      toolGroupFold: 450,
      staggerDelay: 20,
      staggerOffsetPx: 6,
    });

    // Reduced motion zeroes all timings and offset
    expect(AGNOSTIC_TOKENS.modifiers.motionReduced['motion.fast'].value.value).toBe(0);
    expect(AGNOSTIC_TOKENS.modifiers.motionReduced['motion.normal'].value.value).toBe(0);
    expect(AGNOSTIC_TOKENS.modifiers.motionReduced['motion.slow'].value.value).toBe(0);
    expect(AGNOSTIC_TOKENS.modifiers.motionReduced['motion.skeleton-delay'].value.value).toBe(0);
    expect(AGNOSTIC_TOKENS.modifiers.motionReduced['motion.tool-group-fold'].value.value).toBe(0);
    expect(AGNOSTIC_TOKENS.modifiers.motionReduced['motion.stagger-delay'].value.value).toBe(0);
    expect(AGNOSTIC_TOKENS.modifiers.motionReduced['motion.stagger-offset'].value.value).toBe(0);

    // Glass opacity limits
    expect(GLASS_OPACITY_LIMITS).toEqual({
      light: 0.84,
      dark: 0.86,
      reducedTransparency: 1,
    });

    // Inner corner radius rule
    expect(INNER_CORNER_FORMULA).toBe('outer - padding - border');
    expect(computeInnerRadius(14, 8, 0)).toBe(6);
    expect(computeInnerRadius(14, 8, 1)).toBe(5);
    expect(computeInnerRadius(6, 12, 1)).toBe(0);
  });

  it('documents semantic roles with zero missing states or parts across identical mode key sets (M1, L6)', () => {
    const baseKeys = new Set(Object.keys(AGNOSTIC_TOKENS.base));
    const lightKeys = Object.keys(AGNOSTIC_TOKENS.modes.light).sort();
    const darkKeys = Object.keys(AGNOSTIC_TOKENS.modes.dark).sort();
    expect(darkKeys).toEqual(lightKeys);

    const lightKeySet = new Set(lightKeys);
    const darkKeySet = new Set(darkKeys);
    const geometryParts = new Set(['space', 'radius']);

    expect(SEMANTIC_ROLE_TABLE.states).toEqual([
      'normal',
      'hover',
      'pressed',
      'focused',
      'selected',
      'locked',
    ]);

    for (const [primitiveName, states] of Object.entries(SEMANTIC_ROLE_TABLE.primitives)) {
      const normalState = states.normal as Record<string, string>;
      const requiredParts = Object.keys(normalState).filter((p) => !geometryParts.has(p));

      for (const stateName of SEMANTIC_ROLE_TABLE.states) {
        const roleState = states[stateName as keyof typeof states] as Record<string, string>;
        expect(roleState, `missing ${primitiveName}.${stateName}`).toBeDefined();
        for (const requiredPart of requiredParts) {
          expect(
            roleState[requiredPart],
            `missing part ${primitiveName}.${stateName}.${requiredPart}`,
          ).toBeDefined();
        }
        for (const [partName, tokenRef] of Object.entries(roleState)) {
          const inLight = baseKeys.has(tokenRef) || lightKeySet.has(tokenRef);
          const inDark = baseKeys.has(tokenRef) || darkKeySet.has(tokenRef);
          expect(
            inLight && inDark,
            `unresolved token ${tokenRef} at ${primitiveName}.${stateName}.${partName}`,
          ).toBe(true);
        }
      }
    }

    // L6: status-mark tone must stay constant across normal, hover, pressed, and focused
    const statusMark = SEMANTIC_ROLE_TABLE.primitives['status-mark'];
    expect(statusMark.hover.mark).toBe(statusMark.normal.mark);
    expect(statusMark.pressed.mark).toBe(statusMark.normal.mark);
    expect(statusMark.focused.mark).toBe(statusMark.normal.mark);
  });

  it('uses neutral Kotlin package namespace and omits invalid resolver $schema from resolved JSON (M3, L4)', () => {
    const kotlinSource = readFileSync(resolve(repoRoot, 'generated/AgentSurfacesTokens.kt'), 'utf8');
    expect(kotlinSource).toContain('package org.ergondev.agentsurfaces.tokens');
    expect(kotlinSource).not.toContain('package dev.ergon.agentsurfaces.tokens');

    const resolvedJson = JSON.parse(
      readFileSync(resolve(repoRoot, 'generated/agnostic.tokens.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect('$schema' in resolvedJson).toBe(false);
  });

  it('keeps generated multi-platform outputs strictly public-safe and host-agnostic (M2)', () => {
    const forbidden = [/dynacom\.dev/i, /momento/i, /t3\.widget\.v1/i];
    for (const relPath of GENERATED_FILES) {
      const content = readFileSync(resolve(repoRoot, relPath), 'utf8');
      expect(content.length).toBeGreaterThan(0);
      for (const pattern of forbidden) {
        expect(content, `${relPath} matched ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it('emits multi-scheme CSS blocks after base :root/[data-as-theme] rules with key parity', () => {
    expect(SURFACE_SCHEMES).toEqual(['default', 't3', 'ergon', 'demo']);
    const css = getAgnosticTokensCss();
    const baseDarkIdx = css.indexOf('[data-as-theme="dark"]');
    expect(baseDarkIdx).toBeGreaterThan(-1);

    for (const scheme of ['t3', 'ergon', 'demo'] as const) {
      const lightKeys = Object.keys(AGNOSTIC_TOKENS.schemes[scheme].light).sort();
      const darkKeys = Object.keys(AGNOSTIC_TOKENS.schemes[scheme].dark).sort();
      expect(darkKeys, `${scheme} scheme light/dark key parity`).toEqual(lightKeys);

      const schemeSel = `[data-as-scheme="${scheme}"]`;
      expect(css.indexOf(schemeSel), `${scheme} palette block after base`).toBeGreaterThan(baseDarkIdx);
    }
    expect(css.indexOf('[data-as-scheme]:not([data-as-scheme="default"])')).toBeGreaterThan(baseDarkIdx);
    expect(css.indexOf('[data-as-scheme]:not([data-as-scheme="default"])[data-as-theme="dark"]')).toBeGreaterThan(baseDarkIdx);
    expect(css.indexOf('[data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme="light"])')).toBeGreaterThan(baseDarkIdx);
  });

  it('resolves scheme overrides via CSS cascade while leaving default consumers unchanged', () => {
    const rules = parseCssRules(getAgnosticTokensCss());
    const DK = 'prefers-color-scheme: dark';

    const resolveAccent = (attrs: Record<string, string>, env: string[]) =>
      resolveComputedProp(rules, { root: true, a: attrs }, '--as-accent', env);

    // Default consumers (no data-as-scheme) match agnostic baseline.
    expect(resolveAccent({}, [])).toBe('#2563eb');
    expect(resolveAccent({ 'data-as-theme': 'dark' }, [])).toBe('#60a5fa');
    expect(resolveAccent({}, [DK])).toBe('#60a5fa');

    // Explicit schemes resolve in light, dark, and OS dark.
    expect(resolveAccent({ 'data-as-scheme': 'ergon' }, [])).toBe('#0a4f4a');
    expect(resolveAccent({ 'data-as-scheme': 'ergon', 'data-as-theme': 'dark' }, [])).toBe('#3fd3bd');
    expect(resolveAccent({ 'data-as-scheme': 'ergon' }, [DK])).toBe('#3fd3bd');

    expect(resolveAccent({ 'data-as-scheme': 'demo' }, [])).toBe('#2456e6');
    expect(resolveAccent({ 'data-as-scheme': 'demo', 'data-as-theme': 'dark' }, [])).toBe('#4f83ff');
    expect(resolveAccent({ 'data-as-scheme': 'demo' }, [DK])).toBe('#4f83ff');

    expect(resolveAccent({ 'data-as-scheme': 't3' }, [])).toBe('#2563eb');
    expect(resolveAccent({ 'data-as-scheme': 't3', 'data-as-theme': 'dark' }, [])).toBe('#60a5fa');
    expect(resolveAccent({ 'data-as-scheme': 't3' }, [DK])).toBe('#60a5fa');
  });

  it('keeps reduced transparency on a nested wrapper inside a scheme, also below a nested theme', () => {
    const css = getAgnosticTokensCss();
    const rules = parseCssRules(css);
    // The palette holds plain values. The override joins where a theme gives the value to an element.
    expect(css).toContain('--as-glass-opacity: var(--as-glass-opacity-override, var(--as-sc-d-glass-opacity));');
    expect(css).toContain('--as-glass-opacity: var(--as-glass-opacity-override, var(--as-sc-l-glass-opacity));');
    expect(css).not.toMatch(/--as-sc-[ld]-glass-opacity: var\(/);

    for (const scheme of ['t3', 'ergon', 'demo'] as const) {
      for (const theme of ['light', 'dark'] as const) {
        const other = theme === 'light' ? 'dark' : 'light';
        const root: MockElement = { root: true, a: { 'data-as-scheme': scheme, 'data-as-theme': theme } };
        const wrapper: MockElement = { a: { 'data-as-transparency': 'reduced' }, parent: root };
        const glass = (el: MockElement) => resolveComputedProp(rules, el, '--as-glass-opacity', []);
        for (const nestedTheme of [theme, other]) {
          expect(glass({ a: { 'data-as-theme': nestedTheme }, parent: wrapper }), `${scheme} ${theme} > reduced > ${nestedTheme}`).toBe('1');
        }
        // Also when theme and reduced transparency live on the same child element inside a scheme.
        const schemeOnly: MockElement = { root: true, a: { 'data-as-scheme': scheme } };
        expect(
          glass({ a: { 'data-as-theme': theme, 'data-as-transparency': 'reduced' }, parent: schemeOnly }),
          `${scheme} > [theme=${theme}][transparency=reduced]`,
        ).toBe('1');
        // Nothing changes outside of the wrapper.
        expect(glass(root)).toBe(String(AGNOSTIC_TOKENS.schemes[scheme][theme]['glass.opacity' as never]?.['value'] ?? AGNOSTIC_TOKENS.modes[theme]['glass.opacity'].value));
      }
    }
  });

  it('emits the easing curves for each platform', () => {
    expect(getAgnosticTokensCss()).toContain('--as-ease-out-expo: cubic-bezier(0.22, 1, 0.36, 1);');
    expect(getAgnosticTokensCss()).toContain('--as-ease-standard: cubic-bezier(0.2, 0, 0, 1);');
    const generated = (name: string) => readFileSync(resolve(repoRoot, 'generated', name), 'utf8');
    expect(generated('tokens.rs')).toContain('pub const EASE_OUT_EXPO: [f32; 4] = [0.22f32, 1.0f32, 0.36f32, 1.0f32];');
    expect(generated('AgentSurfacesTokens.kt')).toContain('val easeOutExpo: FloatArray = floatArrayOf(0.22f, 1.0f, 0.36f, 1.0f)');
    expect(generated('AgentSurfacesTokens.swift')).toContain('easeOutExpo: [Double] = [0.22, 1.0, 0.36, 1.0]');
  });
});

describe('Automated WCAG 2.1 contrast verification (multi-scheme overlays)', () => {
  const schemeIds = ['t3', 'ergon', 'demo'] as const;
  const modes = ['light', 'dark'] as const;
  const surfaceKeys = ['bg.surface', 'bg.elevated', 'bg.subtle'] as const;
  const textKeys = ['text.primary', 'text.secondary', 'text.muted', 'action'] as const;
  const markKeys = [
    'accent',
    'border.focus',
    'border.control',
    'tone.neutral',
    'tone.info',
    'tone.progress',
    'tone.success',
    'tone.warning',
    'tone.danger',
  ] as const;

  for (const schemeId of schemeIds) {
    for (const mode of modes) {
      it(`${schemeId} (${mode}) passes AAA text (>= 7:1) and non-text (>= 3:1) contrast`, () => {
        const merged = {
          ...(AGNOSTIC_TOKENS.modes[mode] as Record<string, { readonly value: string | number }>),
          ...(AGNOSTIC_TOKENS.schemes[schemeId][mode] as Record<string, { readonly value: string | number }>),
        };
        const color = (key: string): string => {
          const val = merged[key]?.value;
          if (typeof val !== 'string') {
            throw new Error(`Expected hex string token for ${schemeId}.${mode}.${key}`);
          }
          return val;
        };

        for (const fgKey of textKeys) {
          for (const bgKey of surfaceKeys) {
            const ratio = contrastRatio(color(fgKey), color(bgKey));
            expect(
              ratio,
              `${schemeId}.${mode}: ${fgKey} (${color(fgKey)}) on ${bgKey} (${color(bgKey)}) = ${ratio.toFixed(2)}:1`,
            ).toBeGreaterThanOrEqual(7.0);
          }
        }

        for (const [fgKey, bgKey] of [
          ['action.contrast', 'action'],
          ['action.contrast', 'action.hover'],
          ['text.inverse', 'text.primary'],
          ['text.primary', 'accent.subtle'],
        ] as const) {
          const ratio = contrastRatio(color(fgKey), color(bgKey));
          expect(
            ratio,
            `${schemeId}.${mode}: ${fgKey} on ${bgKey} = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(7.0);
        }

        for (const markKey of markKeys) {
          for (const bgKey of surfaceKeys) {
            const ratio = contrastRatio(color(markKey), color(bgKey));
            expect(
              ratio,
              `${schemeId}.${mode}: mark ${markKey} (${color(markKey)}) on ${bgKey} (${color(bgKey)}) = ${ratio.toFixed(2)}:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }
      });
    }
  }

  it('uses Ergon transcript panel backgrounds (not outer window chrome) for ergon bg.surface', () => {
    expect(AGNOSTIC_TOKENS.schemes.ergon.dark['bg.surface'].value).toBe('#10131a');
    expect(AGNOSTIC_TOKENS.schemes.ergon.dark['bg.elevated'].value).toBe('#151924');
    expect(AGNOSTIC_TOKENS.schemes.ergon.dark['bg.subtle'].value).toBe('#1b1f2a');
    expect(AGNOSTIC_TOKENS.schemes.ergon.light['bg.surface'].value).toBe('#ffffff');
    expect(AGNOSTIC_TOKENS.schemes.ergon.light['bg.elevated'].value).toBe('#f4f5f7');
    expect(AGNOSTIC_TOKENS.schemes.ergon.light['bg.subtle'].value).toBe('#e7e9ee');
  });
});

describe('Automated WCAG 2.1 contrast verification (agnostic skin)', () => {
  const modes = ['light', 'dark'] as const;
  const surfaceKeys = ['bg.surface', 'bg.elevated', 'bg.subtle'] as const;
  const textKeys = ['text.primary', 'text.secondary', 'text.muted', 'action'] as const;
  const toneKeys = [
    'tone.neutral',
    'tone.info',
    'tone.progress',
    'tone.success',
    'tone.warning',
    'tone.danger',
  ] as const;
  const participantKeys = [
    'participant.1',
    'participant.2',
    'participant.3',
    'participant.4',
    'participant.5',
    'participant.6',
    'participant.7',
    'participant.8',
  ] as const;
  const statusMarkKeys = [
    'status.auto-fixed',
    'status.fixed',
    'status.needs-decision',
    'status.open',
    'status.in-progress',
    'status.parked',
    'status.deferred',
  ] as const;
  const severityMarkKeys = [
    'severity.critical',
    'severity.high',
    'severity.medium',
    'severity.low',
    'severity.info',
  ] as const;

  for (const mode of modes) {
    describe(`${mode} mode`, () => {
      const tokens = AGNOSTIC_TOKENS.modes[mode] as Record<
        string,
        { readonly value: string | number }
      >;
      const color = (key: string): string => {
        const val = tokens[key]?.value;
        if (typeof val !== 'string') {
          throw new Error(`Expected hex string token for ${mode}.${key}`);
        }
        return val;
      };

      it('passes >= 7.0:1 (AAA) for primary, secondary, muted text and action links on all surfaces', () => {
        for (const fgKey of textKeys) {
          for (const bgKey of surfaceKeys) {
            const ratio = contrastRatio(color(fgKey), color(bgKey));
            expect(
              ratio,
              `${mode}: ${fgKey} (${color(fgKey)}) on ${bgKey} (${color(bgKey)}) = ${ratio.toFixed(2)}:1`,
            ).toBeGreaterThanOrEqual(7.0);
          }
        }
      });

      it('passes >= 7.0:1 (AAA) for action.contrast on action and action.hover, and text.inverse on text.primary', () => {
        const actionBtnRatio = contrastRatio(color('action.contrast'), color('action'));
        expect(
          actionBtnRatio,
          `${mode}: action.contrast on action = ${actionBtnRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(7.0);

        const actionHoverRatio = contrastRatio(color('action.contrast'), color('action.hover'));
        expect(
          actionHoverRatio,
          `${mode}: action.contrast on action.hover = ${actionHoverRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(7.0);

        const inverseRatio = contrastRatio(color('text.inverse'), color('text.primary'));
        expect(
          inverseRatio,
          `${mode}: text.inverse on text.primary = ${inverseRatio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(7.0);
      });

      it('passes >= 3.0:1 for accent, focus ring, tone, status, severity, and participant marks on all surfaces', () => {
        const markKeys = [
          'accent',
          'border.focus',
          ...toneKeys,
          ...statusMarkKeys,
          ...severityMarkKeys,
          ...participantKeys,
        ];
        for (const markKey of markKeys) {
          for (const bgKey of surfaceKeys) {
            const ratio = contrastRatio(color(markKey), color(bgKey));
            expect(
              ratio,
              `${mode}: mark ${markKey} (${color(markKey)}) on ${bgKey} (${color(bgKey)}) = ${ratio.toFixed(2)}:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }
      });

      it('passes >= 7.0:1 for primary text on soft-tinted participant fills', () => {
        const baseBg = color('bg.surface');
        const textFg = color('text.primary');
        for (const pKey of participantKeys) {
          const softFill = compositeOver(color(pKey), baseBg, 0.12);
          const ratio = contrastRatio(textFg, softFill);
          expect(
            ratio,
            `${mode}: text.primary on soft ${pKey} (${softFill}) = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(7.0);
        }
      });

      it('keeps glass panel opacity at or above minimum for >= 7.0:1 primary/secondary text over worst-case backdrop', () => {
        const minOpacity = mode === 'light' ? 0.84 : 0.85;
        const opacity = GLASS_OPACITY_LIMITS[mode];
        expect(opacity).toBeGreaterThanOrEqual(minOpacity);
        expect(GLASS_OPACITY_LIMITS.reducedTransparency).toBe(1);

        const worstBackdrop = mode === 'light' ? '#000000' : '#ffffff';
        const effectivePanel = compositeOver(color('bg.surface'), worstBackdrop, opacity);
        for (const fgKey of ['text.primary', 'text.secondary'] as const) {
          const ratio = contrastRatio(color(fgKey), effectivePanel);
          expect(
            ratio,
            `${mode}: ${fgKey} on glass (${effectivePanel} @ ${opacity}) = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(7.0);
        }
      });

      it('passes WCAG 2.1 contrast directly across every role, state, and glass backdrop (H2, L7)', () => {
        const worstBackdrop = mode === 'light' ? '#000000' : '#ffffff';
        const opacity = GLASS_OPACITY_LIMITS[mode];

        for (const [primitiveName, states] of Object.entries(SEMANTIC_ROLE_TABLE.primitives)) {
          for (const [stateName, rawParts] of Object.entries(states)) {
            const parts = rawParts as Record<string, string>;
            const rawBg = parts.background ? color(parts.background) : undefined;
            if (!rawBg) continue;
            const effectiveBg =
              'opacity' in parts ? compositeOver(rawBg, worstBackdrop, opacity) : rawBg;

            if (parts.text) {
              const textRatio = contrastRatio(color(parts.text), effectiveBg);
              expect(
                textRatio,
                `${mode} ${primitiveName}.${stateName} text ${parts.text} on ${parts.background}${
                  'opacity' in parts ? `@${opacity}` : ''
                } = ${textRatio.toFixed(2)}:1`,
              ).toBeGreaterThanOrEqual(7.0);
            }

            if (parts.mark) {
              const markRatio = contrastRatio(color(parts.mark), effectiveBg);
              expect(
                markRatio,
                `${mode} ${primitiveName}.${stateName} mark ${parts.mark} on ${parts.background} = ${markRatio.toFixed(2)}:1`,
              ).toBeGreaterThanOrEqual(3.0);
            }

            if (parts.ring) {
              // Solid primary buttons render focus rings offset outside the fill onto bg.surface.
              const ringBg =
                primitiveName === 'button.primary' ? color('bg.surface') : effectiveBg;
              const ringRatio = contrastRatio(color(parts.ring), ringBg);
              expect(
                ringRatio,
                `${mode} ${primitiveName}.${stateName} ring ${parts.ring} = ${ringRatio.toFixed(2)}:1`,
              ).toBeGreaterThanOrEqual(3.0);
            }

            // L7: non-text control borders must pass >= 3.0:1 in interactive normal/hover states.
            if (
              parts.border &&
              (primitiveName === 'input' || primitiveName === 'button.secondary') &&
              (stateName === 'normal' || stateName === 'hover')
            ) {
              const borderRatio = contrastRatio(color(parts.border), effectiveBg);
              expect(
                borderRatio,
                `${mode} ${primitiveName}.${stateName} border ${parts.border} on ${parts.background} = ${borderRatio.toFixed(2)}:1`,
              ).toBeGreaterThanOrEqual(3.0);
            }
          }
        }
      });
    });
  }

  it('resolves scheme cascade cleanly across host themes, nested schemes, and theme=auto', () => {
    const rules = parseCssRules(getAgnosticTokensCss());
    const DK = ['prefers-color-scheme: dark'];
    const LT: string[] = [];

    for (const schemeId of ['t3', 'ergon', 'demo'] as const) {
      const darkTokens = AGNOSTIC_TOKENS.schemes[schemeId].dark;
      const lightTokens = AGNOSTIC_TOKENS.schemes[schemeId].light;

      // 1. Light OS + dark host + scheme surface with no theme -> full scheme dark (no invisible text).
      const darkHost: MockElement = { root: true, a: { 'data-as-theme': 'dark' } };
      const inDarkHost: MockElement = { a: { 'data-as-scheme': schemeId }, parent: darkHost };
      expect(resolveComputedProp(rules, inDarkHost, '--as-bg-surface', LT)).toBe(darkTokens['bg.surface'].value);
      expect(resolveComputedProp(rules, inDarkHost, '--as-text-primary', LT)).toBe(darkTokens['text.primary'].value);
      expect(
        contrastRatio(
          resolveComputedProp(rules, inDarkHost, '--as-text-primary', LT)!,
          resolveComputedProp(rules, inDarkHost, '--as-bg-surface', LT)!,
        ),
      ).toBeGreaterThanOrEqual(7.0);

      // 2. Dark OS + light host + scheme surface with no theme -> full scheme light.
      const lightHost: MockElement = { root: true, a: { 'data-as-theme': 'light' } };
      const inLightHost: MockElement = { a: { 'data-as-scheme': schemeId }, parent: lightHost };
      expect(resolveComputedProp(rules, inLightHost, '--as-bg-surface', DK)).toBe(lightTokens['bg.surface'].value);
      expect(resolveComputedProp(rules, inLightHost, '--as-text-primary', DK)).toBe(lightTokens['text.primary'].value);

      // 3. Dark OS + scheme host + child with data-as-theme="auto" -> stays in host scheme dark.
      const schemeHost: MockElement = { root: true, a: { 'data-as-scheme': schemeId } };
      const autoChild: MockElement = { a: { 'data-as-theme': 'auto' }, parent: schemeHost };
      expect(resolveComputedProp(rules, autoChild, '--as-bg-surface', DK)).toBe(darkTokens['bg.surface'].value);
      expect(resolveComputedProp(rules, autoChild, '--as-accent', DK)).toBe(darkTokens['accent'].value);
    }

    // 4. Nested schemes: demo inside ergon (and t3 inside ergon) keep their own full palette regardless of file order.
    const ergonDarkHost: MockElement = { root: true, a: { 'data-as-scheme': 'ergon', 'data-as-theme': 'dark' } };
    for (const innerId of ['demo', 't3'] as const) {
      const innerExplicit: MockElement = { a: { 'data-as-scheme': innerId, 'data-as-theme': 'dark' }, parent: ergonDarkHost };
      const innerInherited: MockElement = { a: { 'data-as-scheme': innerId }, parent: ergonDarkHost };
      const innerChildDark: MockElement = { a: { 'data-as-theme': 'dark' }, parent: { a: { 'data-as-scheme': innerId }, parent: ergonDarkHost } };
      const expected = AGNOSTIC_TOKENS.schemes[innerId].dark;
      expect(resolveComputedProp(rules, innerExplicit, '--as-bg-surface', LT)).toBe(expected['bg.surface'].value);
      expect(resolveComputedProp(rules, innerExplicit, '--as-accent', LT)).toBe(expected['accent'].value);
      expect(resolveComputedProp(rules, innerInherited, '--as-bg-surface', LT)).toBe(expected['bg.surface'].value);
      expect(resolveComputedProp(rules, innerInherited, '--as-accent', LT)).toBe(expected['accent'].value);
      expect(resolveComputedProp(rules, innerChildDark, '--as-bg-surface', LT)).toBe(expected['bg.surface'].value);
      expect(resolveComputedProp(rules, innerChildDark, '--as-accent', LT)).toBe(expected['accent'].value);
    }

    // 5. Nested themes: theme=light > theme=dark > scheme=x renders dark, and theme=dark > theme=light > scheme=x renders light.
    const lightOuter: MockElement = { root: true, a: { 'data-as-theme': 'light' } };
    const darkMiddle: MockElement = { a: { 'data-as-theme': 'dark' }, parent: lightOuter };
    const darkOuter: MockElement = { root: true, a: { 'data-as-theme': 'dark' } };
    const lightMiddle: MockElement = { a: { 'data-as-theme': 'light' }, parent: darkOuter };
    for (const schemeId of ['t3', 'ergon', 'demo'] as const) {
      const underDark: MockElement = { a: { 'data-as-scheme': schemeId }, parent: darkMiddle };
      const underLight: MockElement = { a: { 'data-as-scheme': schemeId }, parent: lightMiddle };
      expect(resolveComputedProp(rules, underDark, '--as-bg-surface', LT)).toBe(AGNOSTIC_TOKENS.schemes[schemeId].dark['bg.surface'].value);
      expect(resolveComputedProp(rules, underDark, '--as-accent', LT)).toBe(AGNOSTIC_TOKENS.schemes[schemeId].dark['accent'].value);
      expect(resolveComputedProp(rules, underDark, '--as-bg-surface', DK)).toBe(AGNOSTIC_TOKENS.schemes[schemeId].dark['bg.surface'].value);
      expect(resolveComputedProp(rules, underLight, '--as-bg-surface', LT)).toBe(AGNOSTIC_TOKENS.schemes[schemeId].light['bg.surface'].value);
      expect(resolveComputedProp(rules, underLight, '--as-accent', LT)).toBe(AGNOSTIC_TOKENS.schemes[schemeId].light['accent'].value);
      expect(resolveComputedProp(rules, underLight, '--as-bg-surface', DK)).toBe(AGNOSTIC_TOKENS.schemes[schemeId].light['bg.surface'].value);
    }
  });

  it('passes WCAG 2.1 AAA text (>= 7:1) and non-text (>= 3:1) across every role for all 3 schemes', () => {
    for (const schemeId of ['t3', 'ergon', 'demo'] as const) {
      for (const mode of ['light', 'dark'] as const) {
        const baseMode = AGNOSTIC_TOKENS.modes[mode] as Record<string, { readonly value: unknown }>;
        const overlay = AGNOSTIC_TOKENS.schemes[schemeId][mode] as Record<string, { readonly value: unknown }>;
        const color = (key: string): string => {
          const val = overlay[key]?.value ?? baseMode[key]?.value;
          if (typeof val !== 'string') throw new Error(`Missing color ${schemeId}.${mode}.${key}`);
          return val;
        };
        const worstBackdrop = mode === 'light' ? '#000000' : '#ffffff';
        const opacity = GLASS_OPACITY_LIMITS[mode];

        for (const [primitiveName, states] of Object.entries(SEMANTIC_ROLE_TABLE.primitives)) {
          for (const [stateName, rawParts] of Object.entries(states)) {
            const parts = rawParts as Record<string, string>;
            const rawBg = parts.background ? color(parts.background) : undefined;
            if (!rawBg) continue;
            const effectiveBg =
              'opacity' in parts ? compositeOver(rawBg, worstBackdrop, opacity) : rawBg;

            if (parts.text) {
              const ratio = contrastRatio(color(parts.text), effectiveBg);
              expect(
                ratio,
                `${schemeId}.${mode} ${primitiveName}.${stateName} text ${parts.text} on ${parts.background} = ${ratio.toFixed(2)}:1`,
              ).toBeGreaterThanOrEqual(7.0);
            }
            if (parts.mark) {
              const ratio = contrastRatio(color(parts.mark), effectiveBg);
              expect(
                ratio,
                `${schemeId}.${mode} ${primitiveName}.${stateName} mark ${parts.mark} on ${parts.background} = ${ratio.toFixed(2)}:1`,
              ).toBeGreaterThanOrEqual(3.0);
            }
            if (parts.ring) {
              const ringBg = primitiveName === 'button.primary' ? color('bg.surface') : effectiveBg;
              const ratio = contrastRatio(color(parts.ring), ringBg);
              expect(
                ratio,
                `${schemeId}.${mode} ${primitiveName}.${stateName} ring ${parts.ring} = ${ratio.toFixed(2)}:1`,
              ).toBeGreaterThanOrEqual(3.0);
            }
          }
        }
      }
    }
  });
});
