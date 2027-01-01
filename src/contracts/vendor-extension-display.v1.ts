// Canonical v1 contract for configurable vendor-extension display policy,
// non-negotiable visibility invariants, and structured failure provenance
// (`agent-foundry.vendor-extension-display.v1` / `agent-foundry.failure-envelope.v1`).

export const VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1 =
  'agent-foundry.vendor-extension-display.v1' as const;
export type VendorExtensionDisplaySchemaVersionV1 =
  typeof VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1;

export const FAILURE_ENVELOPE_SCHEMA_VERSION_V1 =
  'agent-foundry.failure-envelope.v1' as const;
export type FailureEnvelopeSchemaVersionV1 = typeof FAILURE_ENVELOPE_SCHEMA_VERSION_V1;

export const VENDOR_EXTENSION_DISPLAY_MODES_V1 = Object.freeze([
  'hidden',
  'collapsed_after_done',
  'expanded',
] as const);

export type VendorExtensionDisplayModeV1 =
  (typeof VENDOR_EXTENSION_DISPLAY_MODES_V1)[number];

export const DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1: VendorExtensionDisplayModeV1 =
  'collapsed_after_done';

export const VENDOR_EXTENSION_ITEM_CATEGORIES_V1 = Object.freeze([
  'keepalive',
  'unrecognised_vendor_frame',
  'malformed_vendor_frame',
  'successful_retry',
  'suppressed_warning',
  'tool_progress',
  'reasoning',
  'recovery_note',
  'delivered_answer_system_row',
  'pending_question',
  'terminal_failure',
  'limit_with_reset',
  'unknown_start_outcome',
  'reassigned_answer',
] as const);

export type VendorExtensionItemCategoryV1 =
  (typeof VENDOR_EXTENSION_ITEM_CATEGORIES_V1)[number];

export const NON_NEGOTIABLE_DISPLAY_CATEGORIES_V1 = Object.freeze([
  'pending_question',
  'terminal_failure',
  'limit_with_reset',
  'unknown_start_outcome',
  'reassigned_answer',
] as const);

const NON_NEGOTIABLE_SET = new Set<string>(NON_NEGOTIABLE_DISPLAY_CATEGORIES_V1);

const HIDDEN_BY_DEFAULT_SET = new Set<string>([
  'keepalive',
  'successful_retry',
  'suppressed_warning',
]);

const COLLAPSED_BY_DEFAULT_SET = new Set<string>([
  'unrecognised_vendor_frame',
  'malformed_vendor_frame',
  'tool_progress',
  'reasoning',
  'recovery_note',
  'delivered_answer_system_row',
]);

const MODE_SET = new Set<string>(VENDOR_EXTENSION_DISPLAY_MODES_V1);
const CATEGORY_SET = new Set<string>(VENDOR_EXTENSION_ITEM_CATEGORIES_V1);

export const VENDOR_EXTENSION_PRESENTATIONS_V1 = Object.freeze([
  'hidden',
  'compact_active',
  'collapsed_chip',
  'full',
  'expanded',
] as const);

export type VendorExtensionPresentationV1 =
  (typeof VENDOR_EXTENSION_PRESENTATIONS_V1)[number];

export interface VendorExtensionDisplayResolutionV1 {
  readonly mode: VendorExtensionDisplayModeV1;
  readonly category: VendorExtensionItemCategoryV1;
  readonly turnActive: boolean;
  readonly visible: boolean;
  readonly presentation: VendorExtensionPresentationV1;
  readonly collapsed: boolean;
  readonly includeInspector: boolean;
  readonly forcedVisible: boolean;
  readonly retainInTelemetry: true;
}

export function isVendorExtensionDisplayModeV1(
  value: unknown,
): value is VendorExtensionDisplayModeV1 {
  return typeof value === 'string' && MODE_SET.has(value);
}

export function normalizeVendorExtensionDisplayModeV1(
  value: unknown,
): VendorExtensionDisplayModeV1 {
  return isVendorExtensionDisplayModeV1(value)
    ? value
    : DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1;
}

