// The closed word list of each status kind. The shape makes a state readable without its colour.
import type { ToneV1 } from '../../../src/contracts/index.js';

export type StatusShape = 'dot' | 'hollow' | 'half' | 'diamond' | 'check' | 'cross' | 'minus' | 'square' | 'triangle' | 'ring' | 'warning' | 'question';
export interface StatusMeta {
  readonly tone: ToneV1;
  readonly label: string;
  readonly shape: StatusShape;
}

export const STATUSES: Readonly<Record<string, Readonly<Record<string, StatusMeta>>>> = {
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

/** An unknown value keeps its own word and gets a neutral mark. It never becomes a known state. */
export function statusMeta(kind: unknown, value: unknown): StatusMeta {
  const group = typeof kind === 'string' && Object.prototype.hasOwnProperty.call(STATUSES, kind) ? STATUSES[kind] : undefined;
  const known = group && typeof value === 'string' && Object.prototype.hasOwnProperty.call(group, value) ? group[value] : undefined;
  return known ?? { tone: 'neutral', label: String(value ?? 'Unknown'), shape: 'square' };
}
