// A small, safe Markdown subset. It makes DOM nodes only, so a text can never add HTML.
import { isSafeSurfaceUrl } from '../../../src/core/index.js';
import { h, type Child } from '../dom.js';

/** The address of a page can carry any text, so a link in an example opens an example address and nothing else. */
export const mayOpen = (href: string): boolean => isSafeSurfaceUrl(href) && /^https:\/\/([a-z0-9-]+\.)*example\.com([/?#]|$)/i.test(href);

/** No part can run over the start of the next one, so the time grows with the length of the text and never faster. */
export const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^[\]]+)\]\(([^()[\]\s]+)\)/g;

export function inline(text: string): Child[] {
  const out: Child[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    out.push(text.slice(at, match.index));
    const [all, code, strong, em, label, href] = match;
    if (code !== undefined) out.push(h('code', null, code));
    else if (strong !== undefined) out.push(h('strong', null, strong));
    else if (em !== undefined) out.push(h('em', null, em));
    else if (label !== undefined && href !== undefined)
      out.push(mayOpen(href) ? h('a', { class: 'as-link', href, target: '_blank', rel: 'noopener noreferrer' }, label) : label);
    at = match.index + all.length;
  }
  out.push(text.slice(at));
  return out;
}

const TABLE_SEP = /^\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/;
const TASK_ITEM = /^[-*] \[([ xX])\]\s+(.*)$/;
const MAX_TABLE_COLS = 32;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_CELLS = 2_000;

function splitTableRow(line: string, limit = MAX_TABLE_COLS): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed
    .split('|')
    .slice(0, limit)
    .map((cell) => cell.trim());
}

export function markdown(text: string): Child[] {
  const lines = text.split('\n'),
    out: Child[] = [];
  let remainingTableCells = MAX_TABLE_CELLS;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] ?? '';
    const take = (test: RegExp): string[] => {
      const part: string[] = [];
      while (i < lines.length && test.test(lines[i] ?? '')) part.push((lines[i++] ?? '').replace(test, ''));
      return part;
    };
    if (line.startsWith('```')) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]?.startsWith('```'); i++) body.push(lines[i] ?? '');
      i++;
      out.push(h('pre', { tabindex: 0 }, h('code', null, body.join('\n'))));
    } else if (/^#{1,3} /.test(line)) {
      const level = line.indexOf(' ');
      out.push(h(`h${level + 1}`, null, inline(line.slice(level + 1))));
      i++;
    } else if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1] ?? '')) {
      const header = splitTableRow(line, MAX_TABLE_COLS);
      const alignments = splitTableRow(lines[i + 1] ?? '', header.length).map((sep) =>
        sep.startsWith(':') && sep.endsWith(':') ? 'center' : sep.endsWith(':') ? 'end' : 'start',
      );
      i += 2;
      const bodyRows: string[][] = [];
      if (remainingTableCells < header.length) {
        while (i < lines.length && (lines[i] ?? '').trim().length > 0 && (lines[i] ?? '').includes('|')) i++;
        out.push(h('p', { class: 'as-caption' }, 'Table omitted (message cell limit reached).'));
        continue;
      }
      remainingTableCells -= header.length;
      const maxRowsForCols = Math.min(MAX_TABLE_ROWS, Math.floor(remainingTableCells / Math.max(1, header.length)));
      while (i < lines.length && (lines[i] ?? '').trim().length > 0 && (lines[i] ?? '').includes('|')) {
        const rawLine = lines[i++] ?? '';
        if (bodyRows.length < maxRowsForCols) {
          bodyRows.push(splitTableRow(rawLine, header.length));
        }
      }
      remainingTableCells -= bodyRows.length * header.length;
      out.push(
        h(
          'div',
          { class: 'md-table-wrap', role: 'region', tabindex: 0 },
          h(
            'table',
            { class: 'md-table' },
            h(
              'thead',
              null,
              h('tr', null, header.map((cell, idx) => h('th', { scope: 'col', 'data-align': alignments[idx] ?? 'start' }, inline(cell)))),
            ),
            h(
              'tbody',
              null,
              bodyRows.map((cells) =>
                h('tr', null, header.map((_col, idx) => h('td', { 'data-align': alignments[idx] ?? 'start' }, inline(cells[idx] ?? '')))),
              ),
            ),
          ),
        ),
      );
    } else if (TASK_ITEM.test(line)) {
      const items: Child[] = [];
      while (i < lines.length) {
        const match = TASK_ITEM.exec(lines[i] ?? '');
        if (!match) break;
        i++;
        const checked = match[1]?.toLowerCase() === 'x';
        items.push(
          h(
            'li',
            { class: 'md-task-item', 'data-checked': checked },
            h('input', { type: 'checkbox', checked, disabled: true, 'aria-label': checked ? 'Done' : 'Pending' }),
            h('span', null, inline(match[2] ?? '')),
          ),
        );
      }
      out.push(h('ul', { class: 'md-task-list' }, items));
    } else if (/^[-*] /.test(line)) {
      out.push(h('ul', null, take(/^[-*] /).map((item) => h('li', null, inline(item)))));
    } else if (/^\d+\. /.test(line)) {
      out.push(h('ol', null, take(/^\d+\. /).map((item) => h('li', null, inline(item)))));
    } else if (/^> ?/.test(line)) {
      out.push(h('blockquote', null, inline(take(/^> ?/).join(' '))));
    } else if (line.trim() === '') {
      i++;
    } else {
      const body = [line];
      for (
        i++;
        i < lines.length &&
        lines[i]?.trim() &&
        !/^(#{1,3} |[-*] |\d+\. |> ?|```)/.test(lines[i] ?? '') &&
        !((lines[i] ?? '').includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1] ?? ''));
        i++
      )
        body.push(lines[i] ?? '');
      out.push(h('p', null, inline(body.join(' '))));
    }
  }
  return out;
}
