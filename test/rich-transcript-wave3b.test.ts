// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as rootModule from '../src/index.js';
import * as webModule from '../src/web/index.js';
import {
  renderCitationStrip,
  renderDelegationRun,
  renderRunPlan,
  renderUsageMeter,
  type CitationStrip,
  type DelegationRun,
  type RunPlan,
  type UsageMeter,
} from '../src/web/index.js';
import { ThreadSurfaces } from '../catalogue/src/parts.js';
import { Triage } from '../catalogue/src/triage.js';
import { Wire } from '../catalogue/src/wire.js';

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

const SAMPLE_DELEGATION: DelegationRun = {
  id: 'del-1',
  title: 'Parallel upload repair',
  plan: 'Coordinate four lanes and await gate sign-off.',
  totalMs: 4000,
  playheadMs: 1000,
  agents: [
    {
      id: 'a1',
      name: 'Queue worker',
      role: 'Core',
      state: 'succeeded',
      slot: 1,
      summary: 'Patched retry offset.',
      durationMs: 2000,
      spans: [
        { id: 's1', kind: 'think', startMs: 0, durationMs: 500, label: 'Read' },
        { id: 's2', kind: 'work', startMs: 500, durationMs: 1500, label: 'Patch' },
      ],
    },
    {
      id: 'a2',
      name: 'Rollout gate',
      role: 'Release',
      state: 'waiting',
      slot: 2,
      summary: 'Needs approval in pill.',
      spans: [{ id: 's3', kind: 'wait', startMs: 2000, durationMs: 2000, label: 'Wait' }],
    },
  ],
  handoffs: [{ id: 'h1', fromAgentId: 'a1', toAgentId: 'a2', atMs: 2000, label: 'Patch ready' }],
};

const SAMPLE_PLAN: RunPlan = {
  id: 'plan-1',
  title: 'Release plan',
  steps: [
    { id: 'p1', label: 'Build', state: 'done', durationMs: 1200 },
    { id: 'p2', label: 'Test', state: 'active', startedAt: 8000 },
    { id: 'p3', label: 'Promote', state: 'needs_approval', isGate: true, detail: 'Awaiting sign-off' },
    { id: 'p4', label: 'Cleanup', state: 'pending' },
  ],
};

const SAMPLE_USAGE: UsageMeter = {
  id: 'usage-1',
  label: 'Context window',
  limitTokens: 100_000,
  compactAtTokens: 80_000,
  cachedTokens: 20_000,
  totalCostUsd: 0.25,
  segments: [
    { id: 'sys', label: 'System', tokens: 10_000, slot: 1, costUsd: 0.05 },
    { id: 'files', label: 'Files', tokens: 40_000, slot: 2, costUsd: 0.2 },
  ],
};