export function isVendorExtensionItemCategoryV1(
  value: unknown,
): value is VendorExtensionItemCategoryV1 {
  return typeof value === 'string' && CATEGORY_SET.has(value);
}

export function isNonNegotiableDisplayCategoryV1(
  category: VendorExtensionItemCategoryV1,
): boolean {
  return NON_NEGOTIABLE_SET.has(category);
}

/**
 * Resolves how a transcript item should be rendered for a given display mode and turn phase.
 *
 * Non-negotiable invariant: no display mode (including `'hidden'` / Zen) may ever hide a
 * pending question, terminal failure, limit with reset time, unknown start outcome, or
 * reassigned answer. All items are always retained in structured telemetry.
 */
export function resolveVendorExtensionDisplayV1(
  modeInput: unknown,
  category: VendorExtensionItemCategoryV1,
  turnActive = false,
): VendorExtensionDisplayResolutionV1 {
  const mode = normalizeVendorExtensionDisplayModeV1(modeInput);

  if (NON_NEGOTIABLE_SET.has(category)) {
    const expanded = mode === 'expanded';
    return {
      mode,
      category,
      turnActive,
      visible: true,
      presentation: expanded ? 'expanded' : 'full',
      collapsed: false,
      includeInspector: expanded,
      forcedVisible: mode === 'hidden',
      retainInTelemetry: true,
    };
  }

  if (mode === 'expanded') {
    return {
      mode,
      category,
      turnActive,
      visible: true,
      presentation: 'expanded',
      collapsed: false,
      includeInspector: true,
      forcedVisible: false,
      retainInTelemetry: true,
    };
  }

  if (HIDDEN_BY_DEFAULT_SET.has(category)) {
    return {
      mode,
      category,
      turnActive,
      visible: false,
      presentation: 'hidden',
      collapsed: false,
      includeInspector: false,
      forcedVisible: false,
      retainInTelemetry: true,
    };
  }

  if (COLLAPSED_BY_DEFAULT_SET.has(category)) {
    if (mode === 'hidden') {
      return {
        mode,
        category,
        turnActive,
        visible: false,
        presentation: 'hidden',
        collapsed: false,
        includeInspector: false,
        forcedVisible: false,
        retainInTelemetry: true,
      };
    }
    if (turnActive) {
      return {
        mode,
        category,
        turnActive,
        visible: true,
        presentation: 'compact_active',
        collapsed: false,
        includeInspector: false,
        forcedVisible: false,
        retainInTelemetry: true,
      };
    }
    return {
      mode,
      category,
      turnActive,
      visible: true,
      presentation: 'collapsed_chip',
      collapsed: true,
      includeInspector: false,
      forcedVisible: false,
      retainInTelemetry: true,
    };
  }

  return {
    mode,
    category,
    turnActive,
    visible: false,
    presentation: 'hidden',
    collapsed: false,
    includeInspector: false,
    forcedVisible: false,
    retainInTelemetry: true,
  };
}

/**
 * Maps canonical event type strings from the ACP normaliser onto display categories.
 */
export function classifyVendorExtensionEventTypeV1(
  eventType: string,
): VendorExtensionItemCategoryV1 {
  switch (eventType) {
    case 'session.keepalive':
      return 'keepalive';
    case 'vendor.extension.unrecognised':
      return 'unrecognised_vendor_frame';
    case 'vendor.extension.malformed':
      return 'malformed_vendor_frame';
    case 'retry.succeeded':
      return 'successful_retry';
    case 'warning.suppressed':
      return 'suppressed_warning';
    case 'tool.progress':
    case 'tool.trace':
      return 'tool_progress';
    case 'reasoning':
    case 'turn.progress':
      return 'reasoning';
    case 'turn.summary':
    case 'model.usage':
    case 'turn.diagnostic':
    case 'recovery.note':
      return 'recovery_note';
    case 'answer.delivered_system':
      return 'delivered_answer_system_row';
    case 'question.pending':
      return 'pending_question';
    case 'turn.failure':
    case 'turn.failed':
    case 'failure.terminal':
      return 'terminal_failure';
    case 'turn.limit':
    case 'limit.reached':
    case 'limit.quota_exhausted':
    case 'limit.rate_limit':
      return 'limit_with_reset';
    case 'start.outcome_unknown':
    case 'turn.unknown_start_outcome':
      return 'unknown_start_outcome';
    case 'answer.reassigned':
      return 'reassigned_answer';
    default:
      return 'unrecognised_vendor_frame';
  }
}

