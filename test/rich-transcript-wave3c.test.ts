// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as rootModule from '../src/index.js';
import * as webModule from '../src/web/index.js';
import {
  renderBatchTriage,
  renderReleasePipeline,
  type BatchTriageSummary,
  type ReleasePipeline,
} from '../src/web/index.js';

const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(1)</script>';
const BIDI = 'safe\u202Etxt.exe';

const get = <T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T => {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`No element for ${selector}`);
  return el;
};

const all = (root: ParentNode, selector: string): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(selector));

const show = <T extends { readonly element: HTMLElement }>(view: T): T => {
  document.body.append(view.element);
  return view;
};

const assertNoInlineApprovalButtons = (root: ParentNode): void => {
  const forbidden = /\b(approve|deny|allow once|reject)\b/i;
  for (const btn of all(root, 'button, a')) {
    const label = `${btn.textContent ?? ''} ${btn.getAttribute('aria-label') ?? ''}`.trim();
    expect(label, `Forbidden inline approval button: ${label}`).not.toMatch(forbidden);
  }
};

const SAMPLE_PIPELINE: ReleasePipeline = {
  id: 'pipe-1',
  title: 'Release pipeline',
  sha: '940c2ae',
  gates: [
    { id: 'g1', name: 'Tokens check', state: 'passed', durationMs: 4_000, sha: '940c2ae' },
    { id: 'g2', name: 'Typecheck', state: 'passed', durationMs: 10_000, sha: '940c2ae' },
    {
      id: 'g3',
      name: 'Unit tests',
      state: 'running',
      startedAt: 5_000,
      href: 'https://github.com/ergondev/agent-surfaces/actions',
      hrefLabel: 'View logs',
    },
    {
      id: 'g4',
      name: 'Lint',
      state: 'failed',
      durationMs: 6_000,
      note: 'Two unused imports.',
      href: 'javascript:alert(1)',
      hrefLabel: 'Unsafe',
    },
    {
      id: 'g5',
      name: 'Production sign-off',
      state: 'waiting',
      note: 'Awaiting release owner.',
    },
  ],
};

