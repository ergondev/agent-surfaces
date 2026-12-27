// An approval that stands inside the composer. It is a surface document on the core, and it talks to a small demo host in this page.
import type { ToneV1 } from '../../src/contracts/index.js';
import { h } from './dom.js';
import { documentOf, t, type Host, type Surfaces } from './preview/live.js';
import type { Wire } from './wire.js';

export const APPROVAL_STATES = ['pending', 'approved', 'rejected', 'expired', 'no-permission'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];
export const APPROVAL_LABELS: Readonly<Record<ApprovalState, string>> = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected', expired: 'Expired', 'no-permission': 'No permission' };
export const isApprovalState = (value: string): value is ApprovalState => APPROVAL_STATES.includes(value as ApprovalState);

/** The words of the request. The list in the bottom pill shows them too. */
export const APPROVAL_TITLE = 'Remove 14 old upload parts?';
export const APPROVAL_FROM = 'Builder asks';

export type Decision = 'approve' | 'reject';
type Outcome = 'approved' | 'rejected' | 'expired';

const OUTCOME: Readonly<Record<Outcome, readonly [string, ToneV1, string]>> = {
  approved: ['succeeded', 'success', 'Approved once, by you. The agent removes the 14 parts now.'],
  rejected: ['denied', 'danger', 'Rejected by you. Nothing was removed, and the agent looks for another way.'],
  expired: ['cancelled', 'neutral', 'Nobody answered in 15 minutes. Nothing was removed.'],
};

/** The question is always four minutes old, on every day that somebody opens the page. */
const ASKED = new Date(Date.now() - 4 * 60_000).toISOString();

export type AskButton = Decision | 'inspect';
const MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent);
/** The composer owns these keys. They work while the focus is in the thread. */
export const KEYS: Readonly<Record<AskButton, { readonly show: string; readonly aria: string }>> = MAC
  ? { approve: { show: '\u2318 \u21b5', aria: 'Meta+Enter' }, reject: { show: '\u2318 \u232b', aria: 'Meta+Backspace' }, inspect: { show: '\u2318 I', aria: 'Meta+I' } }
  : { approve: { show: 'Ctrl \u21b5', aria: 'Control+Enter' }, reject: { show: 'Ctrl \u232b', aria: 'Control+Backspace' }, inspect: { show: 'Ctrl I', aria: 'Control+I' } };

/** The button that a key presses. With a text in the field, a person writes and does not decide, so no key can answer by accident. */
export function askKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>, writing: boolean): AskButton | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing) return null;
  if (event.key.toLowerCase() === 'i') return 'inspect';
  if (writing) return null;
  return event.key === 'Enter' ? 'approve' : event.key === 'Backspace' ? 'reject' : null;
}

const decide = (decision: Decision): object => ({ type: 'approval.decide', payload: { id: { $bind: '/ask/id' }, digest: { $bind: '/ask/digest' }, decision }, target: 'ask' });

/** The words come from the host, because the text of an agent can hide what an action does. */
export const approvalDocument = documentOf(
  'demo-approval',
  t('stack', { gap: 'small' }, {
    children: [
      t('stack', { direction: 'row', gap: 'small', wrap: true }, {
        when: { value: { $bind: '/ask/open' } },
        children: [t('icon', { icon: 'warning', tone: 'warning' }), t('avatar', { actor: { $bind: '/ask/by' } }), t('text', { text: { $bind: '/ask/title' }, role: 'heading' }), t('text', { text: { $bind: '/ask/who' }, tone: 'muted' }), t('time', { at: { $bind: '/ask/at' }, style: 'relative' })],
      }),
      t('text', { text: { $bind: '/ask/effect' } }, { when: { value: { $bind: '/ask/open' } } }),
      t('code', { text: { $bind: '/ask/command' }, language: 'shell', copyable: true, wrap: true }, { when: [{ value: { $bind: '/ask/open' } }, { value: { $bind: '/local/details', else: false } }] }),
      t('text', { text: { $bind: '/ask/reason', else: '' }, tone: 'muted' }, { when: { value: { $bind: '/ask/reason' } } }),
      t('stack', { direction: 'row', gap: 'small', wrap: true }, {
        when: { value: { $bind: '/ask/open' } },
        children: [
          t('button', { label: 'Approve', kind: 'primary', locked: { $bind: '/ask/locked' } }, { on: { press: decide('approve') } }),
          t('button', { label: 'Reject', locked: { $bind: '/ask/locked' } }, { on: { press: decide('reject') } }),
          t('button', { label: 'Inspect', kind: 'quiet', pressed: { $bind: '/local/details', else: false } }, { on: { press: { set: { '/local/details': { $is: [{ $bind: '/local/details', else: false }, false] } } } } }),
        ],
      }),
      t('status', { kind: 'tool', value: { $bind: '/ask/result', else: '' }, text: { $bind: '/ask/outcome', else: '' }, tone: { $bind: '/ask/tone', else: 'neutral' } }, { when: { value: { $bind: '/ask/outcome' } } }),
    ],
  }),
  { ask: { source: 'approval', params: { id: 'a-17' } } },
);

export class Approval {
  state: ApprovalState = 'pending';

  constructor(
    private readonly wire: Wire,
    private readonly changed: () => void,
  ) {}

  set(state: ApprovalState): void {
    this.state = state;
    this.changed();
  }

  get open(): boolean {
    return this.state === 'pending' || this.state === 'no-permission';
  }

  decide(decision: Decision, digest: string): void {
    if (this.state !== 'pending') return;
    this.wire.say('you', `approval.decide: ${decision}, for the request ${digest}.`);
    this.set(decision === 'approve' ? 'approved' : 'rejected');
  }

  host(): Host {
    const locked = this.state === 'no-permission',
      [result, tone, outcome] = this.state === 'pending' || this.state === 'no-permission' ? ['', 'neutral', ''] : OUTCOME[this.state];
    return {
      data: {
        ask: {
          id: 'a-17',
          digest: 'sha256:9f2c',
          by: { id: 'builder', kind: 'agent', name: 'Builder' },
          who: APPROVAL_FROM,
          at: ASKED,
          title: APPROVAL_TITLE,
          effect: '2.1 GB in the test storage. No finished upload uses them, and a removed part cannot come back.',
          command: 'storage remove uploads-test/parts --older-than 30d --count 14',
          open: this.open,
          locked,
          reason: locked ? 'Only an owner of this storage can answer.' : '',
          result,
          tone,
          outcome,
        },
      },
      actions: ['approval.decide'],
      act: ({ payload }) => {
        const { decision, digest } = payload as { decision: Decision; digest: string };
        this.decide(decision, digest);
      },
    };
  }

  /** The approval with its keys. The composer draws it above its own field, in the same pill. */
  draw(surfaces: Surfaces): HTMLElement {
    const el = h('section', { class: 'ask', 'aria-label': 'Approval', 'data-k': 'ask', 'data-state': this.state }, surfaces.draw(approvalDocument, this.host()));
    if (this.open) {
      const buttons = [...el.querySelectorAll<HTMLElement>('.as-button:not(.as-code *)')];
      for (const [i, name] of (['approve', 'reject', 'inspect'] as const).entries()) {
        const button = buttons[i];
        button?.setAttribute('data-ask', name);
        button?.setAttribute('aria-keyshortcuts', KEYS[name].aria);
        button?.setAttribute('title', KEYS[name].show);
        if (button?.getAttribute('aria-disabled') !== 'true') button?.append(h('kbd', { 'aria-hidden': 'true' }, KEYS[name].show));
      }
    }
    return el;
  }
}