// ---------------------------------------------------------------- Failure Provenance

export const FAILURE_ORIGINS_V1 = Object.freeze([
  'host',
  'runtime',
  'launcher',
  'transport',
  'protocol',
  'provider',
  'agent',
  'tool',
] as const);

export type FailureOriginV1 = (typeof FAILURE_ORIGINS_V1)[number];

export const FAILURE_STAGES_V1 = Object.freeze([
  'pre_start',
  'session_resume',
  'prompt_dispatch',
  'mid_stream',
  'post_output',
  'cleanup',
] as const);

export type FailureStageV1 = (typeof FAILURE_STAGES_V1)[number];

export const FAILURE_CATEGORIES_V1 = Object.freeze([
  'launch_failure',
  'sqlite_busy',
  'oom_kill',
  'rate_limit',
  'quota_exhausted',
  'protocol_error',
  'unknown_start_outcome',
  'process_exit',
  'tool_error',
] as const);

export type FailureCategoryV1 = (typeof FAILURE_CATEGORIES_V1)[number];

export type FailureOriginBadgeToneV1 = 'danger' | 'warning' | 'info' | 'neutral';

export interface FailureOriginBadgeV1 {
  readonly origin: FailureOriginV1;
  readonly label: string;
  readonly ariaLabel: string;
  readonly tone: FailureOriginBadgeToneV1;
  readonly highlighted: boolean;
}

const FAILURE_ORIGIN_BADGES: Readonly<Record<FailureOriginV1, FailureOriginBadgeV1>> =
  Object.freeze({
    host: Object.freeze({
      origin: 'host',
      label: 'Host',
      ariaLabel: 'Failure origin: Host',
      tone: 'danger',
      highlighted: true,
    }),
    runtime: Object.freeze({
      origin: 'runtime',
      label: 'Runtime',
      ariaLabel: 'Failure origin: Runtime',
      tone: 'danger',
      highlighted: true,
    }),
    launcher: Object.freeze({
      origin: 'launcher',
      label: 'Launcher',
      ariaLabel: 'Failure origin: Launcher',
      tone: 'danger',
      highlighted: true,
    }),
    transport: Object.freeze({
      origin: 'transport',
      label: 'Transport',
      ariaLabel: 'Failure origin: Transport',
      tone: 'warning',
      highlighted: false,
    }),
    protocol: Object.freeze({
      origin: 'protocol',
      label: 'Protocol',
      ariaLabel: 'Failure origin: Protocol',
      tone: 'warning',
      highlighted: false,
    }),
    provider: Object.freeze({
      origin: 'provider',
      label: 'Provider',
      ariaLabel: 'Failure origin: Provider',
      tone: 'warning',
      highlighted: true,
    }),
    agent: Object.freeze({
      origin: 'agent',
      label: 'Agent',
      ariaLabel: 'Failure origin: Agent',
      tone: 'info',
      highlighted: true,
    }),
    tool: Object.freeze({
      origin: 'tool',
      label: 'Tool',
      ariaLabel: 'Failure origin: Tool',
      tone: 'neutral',
      highlighted: false,
    }),
  });

const FAILURE_ORIGIN_SET = new Set<string>(FAILURE_ORIGINS_V1);
const FAILURE_STAGE_SET = new Set<string>(FAILURE_STAGES_V1);
const FAILURE_CATEGORY_SET = new Set<string>(FAILURE_CATEGORIES_V1);
const UNSAFE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export function isFailureOriginV1(value: unknown): value is FailureOriginV1 {
  return typeof value === 'string' && FAILURE_ORIGIN_SET.has(value);
}

export function isFailureStageV1(value: unknown): value is FailureStageV1 {
  return typeof value === 'string' && FAILURE_STAGE_SET.has(value);
}

