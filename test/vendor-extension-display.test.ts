// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1,
  FAILURE_ORIGINS_V1,
  NON_NEGOTIABLE_DISPLAY_CATEGORIES_V1,
  VENDOR_EXTENSION_DISPLAY_MODES_V1,
  VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1,
  boundDiagnosticReasonV1,
  classifyVendorExtensionEventTypeV1,
  resolveFailureOriginBadgeV1,
  resolveVendorExtensionDisplayV1,
  validateFailureEnvelopeV1,
  validateVendorExtensionDisplayPolicyV1,
  type FailureOriginV1,
  type VendorExtensionItemCategoryV1,
} from '../src/contracts/vendor-extension-display.v1.js';
import { renderStructuredError } from '../src/web/rich-transcript.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface DisplayVectorFile {
  schemaVersion: string;
  resolutionCases: Array<{
    name: string;
    mode: string;
    category: VendorExtensionItemCategoryV1;
    turnActive: boolean;
    expect: {
      visible: boolean;
      presentation: string;
      collapsed: boolean;
      includeInspector: boolean;
      forcedVisible: boolean;
      retainInTelemetry: boolean;
    };
  }>;
  eventClassificationCases: Array<{
    eventType: string;
    expect: VendorExtensionItemCategoryV1;
  }>;
  failureOriginBadgeCases: Array<{
    origin: FailureOriginV1;
    expect: {
      label: string;
      ariaLabel: string;
      tone: string;
      highlighted: boolean;
    };
  }>;
  failureEnvelopeCases: Array<{
    name: string;
    valid: boolean;
    input: unknown;
  }>;
  displayPolicyCases: Array<{
    name: string;
    valid: boolean;
    input: unknown;
  }>;
}

const vectors = JSON.parse(
  readFileSync(resolve(repoRoot, 'vectors/vendor-extension-display.json'), 'utf8'),
) as DisplayVectorFile;

describe('vendor-extension-display.v1 conformance vectors (TypeScript)', () => {
  it('matches canonical schema version and defaults', () => {
    expect(vectors.schemaVersion).toBe(VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1);
    expect(DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1).toBe('collapsed_after_done');
  });

  it('passes all display resolution vectors', () => {
    for (const c of vectors.resolutionCases) {
      const got = resolveVendorExtensionDisplayV1(c.mode, c.category, c.turnActive);
      expect(
        {
          visible: got.visible,
          presentation: got.presentation,
          collapsed: got.collapsed,
          includeInspector: got.includeInspector,
          forcedVisible: got.forcedVisible,
          retainInTelemetry: got.retainInTelemetry,
        },
        c.name,
      ).toEqual(c.expect);
    }
  });

  it('never hides pending questions or terminal failures under any display mode', () => {
    for (const mode of VENDOR_EXTENSION_DISPLAY_MODES_V1) {
      for (const category of NON_NEGOTIABLE_DISPLAY_CATEGORIES_V1) {
        const res = resolveVendorExtensionDisplayV1(mode, category, false);
        expect(res.visible, `${mode} / ${category}`).toBe(true);
        expect(res.presentation, `${mode} / ${category}`).not.toBe('hidden');
        expect(res.retainInTelemetry).toBe(true);
      }
    }
  });

  it('passes all event classification vectors', () => {
    for (const c of vectors.eventClassificationCases) {
      expect(classifyVendorExtensionEventTypeV1(c.eventType), c.eventType).toBe(c.expect);
    }
  });

  it('passes all failure-origin badge vectors', () => {
    expect(vectors.failureOriginBadgeCases.map((c) => c.origin)).toEqual(FAILURE_ORIGINS_V1);
    for (const c of vectors.failureOriginBadgeCases) {
      const badge = resolveFailureOriginBadgeV1(c.origin);
      expect(
        {
          label: badge.label,
          ariaLabel: badge.ariaLabel,
          tone: badge.tone,
          highlighted: badge.highlighted,
        },
        c.origin,
      ).toEqual(c.expect);
    }
  });

  it('passes all failure envelope validation vectors', () => {
    for (const c of vectors.failureEnvelopeCases) {
      const res = validateFailureEnvelopeV1(c.input);
      expect(res.ok, c.name).toBe(c.valid);
    }
    const protoPayload = JSON.parse(
      '{"schemaVersion":"agent-foundry.failure-envelope.v1","origin":"runtime","stage":"pre_start","category":"sqlite_busy","turnAccepted":false,"retryable":true,"exitCode":null,"signal":null,"httpStatus":null,"resetAt":null,"reason":"locked","boundedStderr":null,"__proto__":{"bad":true}}',
    );
    expect(validateFailureEnvelopeV1(protoPayload).ok).toBe(false);
  });

  it('passes all display policy validation vectors', () => {
    for (const c of vectors.displayPolicyCases) {
      const res = validateVendorExtensionDisplayPolicyV1(c.input);
      expect(res.ok, c.name).toBe(c.valid);
    }
  });

  it('keeps turn.failure and turn.limit visible in all display modes', () => {
    for (const eventType of ['turn.failure', 'turn.limit']) {
      const category = classifyVendorExtensionEventTypeV1(eventType);
      for (const mode of VENDOR_EXTENSION_DISPLAY_MODES_V1) {
        const res = resolveVendorExtensionDisplayV1(mode, category, false);
        expect(res.visible, `${eventType} / ${mode}`).toBe(true);
        expect(res.presentation, `${eventType} / ${mode}`).not.toBe('hidden');
      }
    }
  });

  it('bounds diagnostic reason strings without splitting surrogate pairs', () => {
    const short = 'short reason';
    expect(boundDiagnosticReasonV1(short, 64)).toBe(short);
    const long = 'a'.repeat(600);
    const bounded = boundDiagnosticReasonV1(long, 512);
    expect(Array.from(bounded).length).toBe(512);
    expect(bounded.endsWith('\u2026')).toBe(true);
  });
});

