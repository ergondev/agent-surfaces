import type { SurfaceImagePolicyOptions } from '../core/contracts.js';
import { resolveSafeLinkUrl, resolveSafeMediaUrl, revealBidiControls } from './security.js';

export interface MarkdownRenderOptions {
  readonly imagePolicy?: SurfaceImagePolicyOptions | undefined;
  readonly onOpenLink?: ((href: string) => void) | undefined;
}

/**
 * Append inline markdown tokens (bold, italic, inline code, links, images) safely using DOM APIs.
 * Never uses `innerHTML`. Unsafe links and disallowed external images render as plain safe text.
 */
function appendInline(
  doc: Document,
  parent: HTMLElement,
  text: string,
  options: MarkdownRenderOptions,
): void {
  const pattern = /(`[^`]+`)|(!\[([^\]]*)\]\(([^)\s]+)\))|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*]+)\*\*)|(\*([^*]+)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(doc.createTextNode(text.slice(lastIndex, match.index)));
    }

    if (match[1]) {
      const code = doc.createElement('code');
      code.className = 'as-md-inline-code';
      code.setAttribute('dir', 'ltr');
      code.textContent = revealBidiControls(match[1].slice(1, -1));
      parent.appendChild(code);
    } else if (match[2]) {
      const alt = match[3] ?? '';
      const rawUrl = match[4] ?? '';
      const safeUrl = resolveSafeMediaUrl(rawUrl, options.imagePolicy);
      if (safeUrl) {
        const img = doc.createElement('img');
        img.className = 'as-image-el';
        img.setAttribute('src', safeUrl);
        img.setAttribute('alt', alt);
        img.setAttribute('loading', 'lazy');
        img.setAttribute('referrerpolicy', 'no-referrer');
        parent.appendChild(img);
      } else {
        const blocked = doc.createElement('span');
        blocked.className = 'as-media-blocked';
        blocked.textContent = alt ? `[Image blocked: ${alt}]` : '[Image blocked]';
        parent.appendChild(blocked);
      }
    } else if (match[5]) {
      const label = match[6] ?? '';
      const rawHref = match[7] ?? '';
      const safeHref = resolveSafeLinkUrl(rawHref);
      if (safeHref) {
        const a = doc.createElement('a');
        a.className = 'as-link';
        a.setAttribute('href', safeHref);
        a.setAttribute('rel', 'noopener noreferrer');
        a.textContent = label;
        if (options.onOpenLink) {
          a.addEventListener('click', (ev) => {
            ev.preventDefault();
            options.onOpenLink?.(safeHref);
          });
        }
        parent.appendChild(a);
      } else {
        const span = doc.createElement('span');
        span.className = 'as-link-blocked';
        span.textContent = label;
        parent.appendChild(span);
      }
    } else if (match[8]) {
      const strong = doc.createElement('strong');
      strong.textContent = match[9] ?? '';
      parent.appendChild(strong);
    } else if (match[10]) {
      const em = doc.createElement('em');
      em.textContent = match[11] ?? '';
      parent.appendChild(em);
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(lastIndex)));
  }
}

/**
 * Render safe Markdown blocks into `container` using pure DOM APIs (zero `innerHTML`).
 */
export function renderSafeMarkdown(
  doc: Document,
  container: HTMLElement,
  source: string,
  options: MarkdownRenderOptions,
): void {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (line.trim() === '') {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^```([a-zA-Z0-9_-]*)/);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      if (i < lines.length) {
        i++;
      }
      const pre = doc.createElement('pre');
      pre.className = 'as-code-pre';
      pre.setAttribute('dir', 'ltr');
      const code = doc.createElement('code');
      code.className = 'as-code-content';
      if (lang) {
        code.setAttribute('data-language', lang);
      }
      code.textContent = revealBidiControls(codeLines.join('\n'));
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(4, Math.max(2, (headingMatch[1] ?? '').length));
      const h = doc.createElement(`h${level}`);
      h.className = `as-text as-text-heading`;
      h.setAttribute('dir', 'auto');
      appendInline(doc, h, headingMatch[2] ?? '', options);
      container.appendChild(h);
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      const bq = doc.createElement('blockquote');
      bq.className = 'as-md-quote';
      bq.setAttribute('dir', 'auto');
      const qLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('> ')) {
        qLines.push((lines[i] ?? '').slice(2));
        i++;
      }
      appendInline(doc, bq, qLines.join(' '), options);
      container.appendChild(bq);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const ul = doc.createElement('ul');
      ul.className = 'as-md-list';
      while (i < lines.length && /^[-*]\s+/.test(lines[i] ?? '')) {
        const li = doc.createElement('li');
        li.setAttribute('dir', 'auto');
        appendInline(doc, li, (lines[i] ?? '').replace(/^[-*]\s+/, ''), options);
        ul.appendChild(li);
        i++;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const ol = doc.createElement('ol');
      ol.className = 'as-md-list';
      while (i < lines.length && /^\d+\.\s+/.test(lines[i] ?? '')) {
        const li = doc.createElement('li');
        li.setAttribute('dir', 'auto');
        appendInline(doc, li, (lines[i] ?? '').replace(/^\d+\.\s+/, ''), options);
        ol.appendChild(li);
        i++;
      }
      container.appendChild(ol);
      continue;
    }

    // Paragraph
    const pLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !(lines[i] ?? '').startsWith('```') &&
      !/^#{1,4}\s+/.test(lines[i] ?? '') &&
      !(lines[i] ?? '').startsWith('> ') &&
      !/^[-*]\s+/.test(lines[i] ?? '') &&
      !/^\d+\.\s+/.test(lines[i] ?? '')
    ) {
      pLines.push(lines[i] ?? '');
      i++;
    }
    const p = doc.createElement('p');
    p.className = 'as-text as-text-body';
    p.setAttribute('dir', 'auto');
    appendInline(doc, p, pLines.join(' '), options);
    container.appendChild(p);
  }
}