export function isFailureCategoryV1(value: unknown): value is FailureCategoryV1 {
  return typeof value === 'string' && FAILURE_CATEGORY_SET.has(value);
}

export function resolveFailureOriginBadgeV1(
  origin: FailureOriginV1,
): FailureOriginBadgeV1 {
  return FAILURE_ORIGIN_BADGES[origin];
}

export const DEFAULT_MAX_DIAGNOSTIC_REASON_CHARS = 512;

export function boundDiagnosticReasonV1(
  reason: string,
  maxChars = DEFAULT_MAX_DIAGNOSTIC_REASON_CHARS,
): string {
  const limit = Number.isInteger(maxChars) && maxChars >= 1 ? maxChars : DEFAULT_MAX_DIAGNOSTIC_REASON_CHARS;
  const chars = Array.from(reason);
  if (chars.length <= limit) {
    return reason;
  }
  if (limit === 1) {
    return '\u2026';
  }
  return `${chars.slice(0, limit - 1).join('')}\u2026`;
}

export const EXTENSION_VISIBILITY_STATES_V1 = Object.freeze([
  'hidden',
  'collapsed',
  'expanded',
] as const);

export type ExtensionVisibilityStateV1 =
  (typeof EXTENSION_VISIBILITY_STATES_V1)[number];

const EXTENSION_VISIBILITY_STATE_SET = new Set<string>(EXTENSION_VISIBILITY_STATES_V1);

export interface VendorExtensionVisibilityRulesV1 {
  readonly pending_question: 'always_visible';
  readonly terminal_failure: 'always_visible';
  readonly vendor_extensions_in_progress: ExtensionVisibilityStateV1;
  readonly vendor_extensions_after_done: ExtensionVisibilityStateV1;
}

export interface VendorExtensionDisplayPolicyV1 {
  readonly schemaVersion: VendorExtensionDisplaySchemaVersionV1;
  readonly vendorExtensionDisplayMode: VendorExtensionDisplayModeV1;
  readonly visibilityRules: VendorExtensionVisibilityRulesV1;
}

export type VendorExtensionDisplayPolicyValidationResultV1 =
  | { readonly ok: true; readonly value: VendorExtensionDisplayPolicyV1 }
  | { readonly ok: false; readonly error: string };

const ALLOWED_POLICY_KEYS = new Set<string>([
  'schemaVersion',
  'vendorExtensionDisplayMode',
  'visibilityRules',
]);

const ALLOWED_VISIBILITY_RULE_KEYS = new Set<string>([
  'pending_question',
  'terminal_failure',
  'vendor_extensions_in_progress',
  'vendor_extensions_after_done',
]);

export function isExtensionVisibilityStateV1(
  value: unknown,
): value is ExtensionVisibilityStateV1 {
  return typeof value === 'string' && EXTENSION_VISIBILITY_STATE_SET.has(value);
}

/**
 * Validates a `agent-foundry.vendor-extension-display.v1` policy document.
 */
