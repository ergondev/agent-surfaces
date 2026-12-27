/** The colours of a terminal, as a closed list of roles. A theme gives each role an ink that a person can read. */
import { revealBidiControls } from './security.js';

export type AnsiInk = 'danger' | 'success' | 'warning' | 'info' | 'progress' | 'muted';

export interface AnsiPart {
  readonly text: string;
  readonly ink: AnsiInk | null;
  readonly strong: boolean;
}

/** Red, green, yellow, blue, magenta and cyan. Black and white follow the text of the theme. */
const INKS: readonly (AnsiInk | null)[] = [null, 'danger', 'success', 'warning', 'info', 'progress', 'info', null];

// Colours, any other control sequence, a title or a link of the terminal, and a single escape.
const ESCAPE_RE = /\u001b\[([0-9;:]*)m|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[ -/]*[0-~]?/g;
/** Control characters that have no picture. A tab and a line end stay. */
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

const cleanText = (text: string): string => revealBidiControls(text.replace(/\r\n/g, '\n').replace(CONTROL_RE, ''));

/** The parts of a terminal text. No part holds an escape sequence. */
export function parseAnsi(source: string): AnsiPart[] {
  const parts: AnsiPart[] = [];
  let ink: AnsiInk | null = null;
  let strong = false;
  const add = (raw: string): void => {
    const text = cleanText(raw);
    if (text) parts.push({ text, ink, strong });
  };
  let at = 0;
  for (const match of source.matchAll(ESCAPE_RE)) {
    add(source.slice(at, match.index));
    at = match.index + match[0].length;
    if (match[1] === undefined) continue;
    const codes = match[1].split(/[;:]/).map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 0) {
        ink = null;
        strong = false;
      } else if (code === 1) strong = true;
      else if (code === 2 || code === 90) ink = 'muted';
      else if (code === 22) strong = false;
      else if (code === 39) ink = null;
      else if (code >= 30 && code <= 37) ink = INKS[code - 30]!;
      else if (code >= 91 && code <= 97) ink = INKS[code - 90]!;
      // A colour from a palette of the terminal. No role has the same meaning, so its values are left out.
      else if (code === 38 || code === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
    }
  }
  add(source.slice(at));
  return parts;
}

export const stripAnsi = (source: string): string => parseAnsi(source).map(({ text }) => text).join('');
