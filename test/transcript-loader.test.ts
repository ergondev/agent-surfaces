// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deliver, emptyThread } from '../catalogue/src/delivery.js';
import { h, render } from '../catalogue/src/dom.js';
import { DEFAULT_LOOK } from '../catalogue/src/looks.js';
import type { Ctx } from '../catalogue/src/page.js';
import { transcriptPage } from '../catalogue/src/pages/messages.js';
import { ThreadSurfaces } from '../catalogue/src/parts.js';
import { resolveDocument } from '../catalogue/src/preview/live.js';
import { markdown } from '../catalogue/src/preview/markdown.js';
import { NO_TWEAKS } from '../catalogue/src/theme.js';
import { ThreadWindow } from '../catalogue/src/thread.js';
import type { View } from '../catalogue/src/view.js';
import {
  MAX_JSONL_LINES,
  MAX_TRANSCRIPT_BYTES,
  isValidSurfaceDoc,
  parseTranscript,
  sanitizeTranscriptText,
  sanitizeTranscriptUrl,
  validateFixtureIndex,
} from '../catalogue/src/transcript-loader.js';

const FIXTURES_DIR = resolve(process.cwd(), 'catalogue/public/fixtures');

function mount(children: ReturnType<typeof markdown>): HTMLElement {
  return h('div', null, children);
}