export function validateVendorExtensionDisplayPolicyV1(
  value: unknown,
): VendorExtensionDisplayPolicyValidationResultV1 {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'vendorExtensionDisplay: expected an object' };
  }

  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) {
      return { ok: false, error: `vendorExtensionDisplay: forbidden property "${key}"` };
    }
    if (!ALLOWED_POLICY_KEYS.has(key)) {
      return { ok: false, error: `vendorExtensionDisplay: unexpected property "${key}"` };
    }
  }

  if (value['schemaVersion'] !== VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1) {
    return {
      ok: false,
      error: `vendorExtensionDisplay: schemaVersion must equal '${VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1}'`,
    };
  }

  if (!isVendorExtensionDisplayModeV1(value['vendorExtensionDisplayMode'])) {
    return {
      ok: false,
      error: 'vendorExtensionDisplay: invalid vendorExtensionDisplayMode',
    };
  }
  const mode = value['vendorExtensionDisplayMode'];

  const rules = value['visibilityRules'];
  if (!isPlainObject(rules)) {
    return {
      ok: false,
      error: 'vendorExtensionDisplay: visibilityRules must be an object',
    };
  }

  for (const key of Object.keys(rules)) {
    if (UNSAFE_KEYS.has(key)) {
      return { ok: false, error: `vendorExtensionDisplay.visibilityRules: forbidden property "${key}"` };
    }
    if (!ALLOWED_VISIBILITY_RULE_KEYS.has(key)) {
      return { ok: false, error: `vendorExtensionDisplay.visibilityRules: unexpected property "${key}"` };
    }
  }

  if (rules['pending_question'] !== 'always_visible') {
    return {
      ok: false,
      error: "vendorExtensionDisplay: visibilityRules.pending_question must equal 'always_visible'",
    };
  }
  if (rules['terminal_failure'] !== 'always_visible') {
    return {
      ok: false,
      error: "vendorExtensionDisplay: visibilityRules.terminal_failure must equal 'always_visible'",
    };
  }

  const inProgress = rules['vendor_extensions_in_progress'];
  const afterDone = rules['vendor_extensions_after_done'];
  if (!isExtensionVisibilityStateV1(inProgress)) {
    return {
      ok: false,
      error: 'vendorExtensionDisplay: invalid visibilityRules.vendor_extensions_in_progress',
    };
  }
  if (!isExtensionVisibilityStateV1(afterDone)) {
    return {
      ok: false,
      error: 'vendorExtensionDisplay: invalid visibilityRules.vendor_extensions_after_done',
    };
  }

  if (mode === 'hidden' && (inProgress !== 'hidden' || afterDone !== 'hidden')) {
    return {
      ok: false,
      error:
        "vendorExtensionDisplay: hidden mode requires vendor_extensions_in_progress and vendor_extensions_after_done to be 'hidden'",
    };
  }
  if (mode === 'collapsed_after_done' && afterDone !== 'collapsed') {
    return {
      ok: false,
      error:
        "vendorExtensionDisplay: collapsed_after_done mode requires vendor_extensions_after_done to be 'collapsed'",
    };
  }
  if (mode === 'expanded' && (inProgress !== 'expanded' || afterDone !== 'expanded')) {
    return {
      ok: false,
      error:
        "vendorExtensionDisplay: expanded mode requires vendor_extensions_in_progress and vendor_extensions_after_done to be 'expanded'",
    };
  }

  return { ok: true, value: value as unknown as VendorExtensionDisplayPolicyV1 };
}

export interface FailureEnvelopeV1 {
  readonly schemaVersion: FailureEnvelopeSchemaVersionV1;
  readonly origin: FailureOriginV1;
  readonly stage: FailureStageV1;
  readonly category: FailureCategoryV1;
  readonly turnAccepted: boolean;
  readonly retryable: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly httpStatus: number | null;
  readonly resetAt: string | null;
  readonly reason: string;
  readonly boundedStderr: string | null;
}

export type FailureEnvelopeValidationResultV1 =
  | { readonly ok: true; readonly value: FailureEnvelopeV1 }
  | { readonly ok: false; readonly error: string };

const ALLOWED_ENVELOPE_KEYS = new Set<string>([
  'schemaVersion',
  'origin',
  'stage',
  'category',
  'turnAccepted',
  'retryable',
  'exitCode',
  'signal',
  'httpStatus',
  'resetAt',
  'reason',
  'boundedStderr',
]);

const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const MAX_BOUNDED_STDERR_CHARS = 65_536;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

function isValidRfc3339(value: string): boolean {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }
  if (match[7] !== 'Z') {
    const oh = Number(match[9]);
    const om = Number(match[10]);
    if (oh > 23 || om > 59) {
      return false;
    }
  }
  return true;
}