const SAMPLE_BATCH: BatchTriageSummary = {
  id: 'batch-1',
  title: 'Batch triage results',
  tiles: [
    { id: 't1', label: 'Items scanned', value: '240', tone: 'neutral', hint: '4 sources' },
    { id: 't2', label: 'Sorted cleanly', value: '236', tone: 'positive', hint: '98.3%' },
    { id: 't3', label: 'Critical failures', value: '1', tone: 'danger' },
    { id: 't4', label: 'Warnings', value: '3', tone: 'warning' },
  ],
  findings: [
    {
      id: 'f1',
      severity: 'warning',
      title: 'Rate limit reached',
      source: 'sync-job',
      status: 'Retrying',
      count: 12,
      detail: 'Throttled at 60 req/min.',
    },
    {
      id: 'f2',
      severity: 'critical',
      title: 'Signed URL expired',
      source: 'upload-worker',
      status: 'Needs decision',
      count: 4,
      detail: 'Four chunks returned 403 after retry backoff.',
      href: 'https://example.com/logs/upload-worker',
      hrefLabel: 'Open log',
      needsDecision: true,
    },
    {
      id: 'f3',
      severity: 'note',
      title: 'Cache ratio lower',
      source: 'telemetry',
      status: 'Observed',
      count: 2,
      detail: 'Warm hit rate dropped to 64%.',
      href: 'javascript:alert(1)',
      hrefLabel: 'Unsafe',
    },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('wave 3C exports', () => {
  it('exports renderReleasePipeline and renderBatchTriage from root and web entry points', () => {
    expect(rootModule.renderReleasePipeline).toBe(webModule.renderReleasePipeline);
    expect(rootModule.renderBatchTriage).toBe(webModule.renderBatchTriage);
  });
});

describe('renderReleasePipeline', () => {
  it('folds passing gates behind inert .as-fold, keeps active/failed/waiting gates open, and routes waiting gate to onOpenPill', () => {
    vi.setSystemTime(10_000);
    const onOpenPill = vi.fn();
    const view = show(renderReleasePipeline(SAMPLE_PIPELINE, { onOpenPill }));

    assertNoInlineApprovalButtons(view.element);
    expect(get(view.element, '.as-rt-sha').textContent).toBe('940c2ae');
    expect(get(view.element, '.as-rt-pipeline-rollup').textContent).toBe('2/5 gates passed \u00b7 25.0s');

    // Open list has running, failed, waiting (3 gates)
    expect(all(view.element, '.as-rt-gate-open > .as-rt-gate')).toHaveLength(3);
    // Passed gates (2) live inside collapsed inert fold
    const fold = get(view.element, '.as-fold');
    expect(fold.getAttribute('data-as-open')).toBe('false');
    expect(fold.hasAttribute('inert')).toBe(true);
    expect(all(fold, '.as-rt-gate')).toHaveLength(2);

    const toggle = get(view.element, '.as-rt-gate-fold-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('2 passed gates');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(fold.getAttribute('data-as-open')).toBe('true');
    expect(fold.hasAttribute('inert')).toBe(false);

    // Waiting gate routes to pill, zero inline approvals
    const waitingPill = get(view.element, '.as-rt-gate[data-as-state="waiting"] .as-rt-link');
    expect(waitingPill.textContent).toBe('Open in pill');
    waitingPill.click();
    expect(onOpenPill).toHaveBeenCalledWith('g5');

    // Live timer ticks running gate and rollup
    vi.advanceTimersByTime(1_000);
    expect(get(view.element, '.as-rt-gate[data-as-state="running"] .as-rt-time').textContent).toBe('6.0s');
    expect(get(view.element, '.as-rt-pipeline-rollup').textContent).toBe('2/5 gates passed \u00b7 26.0s');

    // Safe link rendered, unsafe javascript: link dropped
    const runningLink = get<HTMLAnchorElement>(view.element, '.as-rt-gate[data-as-state="running"] a');
    expect(runningLink.href).toBe('https://github.com/ergondev/agent-surfaces/actions');
    expect(view.element.querySelector('.as-rt-gate[data-as-state="failed"] a')).toBeNull();

    // Screen-reader state uses .as-sr (not .as-sr-only)
    expect(view.element.querySelector('.as-sr')).not.toBeNull();
    expect(view.element.querySelector('.as-sr-only')).toBeNull();

    view.destroy();
  });

  it('preserves DOM identity, focus, and fold state on update() and sanitises hostile/bidi text', () => {
    const view = show(renderReleasePipeline(SAMPLE_PIPELINE));
    const toggle = get(view.element, '.as-rt-gate-fold-toggle');
    toggle.click();
    toggle.focus();
    const failedRow = get(view.element, '.as-rt-gate[data-as-state="failed"]');

    view.update({
      ...SAMPLE_PIPELINE,
      title: `${HOSTILE} ${BIDI}`,
      gates: SAMPLE_PIPELINE.gates.map((g) => (g.id === 'g4' ? { ...g, name: BIDI } : g)),
    });

    expect(get(view.element, '.as-rt-gate[data-as-state="failed"]')).toBe(failedRow);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(toggle);
    expect(view.element.innerHTML).not.toContain('<script>');
    expect(view.element.textContent).toContain('[U+202E]');
    view.destroy();
  });

  it('propagates reduced motion attribute when requested', () => {
    const view = show(renderReleasePipeline(SAMPLE_PIPELINE, { motion: 'reduced' }));
    expect(view.element.getAttribute('data-as-motion')).toBe('reduced');
    view.destroy();
  });
});

describe('renderBatchTriage', () => {
  it('renders 4-up summary tiles, sortable table with aria-sort, expandable inert detail folds, and zero inline approvals', () => {
    const onOpenPill = vi.fn();
    const view = show(renderBatchTriage(SAMPLE_BATCH, { onOpenPill }));

    assertNoInlineApprovalButtons(view.element);
    expect(all(view.element, '.as-rt-batch-tile')).toHaveLength(4);

    // Default sort: severity desc -> critical ('f2') first
    const rows = () => all(view.element, '.as-rt-batch-row .as-rt-batch-row-title').map((el) => el.textContent);
    expect(rows()).toEqual(['Signed URL expired', 'Rate limit reached', 'Cache ratio lower']);
    const ths = all(view.element, 'th.as-rt-batch-th');
    expect(ths[0]!.getAttribute('aria-sort')).toBe('descending');

    // Sort by Count descending -> 12 ('f1') first
    const countBtn = get(ths[3]!, '.as-rt-sort-btn');
    countBtn.click();
    expect(ths[3]!.getAttribute('aria-sort')).toBe('descending');
    expect(ths[0]!.getAttribute('aria-sort')).toBe('none');
    expect(rows()).toEqual(['Rate limit reached', 'Signed URL expired', 'Cache ratio lower']);

    // Toggle Count to ascending -> 2 ('f3') first
    countBtn.click();
    expect(ths[3]!.getAttribute('aria-sort')).toBe('ascending');
    expect(rows()).toEqual(['Cache ratio lower', 'Signed URL expired', 'Rate limit reached']);

    // Expand critical finding detail panel via row toggle
    const critRow = all(view.element, '.as-rt-batch-row')[1]!;
    const critToggle = get(critRow, '.as-rt-batch-toggle');
    const critFold = all(view.element, '.as-rt-batch-detail-row .as-fold')[1]!;
    expect(critToggle.getAttribute('aria-expanded')).toBe('false');
    expect(critFold.hasAttribute('inert')).toBe(true);

    critToggle.click();
    expect(critToggle.getAttribute('aria-expanded')).toBe('true');
    expect(critFold.getAttribute('data-as-open')).toBe('true');
    expect(critFold.hasAttribute('inert')).toBe(false);

    // Safe external link present, Open in pill invokes callback
    expect(get<HTMLAnchorElement>(critFold, 'a').href).toBe('https://example.com/logs/upload-worker');
    get(critFold, 'button.as-rt-link').click();
    expect(onOpenPill).toHaveBeenCalledWith('f2');

    // Unsafe javascript: URL on note row is dropped
    const noteFold = all(view.element, '.as-rt-batch-detail-row .as-fold')[0]!;
    expect(noteFold.querySelector('a')).toBeNull();

    // Filter tabs filter rows
    const critTab = all(view.element, '.as-rt-batch-filter')[1]!;
    critTab.click();
    expect(critTab.getAttribute('aria-selected')).toBe('true');
    expect(rows()).toEqual(['Signed URL expired']);

    view.destroy();
  });

  it('preserves focus, expanded state, and DOM identity across update() and sanitises hostile/bidi text', () => {
    const view = show(renderBatchTriage(SAMPLE_BATCH));
    const firstToggle = get(view.element, '.as-rt-batch-toggle');
    firstToggle.click();
    firstToggle.focus();
    const firstRow = get(view.element, '.as-rt-batch-row');

    view.update({
      ...SAMPLE_BATCH,
      title: `${HOSTILE} ${BIDI}`,
      findings: SAMPLE_BATCH.findings.map((f) =>
        f.id === 'f2' ? { ...f, title: BIDI, count: 9 } : f,
      ),
    });

    expect(get(view.element, '.as-rt-batch-row')).toBe(firstRow);
    expect(firstToggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(firstToggle);
    expect(view.element.innerHTML).not.toContain('<script>');
    expect(view.element.textContent).toContain('[U+202E]');
    view.destroy();
  });

  it('propagates reduced motion attribute when requested', () => {
    const view = show(renderBatchTriage(SAMPLE_BATCH, { motion: 'reduced' }));
    expect(view.element.getAttribute('data-as-motion')).toBe('reduced');
    view.destroy();
  });

  it('supports keyboard arrow/Home/End navigation across severity filter tabs', () => {
    const view = show(renderBatchTriage(SAMPLE_BATCH));
    const tabs = all(view.element, '.as-rt-batch-filter');
    tabs[0]!.focus();
    tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[1]);

    tabs[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(tabs[3]!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[3]);

    tabs[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[0]);

    // Modified shortcuts like Alt+ArrowRight must not hijack browser navigation
    const altEvent = new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true });
    tabs[0]!.dispatchEvent(altEvent);
    expect(altEvent.defaultPrevented).toBe(false);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    view.destroy();
  });

  it('keeps duplicate-ID findings independent across expansion and re-sort, and reveals bidi in severity', () => {
    const dupSummary: BatchTriageSummary = {
      id: 'dup-batch',
      tiles: SAMPLE_BATCH.tiles,
      findings: [
        { id: 'dup', severity: 'warning', title: 'Alpha finding', source: 'a.ts', status: 'open', count: 10 },
        { id: 'dup', severity: 'warning', title: 'Zeta finding', source: 'z.ts', status: 'open', count: 1 },
      ],
    };
    const view = show(renderBatchTriage(dupSummary, { defaultSortKey: 'title', defaultSortDir: 'asc' }));
    const togglesBefore = all(view.element, '.as-rt-batch-toggle');
    togglesBefore[0]!.click();
    togglesBefore[0]!.focus();
    expect(togglesBefore[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(togglesBefore[1]!.getAttribute('aria-expanded')).toBe('false');

    // Re-sort descending so Alpha moves to index 1
    get(all(view.element, 'th.as-rt-batch-th')[1]!, '.as-rt-sort-btn').click();
    const togglesAfter = all(view.element, '.as-rt-batch-toggle');
    expect(togglesAfter[0]!.textContent).toContain('Zeta finding');
    expect(togglesAfter[0]!.getAttribute('aria-expanded')).toBe('false');
    expect(togglesAfter[1]!.textContent).toContain('Alpha finding');
    expect(togglesAfter[1]!.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(togglesAfter[1]);

    // Collapsed detail uses inner wrapper so fold body itself carries no padding/border
    expect(view.element.querySelector('.as-rt-batch-detail-inner')).not.toBeNull();
    view.destroy();
  });

  it('moves focus to passed-gates toggle when a focused open gate passes and folds away, and ticks running bar width', () => {
    vi.setSystemTime(20_000);
    const pipeline: ReleasePipeline = {
      id: 'pipe-focus',
      gates: [
        { id: 'g-done', name: 'Lint', state: 'passed', durationMs: 10_000 },
        { id: 'g-run', name: 'Build', state: 'running', startedAt: 19_000, href: 'https://example.com/build' },
      ],
    };
    const view = show(renderReleasePipeline(pipeline));
    const barFill = get(view.element, '.as-rt-gate-open .as-rt-gate-bar-fill');
    const widthBefore = barFill.style.width;
    vi.advanceTimersByTime(5000);
    expect(barFill.style.width).not.toBe(widthBefore);

    const openLink = get<HTMLAnchorElement>(view.element, '.as-rt-gate-open a');
    openLink.focus();
    expect(document.activeElement).toBe(openLink);

    view.update({
      ...pipeline,
      gates: [
        { id: 'g-done', name: 'Lint', state: 'passed', durationMs: 10_000 },
        { id: 'g-run', name: 'Build', state: 'passed', durationMs: 6000, href: 'https://example.com/build' },
      ],
    });
    expect(document.activeElement).toBe(get(view.element, '.as-rt-gate-fold-toggle'));

    // Also preserve focus when a waiting gate's "Open in pill" button has focus and the gate passes
    const waitView = show(
      renderReleasePipeline(
        {
          id: 'pipe-wait-focus',
          gates: [
            { id: 'g-wait', name: 'Deploy sign-off', state: 'waiting', note: 'Needs approval' },
          ],
        },
        { onOpenPill: () => undefined },
      ),
    );
    const pillBtn = get(waitView.element, '.as-rt-gate-open button.as-rt-link');
    pillBtn.focus();
    expect(document.activeElement).toBe(pillBtn);
    waitView.update({
      id: 'pipe-wait-focus',
      gates: [{ id: 'g-wait', name: 'Deploy sign-off', state: 'passed', durationMs: 3000 }],
    });
    expect(document.activeElement).toBe(get(waitView.element, '.as-rt-gate-fold-toggle'));
    waitView.destroy();
    view.destroy();
  });
});