describe('transcript-loader', () => {
  it('validates and loads every bundled fixture with zero SurfaceDoc diagnostics', () => {
    const indexRaw: unknown = JSON.parse(readFileSync(resolve(FIXTURES_DIR, 'index.json'), 'utf8'));
    const entries = validateFixtureIndex(indexRaw);
    expect(entries.length).toBeGreaterThanOrEqual(5);

    for (const entry of entries) {
      const text = readFileSync(resolve(FIXTURES_DIR, entry.file), 'utf8');
      const result = parseTranscript(text, { id: entry.id, title: entry.title });
      expect(result.ok, `${entry.file} should parse`).toBe(true);
      if (!result.ok) continue;
      expect(result.fixture.format).toBe('fixture-json');
      expect(result.fixture.events.length).toBeGreaterThan(0);

      for (const [partId, doc] of Object.entries(result.fixture.parts)) {
        expect(isValidSurfaceDoc(doc), `${entry.file}:${partId}`).toBe(true);
        const resolved = resolveDocument(doc, {});
        expect(resolved.diagnostics, `${entry.file}:${partId} diagnostics`).toEqual([]);
        expect(resolved.tree).not.toBeNull();
      }
    }
  });

  it('rejects private/internal patterns in bundled fixtures', () => {
    const indexRaw: unknown = JSON.parse(readFileSync(resolve(FIXTURES_DIR, 'index.json'), 'utf8'));
    const entries = validateFixtureIndex(indexRaw);
    for (const entry of entries) {
      const text = readFileSync(resolve(FIXTURES_DIR, entry.file), 'utf8');
      expect(text).not.toMatch(/dynacom\.dev|t3-thread:\/\/|\bmo-[a-z0-9]{6}\b|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,}/i);
    }
  });

  it('parses Claude Code JSONL with text, tool_use, tool_result, and cost-state', () => {
    const jsonl = [
      JSON.stringify({ type: 'user', message: { content: 'Run the unit tests.' } }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Running **vitest** now.' },
            { type: 'tool_use', name: 'bash', input: { command: 'pnpm test' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_result', content: '412 passed', is_error: false }],
        },
      }),
      JSON.stringify({
        type: 'cost-state',
        totalCostUSD: 0.42,
        totalAPIDuration: 12000,
        totalToolDuration: 3500,
        modelUsage: {
          modelA: { inputTokens: 1200, cacheReadInputTokens: 4800, outputTokens: 320 },
        },
      }),
    ].join('\n');

    const parsed = parseTranscript(jsonl, { id: 'cc-test', title: 'Claude session' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.fixture.format).toBe('claude-jsonl');
    expect(Object.keys(parsed.fixture.parts).length).toBeGreaterThanOrEqual(2);
    expect(parsed.fixture.events.some((e) => e.type === 'place' && e.text === 'Run the unit tests.')).toBe(true);
    expect(parsed.fixture.events.some((e) => e.type === 'say' && e.raw?.includes('vitest'))).toBe(true);
    for (const doc of Object.values(parsed.fixture.parts)) {
      expect(resolveDocument(doc, {}).diagnostics).toEqual([]);
    }
  });

  it('parses generic JSONL and Antigravity ACP event logs', () => {
    const jsonl = [
      JSON.stringify({ role: 'user', text: 'Inspect status' }),
      JSON.stringify({ role: 'assistant', text: 'Checking.', tool_calls: [{ name: 'read_file', args: { path: 'README.md' } }] }),
      JSON.stringify({ kind: 'stream_chunk', seq: 1, ms: 42, t: 'ok' }),
      JSON.stringify({ kind: 'stream_done', seq: 2, ms: 85, t: 'ok' }),
    ].join('\n');

    const parsed = parseTranscript(jsonl);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.fixture.format).toBe('generic-jsonl');
    expect(Object.keys(parsed.fixture.parts)).toEqual(['tools-1', 'acp-2']);
  });

  it('enforces size bounds and returns friendly errors for malformed input', () => {
    expect(parseTranscript('').ok).toBe(false);
    expect(parseTranscript('not json').ok).toBe(false);
    expect(parseTranscript('[1,2,3]').ok).toBe(false);
    expect(parseTranscript('x'.repeat(MAX_TRANSCRIPT_BYTES + 10)).ok).toBe(false);
    expect(parseTranscript(Array.from({ length: MAX_JSONL_LINES + 1 }, () => '{"role":"user","text":"hi"}').join('\n')).ok).toBe(false);

    const unknownPart = parseTranscript(
      JSON.stringify({
        events: [{ type: 'part', part: 'does-not-exist' }],
        parts: {},
      }),
    );
    expect(unknownPart.ok).toBe(false);

    const badDoc = parseTranscript(
      JSON.stringify({
        events: [{ type: 'part', part: 'bad' }],
        parts: { bad: { schema: 'wrong.v0', id: 'bad', root: 'r', nodes: {} } },
      }),
    );
    expect(badDoc.ok).toBe(false);

    const unresolvableDoc = parseTranscript(
      JSON.stringify({
        events: [{ type: 'part', part: 'bad' }],
        parts: {
          bad: {
            schema: 'agent-surfaces.surface.v1',
            id: 'bad',
            root: 'r',
            nodes: { r: { type: 'unknown_primitive', props: {} } },
          },
        },
      }),
    );
    expect(unresolvableDoc.ok).toBe(false);
  });

  it('redacts accidental secrets and allowlists only safe https URLs', () => {
    const clean = sanitizeTranscriptText(
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456\nkey=sk-1234567890abcdef1234\nurl=https://example.com/a?token=supersecret123',
    );
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('sk-1234567890abcdef1234');
    expect(clean).not.toContain('supersecret123');
    expect(clean).toContain('[REDACTED]');

    expect(sanitizeTranscriptUrl('https://example.com/docs')).toBe('https://example.com/docs');
    expect(sanitizeTranscriptUrl('http://example.com/docs')).toBeNull();
    expect(sanitizeTranscriptUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeTranscriptUrl('https://user:pass@example.com/')).toBeNull();
  });

  it('rejects path traversal entries in fixture index', () => {
    const entries = validateFixtureIndex({
      fixtures: [
        { id: 'ok', title: 'Valid', summary: 'Fine', file: 'valid.fixture.json' },
        { id: 'bad', title: 'Bad', summary: 'Traversal', file: '../secret.json' },
      ],
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe('ok');
  });
});

describe('markdown GFM tables and task lists', () => {
  it('renders GFM tables with column alignments and safe text nodes', () => {
    const el = mount(
      markdown(
        [
          '| Metric | Value | Status |',
          '|---|:---:|---:|',
          '| p50 | **191 ms** | <script>alert(1)</script> |',
        ].join('\n'),
      ),
    );
    const table = el.querySelector('table.md-table');
    expect(table).not.toBeNull();
    expect(el.querySelectorAll('th')).toHaveLength(3);
    expect(el.querySelector('th:nth-child(2)')?.getAttribute('data-align')).toBe('center');
    expect(el.querySelector('th:nth-child(3)')?.getAttribute('data-align')).toBe('end');
    expect(el.querySelector('td strong')?.textContent).toBe('191 ms');
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('td:nth-child(3)')?.textContent).toBe('<script>alert(1)</script>');
  });

  it('renders GFM task lists as disabled checkboxes without injecting HTML', () => {
    const el = mount(
      markdown(
        [
          '- [x] Read blueprint',
          '- [ ] Verify build <img src=x onerror=alert(1)>',
        ].join('\n'),
      ),
    );
    const boxes = [...el.querySelectorAll<HTMLInputElement>('ul.md-task-list input[type="checkbox"]')];
    expect(boxes).toHaveLength(2);
    expect(boxes[0]?.checked).toBe(true);
    expect(boxes[0]?.disabled).toBe(true);
    expect(boxes[1]?.checked).toBe(false);
    expect(el.querySelector('img')).toBeNull();
  });

  it('bounds GFM table columns and cells to prevent quadratic DOM blowup', () => {
    const cols = 120;
    const rows = 150;
    const header = `| ${Array.from({ length: cols }, (_, i) => `C${i}`).join(' | ')} |`;
    const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
    const body = Array.from({ length: rows }, () => `| ${Array.from({ length: cols }, () => 'x').join(' | ')} |`).join('\n');
    const el = mount(markdown(`${header}\n${sep}\n${body}`));
    const thCount = el.querySelectorAll('th').length;
    const tdCount = el.querySelectorAll('td').length;
    expect(thCount).toBeLessThanOrEqual(32);
    expect(thCount + tdCount).toBeLessThanOrEqual(2_000);
    expect(tdCount).toBeGreaterThan(0);
  });

  it('bounds total table cells across multiple tables in a single message', () => {
    const tableBlock = [
      `| ${Array.from({ length: 16 }, (_, i) => `H${i}`).join(' | ')} |`,
      `| ${Array.from({ length: 16 }, () => '---').join(' | ')} |`,
      ...Array.from({ length: 20 }, () => `| ${Array.from({ length: 16 }, () => 'v').join(' | ')} |`),
    ].join('\n');
    const twentyTables = Array.from({ length: 20 }, () => tableBlock).join('\n\n');
    const el = mount(markdown(twentyTables));
    const totalCells = el.querySelectorAll('th, td').length;
    expect(totalCells).toBeLessThanOrEqual(2_000);
    expect(totalCells).toBeGreaterThan(0);
    expect(el.textContent).toContain('Table omitted (message cell limit reached).');
  });
});

