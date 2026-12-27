import { revealBidiControls } from './security.js';

export type DiffKind = 'added' | 'removed' | 'header' | 'same';

export interface DiffLine {
  readonly kind: DiffKind;
  readonly text: string;
  /** The number of the line in the old file and in the new one. Null when the diff does not tell it. */
  readonly oldNumber: number | null;
  readonly newNumber: number | null;
  /** The changed words of the line, as an offset into `text`. */
  changed: readonly [start: number, end: number] | null;
}

const CHANGE_NAMES: Readonly<Partial<Record<DiffKind, string>>> = {
  added: 'Added line',
  removed: 'Removed line',
};

/**
 * Mark the added and the removed lines of a unified diff, and the changed words in them.
 * The text of `target` stays the exact text of the diff, so a selection copies the right thing.
 * A line that did not change keeps its element. So a long diff that streams stays fast.
 */
export function renderDiff(doc: Document, target: HTMLElement, source: string): void {
  const lines = parseDiff(source);
  lines.forEach((line, index) => {
    const text = index < lines.length - 1 ? `${line.text}\n` : line.text;
    const signature = `${line.kind}:${line.changed ? line.changed.join('-') : ''}`;
    const existing = target.childNodes[index] as HTMLElement | undefined;
    if (
      existing?.nodeType === 1 &&
      existing.getAttribute('data-as-diff-signature') === signature &&
      existing.textContent === text
    ) {
      return;
    }
    const el = createDiffLine(doc, line, text);
    el.setAttribute('data-as-diff-signature', signature);
    if (existing) {
      target.replaceChild(el, existing);
    } else {
      target.appendChild(el);
    }
  });
  while (target.childNodes.length > lines.length) {
    target.removeChild(target.lastChild!);
  }
}

/** One line of a diff with its changed words marked. `text` is the line, with its line end when another one follows. */
export function createDiffLine(doc: Document, line: DiffLine, text: string): HTMLElement {
  const el = doc.createElement('span');
  el.className = 'as-diff-line';
  el.setAttribute('data-as-diff', line.kind);
  const name = CHANGE_NAMES[line.kind];
  if (name) {
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', name);
  }
  if (line.changed) {
    const [start, end] = line.changed;
    const word = doc.createElement('mark');
    word.className = 'as-diff-word';
    word.textContent = text.slice(start, end);
    el.append(text.slice(0, start), word, text.slice(end));
  } else {
    el.textContent = text;
  }
  return el;
}

/** `@@ -4,7 +4,9 @@`: from line 4, the hunk holds 7 lines of the old file and 9 lines of the new one. */
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseDiff(source: string): DiffLine[] {
  // The lines of the old and of the new file that are still to come in this hunk.
  let oldLines = 0;
  let newLines = 0;
  // The number of the next line of each file. A header with no numbers gives none.
  let nextOld: number | null = null;
  let nextNew: number | null = null;
  const readKind = (raw: string): DiffKind => {
    if (raw.startsWith('@@')) {
      const counts = HUNK_RE.exec(raw);
      // A header with no counts does not tell where the hunk ends.
      oldLines = counts ? Number(counts[2] ?? 1) : Infinity;
      newLines = counts ? Number(counts[4] ?? 1) : Infinity;
      nextOld = counts ? Number(counts[1]) : null;
      nextNew = counts ? Number(counts[3]) : null;
      return 'header';
    }
    if (raw.startsWith('diff ') || raw.startsWith('index ')) {
      oldLines = 0;
      newLines = 0;
      return 'header';
    }
    // `---` and `+++` name the files between two hunks. Inside a hunk they are changed lines.
    const isInHunk = oldLines > 0 || newLines > 0;
    if (!isInHunk && (raw.startsWith('--- ') || raw.startsWith('+++ '))) {
      return 'header';
    }
    const kind = raw.startsWith('+') ? 'added' : raw.startsWith('-') ? 'removed' : 'same';
    // `\ No newline at end of file` is a note about the line before it.
    if (isInHunk && !raw.startsWith('\\')) {
      if (kind !== 'added') oldLines -= 1;
      if (kind !== 'removed') newLines -= 1;
    }
    return kind;
  };
  const lines = source
    .split('\n')
    .map((raw): DiffLine => {
      const isInHunk = oldLines > 0 || newLines > 0;
      const kind = readKind(raw);
      const isCounted = isInHunk && kind !== 'header' && !raw.startsWith('\\');
      const oldNumber = isCounted && kind !== 'added' ? nextOld : null;
      const newNumber = isCounted && kind !== 'removed' ? nextNew : null;
      if (oldNumber !== null) nextOld = oldNumber + 1;
      if (newNumber !== null) nextNew = newNumber + 1;
      return { kind, text: revealBidiControls(raw), oldNumber, newNumber, changed: null };
    });
  markChangedWords(lines);
  return lines;
}

/** A block of removed lines and the block of added lines after it are pairs, line by line. */
function markChangedWords(lines: readonly DiffLine[]): void {
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind !== 'removed') {
      i++;
      continue;
    }
    const removed = i;
    while (lines[i]?.kind === 'removed') i++;
    const added = i;
    while (lines[i]?.kind === 'added') i++;
    const pairs = Math.min(added - removed, i - added);
    for (let pair = 0; pair < pairs; pair++) {
      markPair(lines[removed + pair]!, lines[added + pair]!);
    }
  }
}

/** Compare whole words from both ends. What is between the equal words is the change. */
function markPair(before: DiffLine, after: DiffLine): void {
  const a = splitWords(before.text.slice(1));
  const b = splitWords(after.text.slice(1));
  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  if (head === 0 && tail === 0) {
    return; // Two different lines have no changed word.
  }
  before.changed = changedRange(a, head, tail);
  after.changed = changedRange(b, head, tail);
}

function changedRange(words: readonly string[], head: number, tail: number): readonly [number, number] | null {
  const length = (from: number, to: number) => words.slice(from, to).join('').length;
  const start = 1 + length(0, head);
  const end = start + length(head, words.length - tail);
  return end > start ? [start, end] : null;
}

function splitWords(text: string): string[] {
  return text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}
