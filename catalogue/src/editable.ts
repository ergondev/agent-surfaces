// A draft of an agent that a person changes in place and sends back. It showcases the `editable_text` contract (PR #14)
// across plain text, Markdown edit, Markdown preview, dirty diff and submitted states without moving any row in the feed.
import type { ToneV1 } from '../../src/contracts/index.js';
import { h } from './dom.js';
import { documentOf, t, type Host, type Surfaces } from './preview/live.js';
import type { Wire } from './wire.js';

/** Interactive states for the `editable_text` / Markdown draft showcase. */
export const EDITABLE_STATES = {
  markdown_edit: 'Edit Markdown',
  markdown_preview: 'Preview',
  plain: 'Plain text',
  dirty: 'Changed',
  submitted: 'Sent back',
} as const;
export type EditableState = keyof typeof EDITABLE_STATES;
export const isEditableState = (value: string): value is EditableState => Object.hasOwn(EDITABLE_STATES, value);

const MARKDOWN = `# Rule for large uploads

Files above 100 MB go up in parts of 8 MB.

- After a lost connection, continue from the **last part** that arrived.
- Try each part eight times, and then ask the person.
- Never say "Error" while a file waits.

The server keeps an open upload for \`7 days\`.`;

const CHANGED = MARKDOWN.replace('Try each part eight times', 'Try each part **twelve** times').replace('while a file waits.', 'while a file waits.\n- Show how much of the file has arrived.');

const PLAIN = `Hello Jonas,

the repair is ready. A large file now continues after a lost connection, and it no longer starts again.

Please test it with your file from Monday.

Builder`;

export interface LineDiff {
  /** Each line starts with a space, a minus or a plus. */
  readonly text: string;
  /** Lines that are new or different in the second text, or only in the first one. */
  readonly changed: number;
}

/** The longest list of equal lines stays, and everything else is taken away or added. */
export function diffLines(before: string, after: string): LineDiff {
  const a = before.split('\n'),
    b = after.split('\n'),
    width = b.length + 1;
  const same = new Uint32Array((a.length + 1) * width),
    at = (i: number, j: number): number => same[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) same[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  }
  const out: string[] = [];
  let i = 0,
    j = 0,
    gone = 0,
    added = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(` ${a[i++]}`);
      j++;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) {
      out.push(`-${a[i++]}`);
      gone++;
    } else {
      out.push(`+${b[j++]}`);
      added++;
    }
  }
  return { text: out.join('\n'), changed: Math.max(gone, added) };
}

const ID = 'demo-editable';
/** A select gives a list, so the state is a list too. */
const VIEW = { $bind: '/local/view', else: { $bind: '/edit/view' } };
/** The same for the text that went back. */
const AFTER = { $bind: '/local/after', else: ['version'] };
const TEXT = { $bind: '/local/text', else: { $bind: '/edit/draft' } };
const open = { value: { $bind: '/edit/open' } };
const sent = { ...open, not: true };
const markdown = { value: { $bind: '/edit/markdown' } };
type Test = { readonly value: unknown; readonly not: boolean };
const viewIs = (view: string, not = false): Test => ({ value: { $is: [VIEW, [view]] }, not });
const afterIs = (view: string, not = false): Test => ({ value: { $is: [AFTER, [view]] }, not });
const CHANGES = [t('code', { text: { $bind: '/edit/diff' }, language: 'diff', wrap: true })];