describe('ThreadSurfaces dynamic parts & Raw / Rich / Split switching', () => {
  it('renders dynamic SurfaceDoc parts and switches between rich, raw, and split DOM modes', () => {
    const fixtureText = readFileSync(resolve(FIXTURES_DIR, 'release-timeline.fixture.json'), 'utf8');
    const parsed = parseTranscript(fixtureText);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const surfaces = new ThreadSurfaces('test', { changed: () => {}, compose: () => {} });
    for (const [id, doc] of Object.entries(parsed.fixture.parts)) {
      surfaces.registerDynamicPart(id, doc);
    }

    const thread = parsed.fixture.events.reduce(deliver, emptyThread(0));
    const root = document.createElement('div');
    document.body.append(root);
    const win = new ThreadWindow(
      root,
      { act: () => {}, send: () => {}, way: () => 'queue', setWay: () => {} },
      { title: () => parsed.fixture.title, part: (name) => surfaces.part(name), mode: 'rich' },
    );

    try {
      win.update(thread, null);
      expect(root.dataset['mode']).toBe('rich');
      expect(root.querySelector('.part .as-card')).not.toBeNull();
      expect(root.querySelector('.raw-block')).toBeNull();
      expect(root.querySelector('.split-view')).toBeNull();

      win.setMode('raw');
      expect(root.dataset['mode']).toBe('raw');
      expect(root.querySelector('.raw-block')?.textContent).toContain('PR #42');
      expect(root.querySelector('.split-view')).toBeNull();

      win.setMode('split');
      expect(root.dataset['mode']).toBe('split');
      expect(root.querySelector('.split-view .split-raw .raw-block')).not.toBeNull();
      expect(root.querySelector('.split-view .split-rich .as-card')).not.toBeNull();

      surfaces.clearDynamicParts();
      win.setMode('rich');
      expect(root.querySelector('.split-view')).toBeNull();
    } finally {
      win.stop();
      root.remove();
    }
  });

  it('redraws dynamic SurfaceDoc parts on interactive disclosure clicks (error-diagnostics)', () => {
    const fixtureText = readFileSync(resolve(FIXTURES_DIR, 'error-diagnostics.fixture.json'), 'utf8');
    const parsed = parseTranscript(fixtureText);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    let win: ThreadWindow | null = null;
    const surfaces = new ThreadSurfaces('test-interactive', {
      changed: (part) => win?.refresh(part),
      compose: () => {},
    });
    for (const [id, doc] of Object.entries(parsed.fixture.parts)) {
      surfaces.registerDynamicPart(id, doc);
    }

    const thread = parsed.fixture.events.reduce(deliver, emptyThread(0));
    const root = document.createElement('div');
    document.body.append(root);
    win = new ThreadWindow(
      root,
      { act: () => {}, send: () => {}, way: () => 'queue', setWay: () => {} },
      { title: () => parsed.fixture.title, part: (name) => surfaces.part(name), mode: 'rich' },
    );

    try {
      win.update(thread, null);
      const toggle = root.querySelector<HTMLButtonElement>('.part .as-disclosure-head');
      expect(toggle).not.toBeNull();
      expect(toggle?.getAttribute('aria-expanded')).toBe('false');
      expect(root.querySelector('.part .as-disclosure-body')).toBeNull();
      toggle?.click();
      const updated = root.querySelector<HTMLButtonElement>('.part .as-disclosure-head');
      expect(updated?.getAttribute('aria-expanded')).toBe('true');
      expect(root.querySelector('.part .as-disclosure-body')).not.toBeNull();
    } finally {
      win.stop();
      root.remove();
    }
  });

  it('renders a safe fallback placeholder when a malformed part is loaded in Raw mode and switched to Rich or Split', () => {
    const malformed = parseTranscript(
      JSON.stringify({
        title: 'Malformed code part',
        events: [
          { type: 'say', text: 'Intro message' },
          { type: 'part', part: 'broken-code', raw: 'raw code fallback' },
        ],
        parts: {
          'broken-code': {
            schema: 'agent-surfaces.surface.v1',
            id: 'broken-code',
            root: 'r',
            nodes: { r: { type: 'code', props: {} } },
          },
        },
      }),
    );
    expect(malformed.ok).toBe(true);
    if (!malformed.ok) return;

    const surfaces = new ThreadSurfaces('test-raw-malformed', { changed: () => {}, compose: () => {} });
    for (const [id, doc] of Object.entries(malformed.fixture.parts)) {
      surfaces.registerDynamicPart(id, doc);
    }

    const thread = malformed.fixture.events.reduce(deliver, emptyThread(0));
    const root = document.createElement('div');
    document.body.append(root);
    const win = new ThreadWindow(
      root,
      { act: () => {}, send: () => {}, way: () => 'queue', setWay: () => {} },
      { title: () => malformed.fixture.title, part: (name) => surfaces.part(name), mode: 'raw' },
    );

    try {
      expect(() => win.update(thread, null)).not.toThrow();
      expect(root.querySelector('.part .raw-block')?.textContent).toContain('raw code fallback');

      expect(() => win.setMode('rich')).not.toThrow();
      expect(root.querySelector('.part .as-surface-error')?.textContent).toContain('broken-code');

      expect(() => win.setMode('split')).not.toThrow();
      expect(root.querySelector('.split-rich .as-surface-error')?.textContent).toContain('broken-code');
    } finally {
      win.stop();
      root.remove();
    }
  });

  it('catches draw errors when a surface hides its root tree after interaction', () => {
    const vanishing = parseTranscript(
      JSON.stringify({
        title: 'Vanishing root',
        events: [{ type: 'part', part: 'vanish' }],
        parts: {
          vanish: {
            schema: 'agent-surfaces.surface.v1',
            id: 'vanish',
            root: 'r',
            nodes: {
              r: {
                type: 'button',
                when: { value: { $bind: '/local/hidden', else: false }, not: true },
                props: { label: 'Hide self' },
                on: { press: { set: { '/local/hidden': true } } },
              },
            },
          },
        },
      }),
    );
    expect(vanishing.ok).toBe(true);
    if (!vanishing.ok) return;

    let win: ThreadWindow | null = null;
    const surfaces = new ThreadSurfaces('test-vanish', {
      changed: (part) => win?.refresh(part),
      compose: () => {},
    });
    for (const [id, doc] of Object.entries(vanishing.fixture.parts)) {
      surfaces.registerDynamicPart(id, doc);
    }

    const thread = vanishing.fixture.events.reduce(deliver, emptyThread(0));
    const root = document.createElement('div');
    document.body.append(root);
    win = new ThreadWindow(
      root,
      { act: () => {}, send: () => {}, way: () => 'queue', setWay: () => {} },
      { title: () => vanishing.fixture.title, part: (name) => surfaces.part(name), mode: 'rich' },
    );

    try {
      win.update(thread, null);
      const btn = root.querySelector<HTMLButtonElement>('.part button');
      expect(btn).not.toBeNull();
      expect(() => btn?.click()).not.toThrow();
      expect(root.querySelector('.part .as-surface-error')?.textContent).toContain('vanish');
    } finally {
      win.stop();
      root.remove();
    }
  });

  it('updates the thread heading immediately on file upload without showing the previous title', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ fixtures: [] }), { status: 200 })) as typeof fetch;
    const page = transcriptPage();
    const view: View = {
      path: 'surfaces/thread',
      layout: 'studio',
      look: DEFAULT_LOOK,
      panes: 'auto',
      skin: 'demo',
      mode: 'light',
      frame: 'desktop',
      width: null,
      height: null,
      zoom: 'fit',
      tweaks: NO_TWEAKS,
      state: 'normal',
      props: { mode: 'rich', measure: 'breakout' },
    };
    const host = document.createElement('div');
    const toolsHost = document.createElement('div');
    document.body.append(host, toolsHost);
    const ctx: Ctx = {
      view,
      tokens: {},
      skin: { id: 'demo', label: 'Demo', light: {}, dark: {} },
      go: () => {},
      href: (p) => `#${p}`,
      redraw: () => {
        render(toolsHost, page.tools?.(ctx) ?? null);
        render(host, page.stage(ctx));
        page.after?.(host, ctx);
      },
      copy: () => {},
    };

    try {
      ctx.redraw();
      expect(host.querySelector('.thread-title')?.textContent).toBe('Large files stop on a slow network');

      const uploadJson = async (title: string): Promise<void> => {
        const input = toolsHost.querySelector<HTMLInputElement>('input[type="file"]');
        expect(input).not.toBeNull();
        const payload = JSON.stringify({ title, events: [{ type: 'say', text: `Body for ${title}` }] });
        const file = { name: `${title}.json`, text: async () => payload } as unknown as File;
        Object.defineProperty(input!, 'files', { value: [file], configurable: true });
        input!.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 20));
      };

      await uploadJson('FIRST UPLOAD');
      expect(host.querySelector('.thread-title')?.textContent).toBe('FIRST UPLOAD');

      await uploadJson('SECOND UPLOAD');
      expect(host.querySelector('.thread-title')?.textContent).toBe('SECOND UPLOAD');
    } finally {
      globalThis.fetch = originalFetch;
      page.close?.();
      host.remove();
      toolsHost.remove();
    }
  });

  it('keeps the title of the thread on the screen when an older fixture fails to load after a newer choice', async () => {
    const originalFetch = globalThis.fetch;
    const answers = new Map<string, (response: Response | Error) => void>();
    const index = { fixtures: [{ id: 'slow', title: 'Slow one', summary: 'A slow answer', file: 'slow.fixture.json' }, { id: 'quick', title: 'Quick one', summary: 'A quick answer', file: 'quick.fixture.json' }] };
    globalThis.fetch = ((url: string) => {
      if (url.endsWith('index.json')) return Promise.resolve(new Response(JSON.stringify(index), { status: 200 }));
      return new Promise((done, fail) => {
        answers.set(/(\w+)\.fixture/.exec(url)?.[1] ?? '', (answer) => (answer instanceof Error ? fail(answer) : done(answer)));
      });
    }) as typeof fetch;
    const page = transcriptPage();
    const view: View = {
      path: 'surfaces/thread', layout: 'studio', look: DEFAULT_LOOK, panes: 'auto', skin: 'demo', mode: 'light', frame: 'desktop',
      width: null, height: null, zoom: 'fit', tweaks: NO_TWEAKS, state: 'normal', props: { mode: 'rich', measure: 'breakout' },
    };
    const host = document.createElement('div');
    const toolsHost = document.createElement('div');
    document.body.append(host, toolsHost);
    const ctx: Ctx = {
      view, tokens: {}, skin: { id: 'demo', label: 'Demo', light: {}, dark: {} }, go: () => {}, href: (p) => `#${p}`, copy: () => {},
      redraw: () => {
        render(toolsHost, page.tools?.(ctx) ?? null);
        render(host, page.stage(ctx));
        page.after?.(host, ctx);
      },
    };
    const settle = (): Promise<unknown> => new Promise((done) => setTimeout(done, 20));
    const pick = async (id: string): Promise<void> => {
      const menu = [...toolsHost.querySelectorAll('select')].find((el) => [...el.options].some((option) => option.value === id));
      expect(menu, `menu with ${id}`).toBeDefined();
      menu!.value = id;
      menu!.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    };
    const title = (): string | null | undefined => host.querySelector('.thread-title')?.textContent;

    try {
      ctx.redraw();
      await settle();
      await pick('slow');
      await pick('quick');
      answers.get('quick')!(new Response(JSON.stringify({ title: 'QUICK', events: [{ type: 'say', text: 'Here.' }] }), { status: 200 }));
      await settle();
      expect(title()).toBe('QUICK');

      // The old request ends now. It belongs to a choice that the person already left.
      answers.get('slow')!(new Error('offline'));
      await settle();
      ctx.redraw();
      expect(title()).toBe('QUICK');
      expect(host.querySelector('.fixture-error')).toBeNull();

      // The current choice can fail too. Its error shows, and the thread keeps its own title.
      await pick('slow');
      answers.get('slow')!(new Error('offline'));
      await settle();
      expect(title()).toBe('QUICK');
      expect(host.querySelector('.fixture-error')?.textContent).toContain('Slow one');
    } finally {
      globalThis.fetch = originalFetch;
      page.close?.();
      host.remove();
      toolsHost.remove();
    }
  });
});