const SAMPLE_CITATIONS: CitationStrip = {
  id: 'cite-1',
  maxVisible: 2,
  sources: [
    {
      id: 'c1',
      index: 1,
      title: 'Queue source',
      domain: 'repo',
      url: 'https://example.com/queue',
      quote: 'Retries resume from the last good part offset.',
      matchedSpan: 'last good part offset',
    },
    {
      id: 'c2',
      index: 2,
      title: 'Unsafe source',
      domain: 'evil.test',
      url: 'javascript:alert(1)',
      quote: 'Should not link.',
    },
    {
      id: 'c3',
      index: 3,
      title: 'Overflow source',
      domain: 'docs.test',
      url: 'https://user:pass@example.com/secret',
      quote: 'Userinfo URLs are rejected.',
    },
  ],
  extractions: [
    { id: 'e1', field: 'Resume key', value: 'lastGoodPart', sourceId: 'c1', confidence: 0.94 },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('wave 3B exports', () => {
  it('exports all four new molecules from both root and web entry points', () => {
    expect(rootModule.renderDelegationRun).toBe(webModule.renderDelegationRun);
    expect(rootModule.renderRunPlan).toBe(webModule.renderRunPlan);
    expect(rootModule.renderUsageMeter).toBe(webModule.renderUsageMeter);
    expect(rootModule.renderCitationStrip).toBe(webModule.renderCitationStrip);
  });
});

describe('renderDelegationRun', () => {
  it('renders lane cards, swimlanes, handoffs, and routes waiting agents to onOpenPill with zero inline approvals', () => {
    const onOpenPill = vi.fn();
    const view = show(renderDelegationRun(SAMPLE_DELEGATION, { onOpenPill }));
    expect(all(view.element, '.as-rt-lane')).toHaveLength(2);
    expect(all(view.element, '.as-rt-swim-row')).toHaveLength(2);
    expect(all(view.element, '.as-rt-handoff')).toHaveLength(2);
    expect(all(view.element, '.as-rt-span[data-as-kind="think"]')).toHaveLength(1);
    expect(all(view.element, '.as-rt-span[data-as-kind="wait"]')).toHaveLength(1);
    expect(all(view.element, '.as-rt-span[data-as-kind="work"]')).toHaveLength(1);
    assertNoInlineApprovalButtons(view.element);

    const openPillBtn = get(view.element, '.as-rt-lane[data-as-state="waiting"] .as-rt-link');
    openPillBtn.click();
    expect(onOpenPill).toHaveBeenCalledWith('a2');
  });

  it('supports interactive replay controls: step forward, step back, scrub, and play/pause', () => {
    const onPlayheadChange = vi.fn();
    const view = show(renderDelegationRun(SAMPLE_DELEGATION, { onPlayheadChange, replayStepMs: 500 }));
    const readout = get(view.element, '.as-rt-playhead-readout');
    const scrub = get<HTMLInputElement>(view.element, '.as-rt-scrub');
    const stepFwd = get(view.element, 'button[aria-label="Step forward"]');
    const stepBack = get(view.element, 'button[aria-label="Step back"]');
    const playBtn = get(view.element, 'button[aria-label="Play timeline replay"]');

    expect(readout.textContent).toBe('1.0s / 4.0s');
    stepFwd.click();
    expect(readout.textContent).toBe('1.5s / 4.0s');
    expect(onPlayheadChange).toHaveBeenLastCalledWith(1500);

    stepBack.click();
    expect(readout.textContent).toBe('1.0s / 4.0s');

    scrub.value = '2500';
    scrub.dispatchEvent(new Event('input', { bubbles: true }));
    expect(readout.textContent).toBe('2.5s / 4.0s');
    expect(onPlayheadChange).toHaveBeenLastCalledWith(2500);

    playBtn.click();
    expect(playBtn.getAttribute('aria-pressed')).toBe('true');
    vi.advanceTimersByTime(500);
    expect(Number(scrub.value)).toBeGreaterThan(2500);
    playBtn.click();
    expect(playBtn.getAttribute('aria-pressed')).toBe('false');
    view.destroy();
  });

  it('updates lane cards in place and reveals bidi controls safely', () => {
    const view = show(renderDelegationRun(SAMPLE_DELEGATION));
    const firstLane = all(view.element, '.as-rt-lane')[0]!;
    view.update({
      ...SAMPLE_DELEGATION,
      title: `${HOSTILE} ${BIDI}`,
      agents: [{ ...SAMPLE_DELEGATION.agents[0]!, name: BIDI, state: 'failed' }],
    });
    expect(all(view.element, '.as-rt-lane')[0]).toBe(firstLane);
    expect(firstLane.getAttribute('data-as-state')).toBe('failed');
    expect(view.element.innerHTML).not.toContain('<script>');
    expect(view.element.textContent).toContain('[U+202E]');
  });

  it('propagates reduced motion attribute when requested', () => {
    const view = show(renderDelegationRun(SAMPLE_DELEGATION, { motion: 'reduced' }));
    expect(view.element.getAttribute('data-as-motion')).toBe('reduced');
    view.destroy();
  });
});

describe('renderRunPlan', () => {
  it('renders steps with live timer, progress fill, and read-only gate routing to onOpenPill', () => {
    vi.setSystemTime(10_000);
    const onOpenPill = vi.fn();
    const view = show(renderRunPlan(SAMPLE_PLAN, { onOpenPill }));
    expect(all(view.element, '.as-rt-step')).toHaveLength(4);
    expect(get(view.element, '.as-rt-plan-fill').style.width).toBe('25%');
    expect(get(view.element, '.as-rt-step[data-as-state="active"] .as-rt-time').textContent).toBe('2.0s');
    vi.advanceTimersByTime(1000);
    expect(get(view.element, '.as-rt-step[data-as-state="active"] .as-rt-time').textContent).toBe('3.0s');

    assertNoInlineApprovalButtons(view.element);
    get(view.element, '.as-rt-step[data-as-state="needs_approval"] .as-rt-link').click();
    expect(onOpenPill).toHaveBeenCalledWith('p3');

    const activeRow = get(view.element, '.as-rt-step[data-as-state="active"]');
    view.update({
      ...SAMPLE_PLAN,
      steps: SAMPLE_PLAN.steps.map((s) => (s.id === 'p2' ? { ...s, state: 'done', durationMs: 3000 } : s)),
    });
    expect(all(view.element, '.as-rt-step')[1]).toBe(activeRow);
    expect(get(view.element, '.as-rt-plan-fill').style.width).toBe('50%');
    view.destroy();
  });
});

describe('renderUsageMeter', () => {
  it('renders proportional segments, compaction hairline, cache hit, and folds breakdown in place', () => {
    const view = show(renderUsageMeter(SAMPLE_USAGE));
    expect(get(view.element, '.as-rt-usage-summary').textContent).toBe('50.0k / 100k \u00b7 50%');
    expect(get(view.element, '.as-rt-usage-cost').textContent).toBe('$0.25');
    expect(all(view.element, '.as-rt-usage-seg')).toHaveLength(2);
    expect(get(view.element, '.as-rt-usage-compact').style.insetInlineStart).toBe('80%');
    expect(get(view.element, '.as-rt-usage-cache').textContent).toContain('20.0k');
    assertNoInlineApprovalButtons(view.element);

    const toggle = get(view.element, '.as-rt-usage-head');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    // In-place update preserves expanded disclosure state for same id
    view.update({ ...SAMPLE_USAGE, totalCostUsd: 0.4 });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(get(view.element, '.as-rt-usage-cost').textContent).toBe('$0.40');
    view.destroy();
  });
});

describe('renderCitationStrip', () => {
  it('cross-highlights sources, handles overflow, highlights matched quote span, and rejects unsafe URLs', () => {
    const view = show(renderCitationStrip(SAMPLE_CITATIONS));
    expect(all(view.element, '.as-rt-cite-chip')).toHaveLength(2);
    const overflow = get(view.element, '.as-rt-cite-overflow');
    expect(overflow.textContent).toBe('+1 more');
    assertNoInlineApprovalButtons(view.element);

    // Clicking chip 1 reveals card with safe https link and highlighted match
    all(view.element, '.as-rt-cite-chip')[0]!.click();
    const link = get<HTMLAnchorElement>(view.element, '.as-rt-cite-card a');
    expect(link.href).toBe('https://example.com/queue');
    expect(get(view.element, '.as-rt-cite-match').textContent).toBe('last good part offset');

    // Clicking chip 2 (javascript: URL) must NOT render an <a>
    all(view.element, '.as-rt-cite-chip')[1]!.click();
    expect(view.element.querySelector('.as-rt-cite-card a')).toBeNull();
    expect(get(view.element, '.as-rt-cite-card .as-rt-cite-title').textContent).toBe('Unsafe source');

    // Expand overflow and verify userinfo URL is also rejected
    overflow.click();
    expect(all(view.element, '.as-rt-cite-chip')).toHaveLength(3);
    all(view.element, '.as-rt-cite-chip')[2]!.click();
    expect(view.element.querySelector('.as-rt-cite-card a')).toBeNull();

    // Extraction row readout and click cross-highlight
    expect(get(view.element, '.as-rt-confidence').textContent).toBe('94%');
    get(view.element, '.as-rt-cite-ref').click();
    expect(get(view.element, '.as-rt-cite-match').textContent).toBe('last good part offset');
    view.destroy();
  });
});

describe('triage inline approval cleanup', () => {
  it('renders no inline Approve button in rows or bulk selection bar and routes via openPill', () => {
    const openPill = vi.fn();
    const triage = new Triage('test', new Wire(() => undefined), {
      changed: () => undefined,
      compose: () => undefined,
      openPill,
    });
    const el = triage.draw();
    assertNoInlineApprovalButtons(el);
    const firstPill = get(el, '.finding-acts button');
    expect(firstPill.textContent).toBe('Open in pill');
    firstPill.click();
    expect(openPill).toHaveBeenCalledTimes(1);

    // Also check bulk selection bar
    triage.select(['address', 'words']);
    const bulkEl = triage.draw();
    assertNoInlineApprovalButtons(bulkEl);
    triage.stop();
  });

  it('does not approve inline on A key when openPill hook is absent', () => {
    const triage = new Triage('test-no-pill', new Wire(() => undefined), {
      changed: () => undefined,
      compose: () => undefined,
    });
    const approveSpy = vi.spyOn(triage, 'approve');
    const el = triage.draw();
    document.body.append(el);
    const firstRow = get(el, '.finding');
    firstRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(approveSpy).not.toHaveBeenCalled();
    triage.stop();
  });

  it('routes Open in pill through Parts into BottomPill so the finding can be approved inside the pill', () => {
    const parts = new ThreadSurfaces('pill-route-test', {
      changed: () => undefined,
      compose: () => undefined,
    });
    const approveSpy = vi.spyOn(parts.triage, 'approve');
    const triageEl = parts.triage.draw();
    document.body.append(triageEl);
    const openBtn = get(triageEl, '.finding-acts button');
    openBtn.click();

    expect(parts.pill.panel).toBe('approvals');
    expect(parts.pill.triageApprovals).toHaveLength(1);
    const pillEl = parts.pill.draw(null, null, false);
    const pillApprove = get(pillEl, 'button[data-k="triage-approve"]');
    pillApprove.click();
    expect(approveSpy).toHaveBeenCalledTimes(1);
    parts.stop();
  });
});

describe('PR #33 review regression tests', () => {
  it('ticks running lane timers live in renderDelegationRun and exposes swimlane aria-label', () => {
    vi.setSystemTime(10_000);
    const run: DelegationRun = {
      ...SAMPLE_DELEGATION,
      agents: [
        {
          id: 'runner-1',
          name: 'Test runner',
          state: 'running',
          startedAt: 9_000,
          spans: [{ id: 's1', kind: 'work', startMs: 0, durationMs: 1000, label: 'Run suite' }],
        },
      ],
    };
    const view = show(renderDelegationRun(run));
    const timeEl = get(view.element, '.as-rt-lane .as-rt-time');
    expect(timeEl.textContent).toBe('1.0s');
    vi.advanceTimersByTime(1000);
    expect(timeEl.textContent).toBe('2.0s');

    const track = get(view.element, '.as-rt-swim-track');
    expect(track.getAttribute('role')).toBe('img');
    expect(track.getAttribute('aria-label')).toContain('Run suite');
    view.destroy();
  });

  it('exposes screen-reader state text with .as-sr and aria-current="step" in renderRunPlan', () => {
    const view = show(renderRunPlan(SAMPLE_PLAN));
    const steps = all(view.element, '.as-rt-step');
    expect(steps[0]!.querySelector('.as-sr')?.textContent).toContain('Done');
    expect(steps[0]!.querySelector('.as-sr-only')).toBeNull();
    expect(steps[1]!.querySelector('.as-sr')?.textContent).toContain('In progress');
    expect(steps[1]!.getAttribute('aria-current')).toBe('step');
    expect(steps[3]!.querySelector('.as-sr')?.textContent).toContain('Pending');
    view.destroy();
  });

  it('opens citation card on mouse pointerdown+focus+click without closing, closes on second click, uses .as-fold, keeps button role, and preserves focus on update', () => {
    const view = show(renderCitationStrip(SAMPLE_CITATIONS));
    const fold = get(view.element, '.as-fold');
    expect(fold.getAttribute('data-as-open')).toBe('false');
    expect(fold.hasAttribute('inert')).toBe(true);

    const chip = all(view.element, '.as-rt-cite-chip')[0]!;
    expect(chip.getAttribute('role')).toBeNull();
    expect(chip.parentElement?.tagName).toBe('LI');

    // Simulate real mouse click sequence: pointerdown -> focus -> click
    chip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    chip.focus();
    chip.click();
    expect(fold.getAttribute('data-as-open')).toBe('true');
    expect(fold.hasAttribute('inert')).toBe(false);
    expect(chip.getAttribute('aria-pressed')).toBe('true');

    // Update preserves focus on the chip
    view.update({
      ...SAMPLE_CITATIONS,
      extractions: [{ id: 'e1', field: 'Resume key', value: 'updatedKey', sourceId: 'c1', confidence: 0.99 }],
    });
    expect(document.activeElement).toBe(chip);

    // Focus inside the open source card is preserved across update and chip mouseleave
    const cardLink = get(view.element, '.as-rt-cite-card a');
    cardLink.focus();
    expect(document.activeElement).toBe(cardLink);
    view.update({ ...SAMPLE_CITATIONS });
    expect(document.activeElement).toBe(cardLink);
    chip.dispatchEvent(new Event('mouseleave', { bubbles: true }));
    expect(document.activeElement).toBe(cardLink);

    // Close button closes the fold, returns focus to the chip, and does not reopen it
    get(view.element, 'button[aria-label="Close source passage"]').click();
    expect(fold.getAttribute('data-as-open')).toBe('false');
    expect(fold.hasAttribute('inert')).toBe(true);
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(chip);

    // Re-clicking the chip opens it again, and a second click closes it
    chip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    chip.click();
    expect(fold.getAttribute('data-as-open')).toBe('true');
    chip.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    chip.click();
    expect(fold.getAttribute('data-as-open')).toBe('false');
    expect(fold.hasAttribute('inert')).toBe(true);
    view.destroy();
  });

  it('keeps triage pill approval pending when host refuses, filters bulk selection, and allows approving deferred findings in the pill', async () => {
    const parts = new ThreadSurfaces('pill-refusal-test', {
      changed: () => undefined,
      compose: () => undefined,
    });
    const approveSpy = vi.spyOn(parts.triage, 'approve').mockResolvedValue(undefined);
    // Select one approvable ('address') and one already-resolved ('library') finding
    parts.triage.select(['address', 'library']);
    const bulkEl = parts.triage.draw();
    document.body.append(bulkEl);
    const bulkOpenBtn = get(bulkEl, '.triage-bulk button');
    bulkOpenBtn.click();

    expect(parts.pill.triageApprovals.map((a) => a.id)).toEqual(['address']);
    const pillEl = parts.pill.draw(null, null, false);
    get(pillEl, 'button[data-k="triage-approve"]').click();
    await Promise.resolve();
    // Because approve was mocked as a refusal/no-op, status stays needs_decision -> pill stays pending
    expect(parts.pill.triageApprovals[0]?.state).toBe('pending');

    // Deferred/parked finding opened in the pill still exposes an Approve button
    const deferredFinding = parts.triage.findings.find((f) => f.status === 'parked' || f.status === 'deferred');
    expect(deferredFinding).toBeDefined();
    parts.triage.select([deferredFinding!.id]);
    const deferredBulkEl = parts.triage.draw();
    document.body.append(deferredBulkEl);
    get(deferredBulkEl, '.triage-bulk button').click();
    const deferredPillEl = parts.pill.draw(null, null, false);
    const deferredApproveBtn = get(deferredPillEl, 'button[data-k="triage-approve"]');
    deferredApproveBtn.click();
    expect(approveSpy).toHaveBeenCalledWith([deferredFinding!.id]);
    parts.stop();
  });
});
