import type { ToneV1 } from '../contracts/primitives.v1.js';

export type StatusShape =
  | 'dot'
  | 'hollow'
  | 'half'
  | 'diamond'
  | 'check'
  | 'cross'
  | 'minus'
  | 'square'
  | 'triangle'
  | 'ring'
  | 'warning'
  | 'question';

export interface ResolvedStatusMeta {
  readonly tone: ToneV1;
  readonly label: string;
  readonly shape: StatusShape;
  readonly unknown: boolean;
}

const KNOWN_STATUSES: Readonly<Record<string, Readonly<Record<string, { readonly tone: ToneV1; readonly label: string; readonly shape: StatusShape }>>>> = {
  activity: {
    idle: { tone: 'neutral', label: 'Idle', shape: 'hollow' },
    queued: { tone: 'info', label: 'Queued', shape: 'half' },
    working: { tone: 'progress', label: 'Working', shape: 'ring' },
    waiting: { tone: 'warning', label: 'Waiting', shape: 'warning' },
    paused: { tone: 'neutral', label: 'Paused', shape: 'minus' },
    done: { tone: 'success', label: 'Done', shape: 'check' },
    failed: { tone: 'danger', label: 'Failed', shape: 'cross' },
    cancelled: { tone: 'neutral', label: 'Cancelled', shape: 'minus' },
  },
  attention: {
    none: { tone: 'neutral', label: 'None', shape: 'hollow' },
    unseen: { tone: 'info', label: 'Unseen', shape: 'dot' },
    input: { tone: 'warning', label: 'Needs input', shape: 'warning' },
    failure: { tone: 'danger', label: 'Failure', shape: 'cross' },
  },
  link: {
    connecting: { tone: 'info', label: 'Connecting', shape: 'half' },
    live: { tone: 'success', label: 'Live', shape: 'dot' },
    polling: { tone: 'info', label: 'Polling', shape: 'ring' },
    reconnecting: { tone: 'warning', label: 'Reconnecting', shape: 'diamond' },
    offline: { tone: 'danger', label: 'Offline', shape: 'cross' },
  },
  tool: {
    drafting: { tone: 'neutral', label: 'Drafting', shape: 'hollow' },
    awaiting_approval: { tone: 'warning', label: 'Awaiting approval', shape: 'warning' },
    running: { tone: 'progress', label: 'Running', shape: 'ring' },
    succeeded: { tone: 'success', label: 'Succeeded', shape: 'check' },
    failed: { tone: 'danger', label: 'Failed', shape: 'cross' },
    denied: { tone: 'danger', label: 'Denied', shape: 'minus' },
    cancelled: { tone: 'neutral', label: 'Cancelled', shape: 'minus' },
  },
  write: {
    saving: { tone: 'progress', label: 'Saving', shape: 'ring' },
    saved: { tone: 'success', label: 'Saved', shape: 'check' },
    sent: { tone: 'info', label: 'Sent', shape: 'dot' },
    queued: { tone: 'info', label: 'Queued', shape: 'half' },
    rejected: { tone: 'danger', label: 'Rejected', shape: 'cross' },
    unconfirmed: { tone: 'warning', label: 'Unconfirmed', shape: 'diamond' },
  },
  delivery: {
    sending: { tone: 'progress', label: 'Sending', shape: 'ring' },
    queued: { tone: 'info', label: 'Queued', shape: 'half' },
    steering: { tone: 'progress', label: 'Steering', shape: 'ring' },
    committed: { tone: 'success', label: 'Committed', shape: 'check' },
    saved: { tone: 'neutral', label: 'Saved', shape: 'hollow' },
    delivered: { tone: 'info', label: 'Delivered', shape: 'dot' },
    read: { tone: 'info', label: 'Read', shape: 'check' },
    acted_on: { tone: 'success', label: 'Acted on', shape: 'check' },
    failed: { tone: 'danger', label: 'Failed', shape: 'cross' },
  },
  presence: {
    active: { tone: 'success', label: 'Active', shape: 'ring' },
    idle: { tone: 'neutral', label: 'Idle', shape: 'hollow' },
    working: { tone: 'progress', label: 'Working', shape: 'ring' },
    away: { tone: 'warning', label: 'Away', shape: 'minus' },
  },
  anchor: {
    exact: { tone: 'success', label: 'Exact', shape: 'check' },
    moved: { tone: 'info', label: 'Moved', shape: 'half' },
    stale: { tone: 'warning', label: 'Stale', shape: 'diamond' },
    lost: { tone: 'danger', label: 'Lost', shape: 'cross' },
  },
};

/** Words that hosts use for the three states that each surface shows in the same way. */
const SHAPE_OF_STATE: Readonly<Record<string, StatusShape>> = {
  active: 'ring',
  running: 'ring',
  working: 'ring',
  in_progress: 'ring',
  pending: 'warning',
  waiting: 'warning',
  needs_you: 'warning',
  needs_input: 'warning',
  awaiting_approval: 'warning',
  question: 'question',
};

/** The shape for a free status word of a host, for example `In progress`. A word that no list has gets a dot. */
export function shapeOfState(value: unknown): StatusShape {
  const word = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  return Object.prototype.hasOwnProperty.call(SHAPE_OF_STATE, word) ? SHAPE_OF_STATE[word]! : 'dot';
}

const VALID_TONES = new Set<ToneV1>(['neutral', 'info', 'progress', 'success', 'warning', 'danger']);

export function normalizeTone(tone: unknown): ToneV1 {
  if (typeof tone === 'string' && VALID_TONES.has(tone as ToneV1)) {
    return tone as ToneV1;
  }
  return 'neutral';
}

/**
 * Resolve a status value against its closed vocabulary.
 * Unknown values are NEVER coerced to a known status: the raw value is preserved
 * as plain text with a `neutral` tone and `unknown: true` so the renderer can show a diagnostic badge.
 */
export function resolveStatusMeta(
  kind: unknown,
  value: unknown,
  overrideText?: unknown,
  overrideTone?: unknown,
): ResolvedStatusMeta {
  // An object from the data has no status text, and it can hold a `toString` that is not a function.
  const hasText = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
  const rawValue = hasText ? String(value) : '';
  const group =
    typeof kind === 'string' && Object.prototype.hasOwnProperty.call(KNOWN_STATUSES, kind)
      ? KNOWN_STATUSES[kind]
      : undefined;
  const known =
    group && Object.prototype.hasOwnProperty.call(group, rawValue)
      ? group[rawValue]
      : undefined;

  if (known) {
    return {
      tone: overrideTone !== undefined ? normalizeTone(overrideTone) : known.tone,
      label: typeof overrideText === 'string' && overrideText.length > 0 ? overrideText : known.label,
      shape: known.shape,
      unknown: false,
    };
  }

  // A state that no list has brings its own text and tone. A value of a known kind can be such a state.
  if (typeof overrideText === 'string' && overrideText.length > 0) {
    return {
      tone: normalizeTone(overrideTone),
      label: overrideText,
      shape: 'square',
      unknown: false,
    };
  }

  return {
    tone: 'neutral',
    label: rawValue || 'Unknown',
    shape: 'square',
    unknown: true,
  };
}