describe('renderStructuredError failure provenance & display policy', () => {
  it('renders origin badge, provenance metadata, and keeps terminal failure visible in hidden mode', () => {
    const view = renderStructuredError(
      {
        id: 'err-launch-64',
        title: 'Launcher refused start',
        origin: 'launcher',
        stage: 'pre_start',
        category: 'launch_failure',
        turnAccepted: false,
        retryable: false,
        exitCode: 64,
        httpStatus: 503,
        resetAt: '2026-12-31T15:00:00Z',
        reason: 'executable not found on host PATH',
        rawPayload: { code: 64 },
      },
      { vendorExtensionDisplayMode: 'hidden' },
    );

    const root = view.element;
    expect(root.hidden).toBe(false);
    expect(root.getAttribute('data-as-display-mode')).toBe('hidden');
    expect(root.getAttribute('data-as-forced-visible')).toBe('true');

    const badge = root.querySelector('.as-rt-origin-badge');
    expect(badge?.textContent).toBe('Launcher');
    expect(badge?.getAttribute('aria-label')).toBe('Failure origin: Launcher');
    expect(badge?.getAttribute('data-as-tone')).toBe('danger');
    expect(badge?.getAttribute('data-as-highlighted')).toBe('true');

    const text = root.textContent ?? '';
    expect(text).toContain('Stage: pre_start');
    expect(text).toContain('Category: launch_failure');
    expect(text).toContain('Turn not accepted');
    expect(text).toContain('Non-retryable');
    expect(text).toContain('Exit code 64');
    expect(text).toContain('HTTP 503');
    expect(text).toContain('Resets at 2026-12-31T15:00:00Z');
    expect(text).toContain('executable not found on host PATH');

    const inspector = root.querySelector('.as-rt-error-inspector') as HTMLElement | null;
    expect(inspector === null || inspector.hidden).toBe(true);
    view.destroy();
  });

  it('shows raw JSON inspector and validation diagnostic when mode is expanded', () => {
    const view = renderStructuredError(
      {
        id: 'err-proto',
        title: 'Protocol error',
        origin: 'protocol',
        stage: 'mid_stream',
        category: 'protocol_error',
        turnAccepted: true,
        retryable: false,
        rawPayload: { jsonrpc: '2.0', code: -32603 },
        validationDiagnostic: 'missing field: result',
      },
      { vendorExtensionDisplayMode: 'expanded' },
    );

    const inspector = view.element.querySelector('.as-rt-error-inspector') as HTMLElement | null;
    expect(inspector?.hidden).toBe(false);
    expect(inspector?.textContent).toContain('Validation: missing field: result');
    expect(inspector?.textContent).toContain('-32603');
    view.destroy();
  });

  it('never hides a structured error even when caller passes a hideable displayCategory', () => {
    for (const mode of VENDOR_EXTENSION_DISPLAY_MODES_V1) {
      const view = renderStructuredError(
        {
          id: `err-override-${mode}`,
          title: 'Terminal failure with overridden category',
          origin: 'runtime',
          stage: 'mid_stream',
          category: 'process_exit',
          turnAccepted: true,
          retryable: false,
          displayCategory: 'keepalive',
        },
        { vendorExtensionDisplayMode: mode },
      );
      expect(view.element.hidden, `mode=${mode}`).toBe(false);
      expect(view.element.getAttribute('data-as-presentation'), `mode=${mode}`).not.toBe('hidden');
      view.destroy();
    }
  });
});
