import { revealBidiControls } from './security.js';

type DiffKind = 'added' | 'removed' | 'header' | 'same';

interface DiffLine {
  readonly kind: DiffKind;
  readonly text: string;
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
    const el = doc.createElement('span');
    el.className = 'as-diff-line';
    el.setAttribute('data-as-diff', line.kind);
    el.setAttribute('data-as-diff-signature', signature);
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

/** `@@ -4,7 +4,9 @@`: the hunk holds 7 lines of the old file and 9 lines of the new one. */
const HUNK_RE = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

function parseDiff(source: string): DiffLine[] {
  // The lines of the old and of the new file that are still to come in this hunk.
  let oldLines = 0;
  let newLines = 0;
  const readKind = (raw: string): DiffKind => {
    if (raw.startsWith('@@')) {
      const counts = HUNK_RE.exec(raw);
      // A header with no counts does not tell where the hunk ends.
      oldLines = counts ? Number(counts[1] ?? 1) : Infinity;
      newLines = counts ? Number(counts[2] ?? 1) : Infinity;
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
    .map((raw): DiffLine => ({ kind: readKind(raw), text: revealBidiControls(raw), changed: null }));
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