/** The words above the draft come from the host. The text of the draft is data, and the preview never runs any HTML in it. */
export const editableDocument = documentOf(
  ID,
  t('stack', { gap: 'medium' }, {
    children: [
      t('stack', { direction: 'row', gap: 'small', wrap: true }, {
        children: [
          t('avatar', { actor: { $bind: '/edit/by' } }),
          t('text', { text: { $bind: '/edit/title' }, role: 'heading' }),
          t('text', { text: { $bind: '/edit/ask' }, tone: 'muted', grow: true }),
          t('select', {
            view: 'segments',
            options: [{ id: 'write', label: 'Write' }, { id: 'both', label: 'Side by side' }, { id: 'preview', label: 'Preview' }, { id: 'changes', label: 'Changes' }],
            value: VIEW,
          }, { name: 'How to show the draft', when: [open, markdown], on: { change: { set: { '/local/view': { $event: '/value' } } } } }),
          t('select', {
            view: 'segments',
            options: [{ id: 'version', label: 'Your version' }, { id: 'changes', label: 'Changes' }],
            value: AFTER,
          }, { name: 'How to show your version', when: [sent, markdown], on: { change: { set: { '/local/after': { $event: '/value' } } } } }),
        ],
      }),
      t('stack', { direction: 'auto', gap: 'large', align: 'stretch' }, {
        children: [
          t('field', { value: TEXT, multiline: true, grow: true }, {
            name: 'Text of the draft',
            when: [open, viewIs('preview', true), viewIs('changes', true)],
            on: { change: { set: { '/local/text': { $event: '/value' } } } },
          }),
          t('group', { label: 'Preview', level: 4, grow: true }, { when: [open, markdown, viewIs('write', true), viewIs('changes', true)], children: [t('markdown', { text: TEXT })] }),
          t('group', { label: 'Your changes', level: 4, grow: true }, { when: [open, viewIs('changes')], children: CHANGES }),
          t('group', { label: 'Your version', level: 4, grow: true }, { when: [sent, afterIs('changes', true)], children: [t('markdown', { text: { $bind: '/edit/sent', else: '' } })] }),
          t('group', { label: 'Your changes', level: 4, grow: true }, { when: [sent, afterIs('changes')], children: CHANGES }),
        ],
      }),
      t('stack', { direction: 'row', gap: 'small', wrap: true }, {
        children: [
          t('button', { label: 'Send back', kind: 'primary' }, {
            when: open,
            on: { press: { type: 'text.submit', payload: { id: { $bind: '/edit/id' }, base: { $bind: '/edit/base' }, text: TEXT }, target: 'edit' } },
          }),
          t('button', { label: 'Reset to the draft', kind: 'quiet', icon: 'undo' }, { when: [open, { value: { $bind: '/edit/dirty' } }], on: { press: { set: { '/local/text': { $bind: '/edit/draft' } } } } }),
          t('button', { label: 'Edit again', icon: 'edit' }, { when: sent, on: { press: { type: 'text.reopen', target: 'edit' } } }),
          t('status', { kind: 'write', value: { $bind: '/edit/mark' }, text: { $bind: '/edit/state' }, tone: { $bind: '/edit/tone' } }),
        ],
      }),
    ],
  }),
  { edit: { source: 'draft', params: { id: 't-9' } } },
);

export class Editable {
  private format: 'markdown' | 'plain' = 'markdown';
  private defaultView: string[] = ['both'];
  private sent: string | null = null;
  private timer = 0;

  constructor(
    private readonly surfaces: Surfaces,
    private readonly wire: Wire,
    private readonly changed: () => void,
  ) {}

  private get draft(): string {
    return this.format === 'markdown' ? MARKDOWN : PLAIN;
  }

  private get text(): string {
    return this.surfaces.textOf(ID, 'text') ?? this.draft;
  }

  load(state: EditableState | 'normal'): void {
    const resolved: EditableState = state === 'normal' ? 'markdown_edit' : state;
    this.stop();
    this.format = resolved === 'plain' ? 'plain' : 'markdown';
    this.defaultView = resolved === 'markdown_preview' ? ['preview'] : ['both'];
    this.sent = resolved === 'submitted' ? CHANGED : null;
    this.surfaces.start(ID, resolved === 'dirty' || resolved === 'submitted' ? { text: CHANGED } : {});
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private say(from: 'you' | 'agent', text: string): void {
    this.wire.say(from, text);
    this.changed();
  }

  private submit(text: string, base: string): void {
    const { changed } = diffLines(this.draft, text),
      what = changed === 0 ? 'with no change' : `with ${changed} changed ${changed === 1 ? 'line' : 'lines'}`;
    this.sent = text;
    this.say('you', `text.submit: ${text.length} characters, ${what}, made from ${base}.`);
    this.timer = window.setTimeout(() => this.say('agent', changed === 0 ? 'Uses the draft as it is.' : `Reads your version. It is now the rule, ${what}.`), 700);
  }

  host(): Host {
    const { text, draft } = this,
      open = this.sent === null,
      { changed, text: diff } = diffLines(draft, text);
    const [mark, tone, state]: readonly [string, ToneV1, string] = !open
      ? ['saved', 'success', 'Sent back to Builder']
      : changed > 0
        ? ['unconfirmed', 'info', `You changed ${changed} ${changed === 1 ? 'line' : 'lines'}`]
        : ['queued', 'neutral', 'No change yet'];
    return {
      data: {
        edit: {
          id: 't-9',
          base: 'sha256:41d0',
          by: { id: 'builder', kind: 'agent', name: 'Builder' },
          title: this.format === 'markdown' ? 'Rule for large uploads' : 'Reply to Jonas',
          ask: open ? 'Change this draft, and send it back.' : 'Builder has your version.',
          draft,
          markdown: this.format === 'markdown',
          view: this.defaultView,
          open,
          dirty: changed > 0,
          diff,
          sent: this.sent ?? '',
          mark,
          tone,
          state,
        },
      },
      actions: ['text.submit', 'text.reopen'],
      act: ({ type, payload }) => {
        if (type === 'text.reopen') {
          this.stop();
          this.sent = null;
          return;
        }
        const { text: back, base } = payload as { text: string; base: string };
        this.submit(back, base);
      },
    };
  }

  draw(): HTMLElement {
    return h(
      'section',
      {
        class: 'editable',
        'aria-label': 'A draft to change',
        onkeydown: (event: Event) => {
          const e = event as KeyboardEvent;
          if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
          e.preventDefault();
          (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-kind="primary"]')?.click();
        },
      },
      this.surfaces.draw(editableDocument, this.host()),
    );
  }
}
