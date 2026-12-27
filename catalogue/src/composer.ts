// One composer for each place where a person writes to an agent: the thread, and the own answer in the bottom pill.
// The paperclip stands at the left end of the bar. The microphone and Send stand at its right end, all inside the box.
import { h, type Child } from './dom.js';
import { icon } from './preview/draw.js';

export interface ComposerOptions {
  /** The thread has one `main` field. A page can hold more fields, and each of them has another name. */
  readonly name: string;
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly rows?: number;
  /** The names of the attached files. */
  readonly files: readonly string[];
  readonly setFiles: (files: readonly string[]) => void;
  readonly input?: (text: string) => void;
  readonly send: () => void;
  readonly sendLabel?: string;
  /** This key belongs to somebody else, for example to an approval. */
  readonly leaves?: (event: KeyboardEvent, text: string) => boolean;
  readonly voice?: { readonly on: boolean; readonly label: string; readonly key: string; readonly press: () => void } | null;
  /** Between the paperclip and the microphone. */
  readonly extra?: Child;
}

/** Opens the file dialog of the browser. The page keeps only the names. */
export function pickFiles(add: (names: readonly string[]) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.onchange = () => {
    const names = [...(input.files ?? [])].map((file) => file.name);
    if (names.length > 0) add(names);
  };
  input.click();
}

const isReady = (text: string, files: readonly string[]): boolean => text.trim() !== '' || files.length > 0;

/** The text of a message with the names of its files. */
export const withFiles = (text: string, files: readonly string[]): string => [text.trim(), files.length > 0 ? `Attached: ${files.join(', ')}` : ''].filter(Boolean).join('\n\n');

/** A field grows with its text up to its highest size, and then it scrolls. Some browsers cannot do that with CSS alone. */
export function fitFields(root: ParentNode): void {
  if (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content')) return;
  for (const field of root.querySelectorAll<HTMLTextAreaElement>('.composer textarea, .answer-note textarea')) {
    const at = field.scrollTop;
    field.style.height = 'auto';
    if (field.scrollHeight > 0) field.style.height = `${field.scrollHeight}px`;
    field.scrollTop = at;
  }
}

const tool = (key: string, label: string, glyph: string, press: () => void, pressed?: boolean): HTMLElement =>
  h('button', { type: 'button', class: 'composer-icon', 'data-k': key, title: label, 'aria-label': label, 'aria-pressed': pressed, onclick: press }, icon(glyph));

/** Keep the native keyboard and touch picker. Both parts of the choice remain visible when closed. */
export function modelSelector(value: string, choose: (value: string) => void): HTMLElement {
  return h(
    'label',
    { class: 'model-picker', 'data-k': 'model', title: value },
    icon('agent'),
    h(
      'select',
      { 'aria-label': 'Model and effort', value, onchange: (event: Event) => choose((event.currentTarget as HTMLSelectElement).value) },
      ['Core', 'Swift', 'Pro'].map((model) =>
        h('optgroup', { label: model }, ['Low', 'Medium', 'High'].map((effort) => h('option', null, `${model} · ${effort}`))),
      ),
    ),
    icon('chevron-down'),
  );
}

export function composer({ name, label, placeholder, value, rows = 1, files, setFiles, input, send, sendLabel = 'Send', leaves, voice, extra }: ComposerOptions): HTMLElement {
  return h(
    'form',
    {
      class: 'composer',
      'data-k': `composer-${name}`,
      'data-composer': name,
      onsubmit: (event: Event) => {
        event.preventDefault();
        send();
      },
    },
    files.length > 0
      ? h(
          'ul',
          { class: 'composer-files', 'data-k': 'files', 'aria-label': 'Attached files' },
          files.map((file, i) =>
            h(
              'li',
              { 'data-k': `${i}-${file}` },
              icon('file'),
              h('span', { title: file }, file),
              h('button', { type: 'button', class: 'mini', title: `Remove ${file}`, 'aria-label': `Remove ${file}`, onclick: () => setFiles(files.filter((_, at) => at !== i)) }, icon('close')),
            ),
          ),
        )
      : null,
    h(
      'div',
      { class: 'composer-line', 'data-k': 'line' },
      h('textarea', {
        rows,
        value,
        'aria-label': label,
        placeholder,
        oninput: (event: Event) => {
          const field = event.target as HTMLTextAreaElement,
            form = field.closest('form');
          form?.querySelector('.send')?.classList.toggle('is-ready', isReady(field.value, files));
          if (form) fitFields(form);
          input?.(field.value);
        },
        onkeydown: (event: Event) => {
          const e = event as KeyboardEvent;
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing || leaves?.(e, (e.target as HTMLTextAreaElement).value)) return;
          e.preventDefault();
          send();
        },
      }),
    ),
    h(
      'div',
      { class: 'composer-bar', 'data-k': 'bar' },
      tool('attach', 'Attach files', 'attach', () => pickFiles((names) => setFiles([...files, ...names]))),
      h('span', { class: 'composer-grow' }),
      extra,
      voice ? tool(voice.key, voice.label, 'microphone', voice.press, voice.on) : null,
      h('button', { type: 'submit', class: `send${isReady(value, files) ? ' is-ready' : ''}`, 'data-k': 'send', title: sendLabel, 'aria-label': sendLabel }, icon('arrow-up')),
    ),
  );
}
