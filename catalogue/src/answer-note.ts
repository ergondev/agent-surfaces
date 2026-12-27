// A note on one selected answer. It works the same for one answer and for several ones, in the bottom pill and in the feed.
// A note never changes what is selected. It stays when its answer loses the selection, and it goes only with a selected answer.
import { h } from './dom.js';
import { icon } from './preview/draw.js';

export interface NoteStore {
  readonly get: (id: string) => string;
  readonly set: (id: string, text: string) => void;
}

export class AnswerNotes {
  /** The open fields, with what stands in them now. */
  private readonly drafts = new Map<string, string>();

  constructor(
    private readonly scope: string,
    private readonly store: NoteStore,
    private readonly changed: () => void,
  ) {}

  private idOf = (id: string): string => `note-${this.scope}-${id}`;

  open(id: string): void {
    this.drafts.set(id, this.store.get(id));
    this.changed();
    document.getElementById(this.idOf(id))?.querySelector('textarea')?.focus({ preventScroll: true });
  }

  write(id: string, text: string): void {
    if (this.drafts.has(id)) this.drafts.set(id, text);
  }

  save(id: string): void {
    const text = this.drafts.get(id);
    if (text === undefined) return;
    this.drafts.delete(id);
    this.store.set(id, text.trim());
    this.shut(id);
  }

  cancel(id: string): void {
    this.drafts.delete(id);
    this.shut(id);
  }

  private shut(id: string): void {
    this.changed();
    document.querySelector<HTMLElement>(`[aria-controls="${this.idOf(id)}"]`)?.focus({ preventScroll: true });
  }

  /** An answer that goes now takes the open fields with it, so no written word is lost. */
  flush(): void {
    const open = [...this.drafts];
    this.drafts.clear();
    for (const [id, text] of open) this.store.set(id, text.trim());
  }

  /** The small button on a selected answer. */
  button(id: string, label: string): HTMLElement {
    const opened = this.drafts.has(id),
      has = this.store.get(id) !== '',
      words = has ? `Change the note for "${label}"` : `Add a note to "${label}"`;
    return h(
      'button',
      {
        type: 'button',
        class: 'note-button',
        'data-k': `note-button-${id}`,
        'data-has-note': has,
        title: words,
        'aria-label': words,
        'aria-expanded': opened,
        'aria-controls': this.idOf(id),
        onclick: () => (opened ? this.save(id) : this.open(id)),
      },
      icon('comment'),
      h('span', null, 'Note'),
    );
  }

  /** What stands below a selected answer: the open field, the saved note, or nothing. */
  body(id: string, label: string): HTMLElement | null {
    const draft = this.drafts.get(id),
      saved = this.store.get(id);
    if (draft === undefined) return saved ? h('p', { class: 'answer-note-saved', 'data-k': `note-${id}`, id: this.idOf(id) }, saved) : null;
    return h(
      'div',
      { class: 'answer-note', 'data-k': `note-${id}`, id: this.idOf(id) },
      h('textarea', {
        rows: 2,
        value: draft,
        placeholder: 'Optional note on this answer',
        'aria-label': `Note for "${label}"`,
        oninput: (event: Event) => this.write(id, (event.target as HTMLTextAreaElement).value),
        onkeydown: (event: Event) => {
          const e = event as KeyboardEvent;
          if (e.isComposing) return;
          if (e.key === 'Escape') this.cancel(id);
          else if (e.key === 'Enter' && !e.shiftKey) this.save(id);
          else return;
          // The pill closes with Escape too, and this Escape belongs to the note.
          e.preventDefault();
          e.stopPropagation();
        },
      }),
      h(
        'div',
        { class: 'answer-note-actions' },
        h('button', { type: 'button', class: 'pill-inline-btn', onclick: () => this.save(id) }, 'Save note'),
        h('button', { type: 'button', class: 'pill-inline-btn', onclick: () => this.cancel(id) }, 'Cancel'),
      ),
    );
  }
}
