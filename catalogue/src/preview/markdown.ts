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

export function markdown(text: string): Child[] {
  const lines = text.split('\n'),
    out: Child[] = [];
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
      for (i++; i < lines.length && lines[i]?.trim() && !/^(#{1,3} |[-*] |\d+\. |> ?|```)/.test(lines[i] ?? ''); i++) body.push(lines[i] ?? '');
      out.push(h('p', null, inline(body.join(' '))));
    }
  }
  return out;
}