export function validateFailureEnvelopeV1(
  value: unknown,
): FailureEnvelopeValidationResultV1 {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'failureEnvelope: expected an object' };
  }

  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) {
      return { ok: false, error: `failureEnvelope: forbidden property "${key}"` };
    }
    if (!ALLOWED_ENVELOPE_KEYS.has(key)) {
      return { ok: false, error: `failureEnvelope: unexpected property "${key}"` };
    }
  }

  for (const required of ALLOWED_ENVELOPE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(value, required)) {
      return { ok: false, error: `failureEnvelope: missing required property "${required}"` };
    }
  }

  if (value['schemaVersion'] !== FAILURE_ENVELOPE_SCHEMA_VERSION_V1) {
    return {
      ok: false,
      error: `failureEnvelope: schemaVersion must equal '${FAILURE_ENVELOPE_SCHEMA_VERSION_V1}'`,
    };
  }
  if (!isFailureOriginV1(value['origin'])) {
    return { ok: false, error: 'failureEnvelope: invalid origin' };
  }
  if (!isFailureStageV1(value['stage'])) {
    return { ok: false, error: 'failureEnvelope: invalid stage' };
  }
  if (!isFailureCategoryV1(value['category'])) {
    return { ok: false, error: 'failureEnvelope: invalid category' };
  }
  if (typeof value['turnAccepted'] !== 'boolean') {
    return { ok: false, error: 'failureEnvelope: turnAccepted must be a boolean' };
  }
  if (typeof value['retryable'] !== 'boolean') {
    return { ok: false, error: 'failureEnvelope: retryable must be a boolean' };
  }
  const reason = value['reason'];
  if (!isNonEmptyString(reason) || Array.from(reason).length > 8192) {
    return {
      ok: false,
      error: 'failureEnvelope: reason must be a non-empty non-whitespace string <= 8192 chars',
    };
  }

  const exitCode = value['exitCode'];
  if (exitCode !== null) {
    if (
      typeof exitCode !== 'number' ||
      !Number.isInteger(exitCode) ||
      exitCode < INT32_MIN ||
      exitCode > INT32_MAX
    ) {
      return {
        ok: false,
        error: 'failureEnvelope: exitCode must be an int32 integer or null',
      };
    }
  }

  const signal = value['signal'];
  if (signal !== null && (!isNonEmptyString(signal) || Array.from(signal).length > 64)) {
    return {
      ok: false,
      error: 'failureEnvelope: signal must be a non-empty string <= 64 chars or null',
    };
  }

  const httpStatus = value['httpStatus'];
  if (httpStatus !== null) {
    if (
      typeof httpStatus !== 'number' ||
      !Number.isInteger(httpStatus) ||
      httpStatus < 100 ||
      httpStatus > 599
    ) {
      return {
        ok: false,
        error: 'failureEnvelope: httpStatus must be an integer between 100 and 599 or null',
      };
    }
  }

  const resetAt = value['resetAt'];
  if (resetAt !== null && (typeof resetAt !== 'string' || !isValidRfc3339(resetAt))) {
    return {
      ok: false,
      error: 'failureEnvelope: resetAt must be a valid RFC 3339 date-time string or null',
    };
  }

  const boundedStderr = value['boundedStderr'];
  if (
    boundedStderr !== null &&
    (typeof boundedStderr !== 'string' || Array.from(boundedStderr).length > MAX_BOUNDED_STDERR_CHARS)
  ) {
    return {
      ok: false,
      error: `failureEnvelope: boundedStderr must be a string <= ${MAX_BOUNDED_STDERR_CHARS} chars or null`,
    };
  }

  // Cross-field invariants matching failure-envelope-v1.schema.json
  const origin = value['origin'];
  const stage = value['stage'];
  const category = value['category'];
  const turnAccepted = value['turnAccepted'];
  const retryable = value['retryable'];

  if (category === 'launch_failure' && stage === 'pre_start' && exitCode === 64) {
    if (origin !== 'launcher') {
      return {
        ok: false,
        error:
          "failureEnvelope: launch_failure at pre_start with exitCode == 64 requires origin == 'launcher'",
      };
    }
    if (turnAccepted) {
      return {
        ok: false,
        error:
          'failureEnvelope: launch_failure at pre_start with exitCode == 64 requires turnAccepted == false',
      };
    }
  }

  if (category === 'unknown_start_outcome' && retryable) {
    return {
      ok: false,
      error: 'failureEnvelope: unknown_start_outcome requires retryable == false',
    };
  }

  return { ok: true, value: value as unknown as FailureEnvelopeV1 };
}
