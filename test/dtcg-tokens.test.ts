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
  compositeOver,
  computeInnerRadius,
  contrastRatio,
  getAgnosticTokensCss,
} from '../src/tokens/index.js';
import { AS_CSS_TOKEN_NAMES } from '../src/core/index.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const GENERATED_FILES = [
  'generated/agnostic.tokens.json',
  'generated/tokens.css',
  'generated/tokens.rs',
  'generated/AgentSurfacesTokens.kt',
  'generated/AgentSurfacesTokens.swift',
  'src/tokens/generated.ts',
] as const;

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
    expect(css).toBe(AGNOSTIC_TOKENS_CSS);
  });

  it('exports the neutral agnostic skin with all Section 9.2 values', () => {
    expect(AGNOSTIC_SKIN_NAME).toBe('agnostic');

    // Text muted and action/accent values
    expect(AGNOSTIC_TOKENS.modes.light['text.muted'].value).toBe('#485465');
    expect(AGNOSTIC_TOKENS.modes.dark['text.muted'].value).toBe('#a8b5c6');
    expect(AGNOSTIC_TOKENS.modes.light['action'].value).toBe('#1e40af');
    expect(AGNOSTIC_TOKENS.modes.dark['action'].value).toBe('#93c5fd');
    expect(AGNOSTIC_TOKENS.modes.light['accent'].value).toBe('#2563eb');
    expect(AGNOSTIC_TOKENS.modes.dark['accent'].value).toBe('#60a5fa');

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
      dark: 0.83,
      reducedTransparency: 1,
    });

    // Inner corner radius rule
    expect(INNER_CORNER_FORMULA).toBe('outer - padding - border');
    expect(computeInnerRadius(14, 8, 0)).toBe(6);
    expect(computeInnerRadius(14, 8, 1)).toBe(5);
    expect(computeInnerRadius(6, 12, 1)).toBe(0);
  });

  it('documents semantic roles with zero missing token references', () => {
    const baseKeys = new Set(Object.keys(AGNOSTIC_TOKENS.base));
    const lightKeys = new Set(Object.keys(AGNOSTIC_TOKENS.modes.light));
    const darkKeys = new Set(Object.keys(AGNOSTIC_TOKENS.modes.dark));

    expect(SEMANTIC_ROLE_TABLE.states).toEqual([
      'normal',
      'hover',
      'pressed',
      'focused',
      'selected',
      'locked',
    ]);

    for (const [primitiveName, states] of Object.entries(SEMANTIC_ROLE_TABLE.primitives)) {
      for (const stateName of SEMANTIC_ROLE_TABLE.states) {
        const roleState = states[stateName as keyof typeof states] as Record<string, string>;
        expect(roleState, `missing ${primitiveName}.${stateName}`).toBeDefined();
        for (const [partName, tokenRef] of Object.entries(roleState)) {
          const inLight = baseKeys.has(tokenRef) || lightKeys.has(tokenRef);
          const inDark = baseKeys.has(tokenRef) || darkKeys.has(tokenRef);
          expect(
            inLight && inDark,
            `unresolved token ${tokenRef} at ${primitiveName}.${stateName}.${partName}`,
          ).toBe(true);
        }
      }
    }
  });

  it('keeps generated multi-platform outputs strictly public-safe and host-agnostic', () => {
    const forbidden = [/dynacom\.dev/i, /momento/i, /t3\.widget\.v1/i, /circuit\s*hairline/i];
    for (const relPath of GENERATED_FILES) {
      const content = readFileSync(resolve(repoRoot, relPath), 'utf8');
      expect(content.length).toBeGreaterThan(0);
      for (const pattern of forbidden) {
        expect(content, `${relPath} matched ${pattern}`).not.toMatch(pattern);
      }
    }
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

      it('passes >= 7.0:1 (AAA) for action.contrast on action and text.inverse on text.primary', () => {
        const actionBtnRatio = contrastRatio(color('action.contrast'), color('action'));
        expect(
          actionBtnRatio,
          `${mode}: action.contrast on action = ${actionBtnRatio.toFixed(2)}:1`,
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
        const minOpacity = mode === 'light' ? 0.84 : 0.83;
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
    });
  }
});
