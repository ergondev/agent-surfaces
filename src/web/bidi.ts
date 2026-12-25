/** Texts of different authors in one line. No text changes the direction of the words beside it. */

export type TextDirection = 'ltr' | 'rtl';

const FIRST_STRONG_ISOLATE = '\u2068';
const POP_ISOLATE = '\u2069';
const LTR_MARK = '\u200e';
const RTL_MARK = '\u200f';

/** A letter, or a hidden mark that has the direction of a letter. */
const STRONG_RE = /[\p{L}\u061c\u200e\u200f]/u;
/** The blocks of Unicode with the scripts that a person reads from right to left, and their mark. */
const RTL_RE = /[\u0590-\u08ff\u200f\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const ALL_RTL_RE = new RegExp(RTL_RE.source, 'gu');
const CONTROL_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** These end a line for the direction of a text, and every isolate with it. */
const LINE_END_RE = /[\n\r\u001c-\u001e\u0085\u2029]+/g;

/** `{name}` in a message. */
const ARGUMENT_RE = /\{([a-zA-Z0-9_.-]+)\}/g;
const ONLY_ARGUMENT_RE = /^\s*\{[a-zA-Z0-9_.-]+\}\s*$/;
/** An argument with a type, for example `{n, plural, one {# file} other {# files}}`. */
const TYPED_ARGUMENT_RE = /\{\s*[a-zA-Z0-9_.-]+\s*,/;

/** The first letter decides, as in a browser. Null for a text without a letter. */
export function findTextDirection(text: string): TextDirection | null {
  const letter = STRONG_RE.exec(text)?.[0];
  return letter ? (RTL_RE.test(letter) ? 'rtl' : 'ltr') : null;
}

const hasOtherDirection = (text: string, around: TextDirection): boolean =>
  around === 'ltr' ? RTL_RE.test(text) : STRONG_RE.test(text.replace(ALL_RTL_RE, ''));

/**
 * Prepare a text from the data for a line with the direction `around`.
 *
 * A letter of the other direction or a hidden direction character would move the words beside it. So
 * such a text goes between two isolate marks. The text can hold isolate marks too: each one that it
 * opens ends inside, and it cannot end the one around it. Any other text stays as it is.
 */
export function isolateText(text: string, around: TextDirection): string {
  if (!CONTROL_RE.test(text) && !hasOtherDirection(text, around)) {
    return text;
  }
  let open = 0;
  let inner = '';
  for (const ch of text.replace(LINE_END_RE, ' ')) {
    if (ch === POP_ISOLATE) {
      if (open === 0) continue;
      open -= 1;
    } else if (ch >= '\u2066' && ch <= FIRST_STRONG_ISOLATE) {
      open += 1;
    }
    inner += ch;
  }
  return FIRST_STRONG_ISOLATE + inner + POP_ISOLATE.repeat(open + 1);
}

/** The marks that `isolateText` and `fillSentence` add, or leave out of a text that holds them. */
const ADDED_MARK_RE = /[\u200e\u200f\u2068\u2069]/;
const LINE_END_CHAR_RE = /[\n\r\u001c-\u001e\u0085\u2029]/;
/** A hidden character that `revealBidiControls` made visible. */
const SHOWN_CONTROL_RE = /\[U\+([0-9A-F]{4})\]/y;

/**
 * The part of `plain` that the person sees between two places of `drawn`. Both are the same text, but
 * the drawn one has the marks of this file, or its hidden characters are visible.
 */
export function findPlainRange(
  drawn: string,
  plain: string,
  start: number,
  end: number,
): { readonly start: number; readonly end: number } {
  let at = 0;
  let from = 0;
  for (let i = 0; i < end; ) {
    if (i <= start) from = at;
    const char = drawn[i]!;
    const next = plain[at];
    SHOWN_CONTROL_RE.lastIndex = i;
    const shown = SHOWN_CONTROL_RE.exec(drawn);
    if (char === next) {
      at += 1;
      i += 1;
    } else if (shown && next === String.fromCharCode(Number.parseInt(shown[1]!, 16))) {
      at += 1;
      i += shown[0].length;
    } else if (ADDED_MARK_RE.test(char)) {
      i += 1;
    } else if (next === POP_ISOLATE) {
      at += 1;
    } else if (shown) {
      i += shown[0].length; // An equal mark, which the renderer added before it, has its place already.
    } else if (char === ' ' && next !== undefined && LINE_END_CHAR_RE.test(next)) {
      while (at < plain.length && LINE_END_CHAR_RE.test(plain[at]!)) at += 1;
      i += 1;
    } else {
      at += 1;
      i += 1;
    }
  }
  if (start >= end) from = at;
  return { start: Math.min(from, plain.length), end: Math.min(at, plain.length) };
}

export const hasTypedArgument = (template: string): boolean => TYPED_ARGUMENT_RE.test(template);

/** The place of the first character of a part of a text, and the place after its last one. */
export type TextRange = readonly [start: number, end: number];

/**
 * Put the values in a message. `read` gives undefined for a value that is not there. `ranges` gets
 * the place of each value in the result.
 */
export function fillMessage(
  template: string,
  read: (name: string) => string | undefined,
  ranges?: TextRange[],
): string {
  let added = 0;
  return template.replace(ARGUMENT_RE, (match, name: string, at: number) => {
    const value = read(name);
    if (value === undefined) {
      return match;
    }
    ranges?.push([at + added, at + added + value.length]);
    added += value.length - match.length;
    return value;
  });
}

/**
 * Put the values in a message that a person reads. The words of the message decide its direction,
 * and `page` does when it has no words.
 */
export function fillSentence(
  template: string,
  read: (name: string) => string | undefined,
  page: () => TextDirection,
): string {
  if (ONLY_ARGUMENT_RE.test(template)) {
    return fillMessage(template, read); // There is no word beside the value.
  }
  const around = findTextDirection(fillMessage(template, () => ' ')) ?? page();
  const text = fillMessage(template, (name) => {
    const value = read(name);
    return value === undefined ? undefined : isolateText(value, around);
  });
  // `dir="auto"` takes the first letter, also when this letter is in an isolate.
  const found = findTextDirection(text);
  return found === null || found === around ? text : (around === 'ltr' ? LTR_MARK : RTL_MARK) + text;
}
