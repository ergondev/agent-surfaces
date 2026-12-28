// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STORY_END, thinkingAt, traceAt } from '../catalogue/src/rich-story.js';
import { AGNOSTIC_TOKENS, compositeOver, contrastRatio } from '../src/tokens/index.js';
import { parseAnsi, stripAnsi } from '../src/web/ansi.js';
import {
  renderDiffReviewBlock,
  renderStructuredError,
  renderThinkingStatus,
  renderToolCallTrace,
  type DiffReview,
  type StructuredError,
  type ThinkingStatus,
  type ToolCall,
  type ToolCallState,
  type ToolCallTrace,
} from '../src/web/index.js';

const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(1)</script>';

const get = <T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T => {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`No element for ${selector}`);
  return el;
};
const all = (root: ParentNode, selector: string): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(selector));
const textOf = (root: ParentNode, selector: string): string => get(root, selector).textContent ?? '';
const markOf = (root: ParentNode): string | null => get(root, '.as-live-mark').getAttribute('data-as-mark');
const isOpen = (toggle: HTMLElement): boolean => toggle.getAttribute('aria-expanded') === 'true';

const call = (id: string, state: ToolCallState, more: Partial<ToolCall> = {}): ToolCall => ({ id, label: `Did ${id}`, activeLabel: `Doing ${id}`, target: `src/${id}.ts`, state, durationMs: 300, ...more });
const trace = (calls: readonly ToolCall[], more: Partial<ToolCallTrace> = {}): ToolCallTrace => ({ id: 't', calls, ...more });
const show = <T extends { readonly element: HTMLElement }>(view: T): T => {
  document.body.append(view.element);
  return view;
};
const summary = (root: HTMLElement): HTMLElement => get(root, '.as-rt-summary');
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -4,3 +4,4 @@ function one()
 const keep = 1;
-const limit = 3;
+const limit = 5;
+const added = true;
 return keep;
@@ -20,2 +21,1 @@ function two()
-gone();
 stay();
`;
const REVIEW: DiffReview = {
  id: 'r',
  path: 'src/a.ts',
  diff: DIFF,
  findings: [
    { id: 'f1', severity: 'critical', title: 'The limit is wrong', detail: 'Use the value of the host.', line: 5 },
    { id: 'f2', severity: 'warning', title: 'No test', detail: 'Add one.' },
    { id: 'f3', severity: 'note', title: 'A shorter name is possible' },
  ],
};
const FAILURE: StructuredError = {
  id: 'e',
  title: 'The tests stopped',
  detail: 'The storage does not answer.',
  exitCode: 1,
  command: 'pnpm test',
  stack: '\u001b[31mError: refused\u001b[39m\n    at connect (src/a.ts:1:2)',
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('the trace of tool calls', () => {
  it('shows each call while the agent works, with a live sign and a light on the word of the running one', () => {
    const { element } = show(renderToolCallTrace(trace([call('a', 'succeeded'), call('b', 'running', { durationMs: 1240 })], { live: true })));
    const rows = all(element, '.as-rt-call');
    expect(rows.map((row) => textOf(row, '.as-rt-label'))).toEqual(['Did a', 'Doing b']);
    expect(rows.map(markOf)).toEqual(['done', 'live']);
    expect(rows.map((row) => get(row, '.as-rt-label').classList.contains('as-shimmer'))).toEqual([false, true]);
    expect(textOf(rows[1]!, '.as-rt-time')).toBe('1.2s');
    expect(textOf(summary(element), '.as-rt-label')).toBe('Using 2 tools');
    expect(isOpen(summary(element))).toBe(true);
    expect(all(element, '.as-live-rays path').length).toBe(8 * 3);
  });

  it('turns the live sign into the check in the same element, and folds the group after the last call', () => {
    const view = show(renderToolCallTrace(trace([call('a', 'succeeded'), call('b', 'running')], { live: true })));
    const { element } = view;
    const row = all(element, '.as-rt-call')[1]!;
    const sign = get(row, '.as-live-mark');
    view.update(trace([call('a', 'succeeded', { durationMs: 800 }), call('b', 'succeeded', { durationMs: 1000 })]));
    expect(all(element, '.as-rt-call')[1]).toBe(row);
    expect(get(row, '.as-live-mark')).toBe(sign);
    expect(sign.getAttribute('data-as-mark')).toBe('done');
    expect(isOpen(summary(element))).toBe(true);

    vi.advanceTimersByTime(AGNOSTIC_TOKENS.base['motion.tool-group-fold'].value.value);
    expect(isOpen(summary(element))).toBe(false);
    expect(textOf(summary(element), '.as-rt-label')).toBe('Used 2 tools');
    expect(textOf(summary(element), '.as-rt-time')).toBe('1.8s');
    expect(markOf(summary(element))).toBe('done');
  });

  it('stays open between two calls of a live run, and while a person reads a row or chose it', () => {
    const view = show(renderToolCallTrace(trace([call('a', 'succeeded', { output: 'Fine' }), call('b', 'succeeded')], { live: true })));
    vi.advanceTimersByTime(5000);
    expect(isOpen(summary(view.element))).toBe(true);

    get(view.element, '.as-rt-call .as-rt-row').click();
    view.update(trace([call('a', 'succeeded', { output: 'Fine' }), call('b', 'succeeded')]));
    vi.advanceTimersByTime(5000);
    expect(isOpen(summary(view.element))).toBe(true);

    summary(view.element).click();
    expect(isOpen(summary(view.element))).toBe(false);
    view.update(trace([call('a', 'succeeded'), call('b', 'succeeded'), call('c', 'running')]));
    expect(isOpen(summary(view.element))).toBe(false);
    // The folded line now says what happens.
    expect(textOf(summary(view.element), '.as-rt-label')).toBe('Doing c src/c.ts');
    expect(markOf(summary(view.element))).toBe('live');
  });

  it('opens a trace of the history folded, says how many failed, and gives one call no line above it', () => {
    const { element } = show(renderToolCallTrace(trace([call('a', 'succeeded'), call('b', 'failed')])));
    expect(isOpen(summary(element))).toBe(false);
    expect(textOf(summary(element), '.as-rt-label')).toBe('Used 2 tools, 1 failed');
    expect(markOf(summary(element))).toBe('failed');

    const single = show(renderToolCallTrace(trace([call('a', 'succeeded')])));
    expect(get(single.element, '.as-rt-line').hidden).toBe(true);
    expect(get(single.element, '.as-fold').getAttribute('data-as-open')).toBe('true');
  });

  it('counts a running call by its start, and stops its clock at the end and off the page', () => {
    vi.setSystemTime(10_000);
    const view = show(renderToolCallTrace(trace([call('a', 'running', { startedAt: 8_000 })])));
    expect(textOf(view.element, '.as-rt-call .as-rt-time')).toBe('2.0s');
    vi.advanceTimersByTime(1500);
    expect(textOf(view.element, '.as-rt-call .as-rt-time')).toBe('3.5s');
    view.element.remove();
    vi.advanceTimersByTime(200);
    expect(vi.getTimerCount()).toBe(0);

    const other = show(renderToolCallTrace(trace([call('a', 'running', { startedAt: 8_000 })])));
    expect(vi.getTimerCount()).toBe(1);
    other.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says that a call waits, and only leads to the pill of the host', () => {
    const opened: string[] = [];
    const data = trace([call('a', 'succeeded'), call('rm', 'awaiting_approval')]);
    const { element } = show(renderToolCallTrace(data, { onOpenPill: (id) => opened.push(id) }));
    const row = all(element, '.as-rt-call')[1]!;
    expect(markOf(row)).toBe('waiting');
    expect(textOf(row, '.as-rt-note')).toBe('Waiting for approval');
    get(row, '.as-rt-link').click();
    expect(opened).toEqual(['rm']);
    expect(textOf(element, '[role="status"]')).toBe('Waiting for approval: Did rm src/rm.ts');
    expect(all(show(renderToolCallTrace(data)).element, '.as-rt-link')).toEqual([]);
  });

  it('copies the arguments and the output as they are, and tells when it cannot', async () => {
    const copied: string[] = [];
    const data = trace([call('a', 'succeeded', { args: { path: 'a.ts', deep: [1] }, output: '\u001b[32mok\u001b[0m' })]);
    const { element } = show(renderToolCallTrace(data, { onCopy: (text) => void copied.push(text) }));
    const buttons = all(element, '.as-rt-action');
    expect(buttons.map((el) => el.getAttribute('aria-label'))).toEqual(['Copy the arguments', 'Copy the output']);
    buttons.forEach((el) => el.click());
    await settle();
    expect(copied).toEqual([JSON.stringify({ path: 'a.ts', deep: [1] }, null, 2), 'ok']);
    expect(buttons[0]!.getAttribute('data-as-copy')).toBe('copied');
    vi.advanceTimersByTime(2000);
    expect(buttons[0]!.hasAttribute('data-as-copy')).toBe(false);

    const refused = show(renderToolCallTrace(data, { onCopy: () => Promise.reject(new Error('no')) }));
    get(refused.element, '.as-rt-action').click();
    await settle();
    expect(get(refused.element, '.as-rt-action').getAttribute('aria-label')).toBe('Copy failed');
  });

  it('keeps two calls with one id, survives arguments that are not JSON, and never calls an unknown state a success', () => {
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    const { element } = show(renderToolCallTrace(trace([call('a', 'succeeded', { args: loop }), call('a', 'constructor' as ToolCallState)])));
    expect(all(element, '.as-rt-call')).toHaveLength(2);
    expect(textOf(element, '.as-rt-code')).toBe('These arguments cannot be shown as JSON.');
    expect(textOf(all(element, '.as-rt-call')[1]!, '.as-rt-note')).toBe('Unknown state');
    expect(markOf(summary(element))).not.toBe('done');
  });
});

describe('the live thought', () => {
  const thinking = (phase: string, more: Partial<ThinkingStatus> = {}): ThinkingStatus => ({ id: 'x', state: 'thinking', phase, elapsedMs: 1000, ...more });

  it('rolls from one phase to the next, and settles into one line', () => {
    const view = show(renderThinkingStatus(thinking('Reading files', { thoughts: ['One'] })));
    const { element } = view;
    expect(textOf(element, '.as-roll')).toBe('Reading files');
    expect(get(element, '.as-roll-text').classList.contains('as-shimmer')).toBe(true);
    expect(markOf(element)).toBe('live');
    const live = get(element, '[role="status"]');
    expect(live.getAttribute('aria-live')).toBe('polite');

    view.update(thinking('Checking types', { thoughts: ['One', 'Two'] }));
    expect(textOf(element, '.as-roll-text:last-child')).toBe('Checking types');
    expect(live.textContent).toBe('Checking types');
    expect(all(element, '.as-rt-thought').map((el) => el.textContent)).toEqual(['One', 'Two']);

    view.update(thinking('', { state: 'done', elapsedMs: 6200, thoughts: ['One', 'Two'] }));
    vi.advanceTimersByTime(1000);
    expect(all(element, '.as-roll-text').map((el) => el.textContent)).toEqual(['Thought for 6s']);
    expect(all(element, '.as-shimmer')).toEqual([]);
    expect(markOf(element)).toBe('done');
    expect(textOf(element, '.as-rt-time')).toBe('');
  });

  it('moves the width and hides the old text from a screen reader, and leaves nothing behind', () => {
    const view = show(renderThinkingStatus(thinking('Reading files')));
    const roll = get(view.element, '.as-roll');
    Object.defineProperty(roll, 'offsetWidth', { get: () => (roll.lastElementChild?.textContent?.length ?? 0) * 7 });
    view.update(thinking('Checking'));
    const [old, next] = all(roll, '.as-roll-text');
    expect([old!.getAttribute('data-as-roll'), old!.getAttribute('aria-hidden')]).toEqual(['out', 'true']);
    expect(next!.getAttribute('data-as-roll')).toBe('in');
    expect(roll.style.width).toBe('56px');
    // A second change in the middle of the first one.
    view.update(thinking('Planning it'));
    expect(all(roll, '.as-roll-text')).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    expect(all(roll, '.as-roll-text').map((el) => el.textContent)).toEqual(['Planning it']);
    expect(roll.style.width).toBe('');
  });

  it('swaps the text at once for a person who wants less motion', () => {
    const view = show(renderThinkingStatus(thinking('Reading files'), { motion: 'reduced' }));
    expect(view.element.getAttribute('data-as-motion')).toBe('reduced');
    const roll = get(view.element, '.as-roll');
    Object.defineProperty(roll, 'offsetWidth', { get: () => 70 });
    view.update(thinking('Checking'));
    expect(all(roll, '.as-roll-text')).toHaveLength(1);
    expect(roll.style.width).toBe('');
  });

  it('has nothing to open without thoughts, and says when it stopped', () => {
    const view = show(renderThinkingStatus(thinking('Reading files')));
    expect(get<HTMLButtonElement>(view.element, '.as-rt-row').disabled).toBe(true);
    view.update(thinking('', { state: 'stopped', elapsedMs: 65_000 }));
    expect(textOf(view.element, '.as-roll-text:last-child')).toBe('Stopped after 1m 5s');
  });
});

describe('the diff with its review', () => {
  it('numbers the lines of both files, marks the changed words, and keeps the exact text of the code', () => {
    const { element } = show(renderDiffReviewBlock(REVIEW));
    const rows = all(element, '.as-rt-diff-row');
    expect(rows.map((row) => [row.getAttribute('data-as-old'), row.getAttribute('data-as-new')])).toEqual([
      ['4', '4'], ['5', ''], ['', '5'], ['', '6'], ['6', '7'], ['20', ''], ['21', '21'],
    ]);
    expect(all(element, '.as-diff-word').map((el) => el.textContent)).toEqual(['3', '5']);
    expect(textOf(element, '.as-rt-lines')).toBe(' const keep = 1;\n-const limit = 3;\n+const limit = 5;\n+const added = true;\n return keep;');
    expect(textOf(element, '.as-rt-counts')).toBe('+2 \u22122');
    expect(all(element, '.as-rt-hunk-place').map((el) => el.textContent)).toEqual(['Lines 4 to 7', 'Lines 20 to 21']);
    expect([textOf(element, '.as-rt-path-folder'), textOf(element, '.as-rt-path-file')]).toEqual(['src/', 'a.ts']);
  });

  it('marks no words in a line that is new as a whole', () => {
    const diff = '@@ -1 +1 @@\n-for (const part of parts) {\n+const first = await store.last(file.id) {';
    expect(all(renderDiffReviewBlock({ id: 'r', path: 'a.ts', diff }).element, '.as-diff-word')).toEqual([]);
  });

  it('folds a hunk and the findings, and an open finding marks its line', () => {
    const { element } = show(renderDiffReviewBlock(REVIEW));
    const hunk = get(element, '.as-rt-hunk-head');
    hunk.click();
    expect(isOpen(hunk)).toBe(false);

    expect(all(element, '.as-rt-severity').map((el) => el.getAttribute('data-as-severity'))).toEqual(['critical', 'warning', 'note']);
    expect(all(element, '.as-rt-finding .as-rt-time').map((el) => el.textContent)).toEqual(['Critical, line 5', 'Warning', 'Note']);
    const [first, , last] = all(element, '.as-rt-finding-head') as HTMLButtonElement[];
    expect(last!.disabled).toBe(true);
    first!.click();
    expect(isOpen(hunk)).toBe(true);
    expect(all(element, '[data-as-marked]').map((el) => el.getAttribute('data-as-new'))).toEqual(['5']);

    const findings = get(element, '.as-rt-diff > .as-rt-line .as-rt-row');
    findings.click();
    expect(all(element, '[data-as-marked]')).toEqual([]);
  });

  it('keeps the lines and an open finding when only the findings change, and hides an empty list', () => {
    const view = show(renderDiffReviewBlock(REVIEW));
    const row = get(view.element, '.as-rt-diff-row');
    get(view.element, '.as-rt-finding-head').click();
    view.update({ ...REVIEW, findings: [REVIEW.findings![1]!, REVIEW.findings![0]!] });
    expect(get(view.element, '.as-rt-diff-row')).toBe(row);
    expect(all(view.element, '.as-rt-finding-head').map(isOpen)).toEqual([false, true]);
    view.update({ id: 'r', path: 'src/a.ts', diff: DIFF });
    expect(get(view.element, '.as-rt-diff > .as-rt-line').hidden).toBe(true);
  });

  it('names each file of a diff with more than one, and takes lines with no header', () => {
    const two = '--- a/one.ts\n+++ b/one.ts\n@@ -1 +1 @@\n-a\n+b\n--- a/two.ts\n+++ b/two.ts\n@@ -1 +1 @@\n-c\n+d';
    const targets = all(renderDiffReviewBlock({ id: 'r', path: 'two files', diff: two }).element, '.as-rt-hunk-head .as-rt-target');
    expect(targets.map((el) => el.textContent)).toEqual(['one.ts', 'two.ts']);
    const plain = renderDiffReviewBlock({ id: 'r', path: 'a', diff: '-a\n+b' }).element;
    expect(textOf(plain, '.as-rt-hunk-place')).toBe('Changes');
    expect(all(plain, '.as-rt-diff-row')).toHaveLength(2);
  });

  it('copies the diff of the data, with its file names', async () => {
    const copied: string[] = [];
    const { element } = show(renderDiffReviewBlock(REVIEW, { onCopy: (text) => void copied.push(text) }));
    get(element, '.as-rt-action').click();
    await settle();
    expect(copied).toEqual([DIFF]);
  });
});

describe('the structured error', () => {
  it('says what failed in short lines, and folds the stack away', () => {
    const { element } = show(renderStructuredError(FAILURE));
    expect(textOf(element, '.as-rt-error-title')).toBe('The tests stopped');
    expect(textOf(element, '.as-rt-error-facts')).toBe('pnpm testExit code 1');
    expect(markOf(element)).toBe('failed');
    const toggle = get(element, '.as-rt-line .as-rt-row');
    expect(textOf(toggle, '.as-rt-label')).toBe('Stack trace, 2 lines');
    expect(isOpen(toggle)).toBe(false);
    toggle.click();
    expect(isOpen(toggle)).toBe(true);
    expect(get(element, '.as-rt-ink').getAttribute('data-as-ink')).toBe('danger');
    expect(textOf(element, '.as-rt-code')).toBe('Error: refused\n    at connect (src/a.ts:1:2)');
  });

  it('copies the complete report with no escape codes', async () => {
    const copied: string[] = [];
    const { element } = show(renderStructuredError(FAILURE, { onCopy: (text) => void copied.push(text) }));
    get(element, '.as-rt-action').click();
    await settle();
    expect(copied).toEqual(['The tests stopped\nThe storage does not answer.\n$ pnpm test\nExit code 1\n\nError: refused\n    at connect (src/a.ts:1:2)']);
  });

  it('tries again through the host, or through a safe address, and never through another one', () => {
    const retried: string[] = [];
    const host = renderStructuredError({ ...FAILURE, retryHref: 'https://example.com/again' }, { onRetry: (id) => retried.push(id) });
    const button = get(host.element, '.as-rt-link');
    expect(button.tagName).toBe('BUTTON');
    button.click();
    expect(retried).toEqual(['e']);
    const link = get<HTMLAnchorElement>(renderStructuredError({ ...FAILURE, retryHref: 'https://example.com/again' }).element, 'a.as-rt-link');
    expect([link.href, link.rel]).toEqual(['https://example.com/again', 'noopener noreferrer']);
    for (const retryHref of ['javascript:alert(1)', 'data:text/html,x', 'https://user@example.com/']) {
      expect(all(renderStructuredError({ ...FAILURE, retryHref }).element, '.as-rt-link'), retryHref).toEqual([]);
    }
  });

  it('reads the colours of a terminal, and drops every other sequence', () => {
    expect(parseAnsi('\u001b[1;31mbad\u001b[0m fine \u001b[38;5;31mpalette\u001b[90m old')).toEqual([
      { text: 'bad', ink: 'danger', strong: true },
      { text: ' fine ', ink: null, strong: false },
      { text: 'palette', ink: null, strong: false },
      { text: ' old', ink: 'muted', strong: false },
    ]);
    expect(stripAnsi('a\u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007\u001b[2J\u001b[1Ab\u0000c\r\n')).toBe('alinkbc\n');
    expect(stripAnsi('safe \u202egpj.exe')).toBe('safe [U+202E]gpj.exe');
    // A long text with open sequences ends in one pass.
    expect(stripAnsi('\u001b]'.repeat(50_000)).length).toBe(0);
  });
});

describe('every part of the transcript', () => {
  const parts = (): readonly { readonly name: string; readonly element: HTMLElement }[] => {
    const hostile = { label: HOSTILE, activeLabel: HOSTILE, target: HOSTILE, args: { [HOSTILE]: HOSTILE }, output: HOSTILE };
    const states: ToolCallState[] = ['drafting', 'awaiting_approval', 'running', 'succeeded', 'failed', 'denied', 'cancelled'];
    return [
      { name: 'trace', element: renderToolCallTrace(trace(states.map((state) => ({ id: state, state, ...hostile }))), { onOpenPill: () => undefined }).element },
      { name: 'thinking', element: renderThinkingStatus({ id: HOSTILE, state: 'thinking', phase: HOSTILE, thoughts: [HOSTILE] }).element },
      { name: 'diff', element: renderDiffReviewBlock({ id: HOSTILE, path: HOSTILE, diff: `@@ -1 +1 @@ ${HOSTILE}\n-${HOSTILE}\n+${HOSTILE}2`, findings: [{ id: '1', severity: HOSTILE as 'note', title: HOSTILE, detail: HOSTILE }] }).element },
      { name: 'error', element: renderStructuredError({ id: HOSTILE, title: HOSTILE, detail: HOSTILE, command: HOSTILE, stack: HOSTILE, exitCode: 1 }, { onRetry: () => undefined }).element },
    ];
  };

  it('shows markup from the data as plain text', () => {
    for (const { name, element } of parts()) {
      expect(element.textContent, name).toContain(HOSTILE);
      expect(all(element, 'img, script, iframe, [onerror]'), name).toEqual([]);
    }
  });

  it('never asks for a permission in the transcript', () => {
    for (const { name, element } of parts()) {
      const words = all(element, 'button, a, input, [role="button"]').map((el) => `${el.className.includes('as-rt-row') ? '' : el.textContent} ${el.getAttribute('aria-label') ?? ''}`);
      expect(words.join('|'), name).not.toMatch(/approve|deny|allow|reject|permit/i);
    }
    expect(readFileSync('src/web/rich-transcript.ts', 'utf8')).not.toMatch(/['"`](?:Approve|Deny|Allow)/);
  });

  it('names every control, and connects each button that opens something to its part', () => {
    for (const { name, element } of parts()) {
      show({ element });
      for (const el of all(element, 'button')) {
        expect((el.textContent ?? '').trim() || el.getAttribute('aria-label'), name).toBeTruthy();
        expect(el.getAttribute('type'), name).toBe('button');
        const panel = el.getAttribute('aria-controls');
        if (panel) expect(document.getElementById(panel)?.classList.contains('as-fold'), name).toBe(true);
      }
      expect(all(element, '[role="status"][aria-live="polite"]'), name).toHaveLength(1);
    }
  });
});

describe('the stylesheet of the transcript', () => {
  const css = readFileSync('src/web/primitives.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rich = css.slice(css.indexOf('.as-fold {'));
  const override = css.slice(css.indexOf('@layer as.motion-override'));

  it('stops every motion for a person who wants less, through the system and through the attribute', () => {
    const attrStart = override.lastIndexOf(':is(.as-fold', override.indexOf('data-as-motion'));
    const [system, attribute] = [override.slice(0, attrStart), override.slice(attrStart)];
    expect(override).toContain('@media (prefers-reduced-motion: reduce)');
    const moving = [...rich.slice(0, rich.indexOf('@layer')).matchAll(/([^{}]+)\{[^{}]*(?:transition|animation):[^{}]*\}/g)]
      .flatMap((match) => match[1]!.split(','))
      .map((selector) => /\.as-[\w-]+(?=[^.]*$)/.exec(selector.trim())?.[0])
      .filter((name) => name !== undefined);
    expect(moving.length).toBeGreaterThan(8);
    // Each shape of the live sign has the class of all shapes too.
    const shapes = /^\.as-live-(?:done|failed|waiting|stopped|idle)$/;
    for (const name of new Set(moving.map((one) => (shapes.test(one) ? '.as-live-shape' : one)))) {
      expect(system, `system: ${name}`).toContain(name);
      expect(attribute, `attribute: ${name}`).toContain(name);
    }
    // A plain rule in a layer is weaker than a rule in none.
    for (const [declaration] of override.matchAll(/^\s+(?:animation|transition|transform|color|background-image):[^;]+;/gm)) expect(declaration).toContain('!important');
  });

  it('uses the tokens for each colour, two weights, and folds with no script', () => {
    expect(rich).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
    expect(rich).not.toMatch(/font-weight:\s*(?:[6-9]00|bold)|font-weight-semibold/);
    expect(rich).toMatch(/\.as-fold \{[^}]*grid-template-rows: 0fr/);
    expect(rich).toMatch(/\.as-fold\[data-as-open="true"\] \{[^}]*grid-template-rows: 1fr/);
    expect(rich).toMatch(/\.as-live-shape \{[^}]*stroke-dashoffset: 1/);
    expect(rich).toContain('--as-rt-inner: max(6px, calc(var(--as-radius-md) - var(--as-rt-pad)))');
    expect(rich).toMatch(/\.as-rt \{[^}]*background: transparent/);
    expect(rich).toContain('@media (forced-colors: active)');
    expect(css).toMatch(/\.as-button:active:not\([^{]*\.as-overlay \*\)/);
  });

  it('keeps the inks of the terminal and the lines of a diff readable in each scheme and mode', () => {
    for (const scheme of ['t3', 'ergon', 'demo'] as const) {
      for (const mode of ['light', 'dark'] as const) {
        const values = { ...AGNOSTIC_TOKENS.modes[mode], ...AGNOSTIC_TOKENS.schemes[scheme][mode] } as Record<string, { readonly value: unknown }>;
        const of = (name: string): string => String(values[name]!.value);
        const ratio = (ink: string, ground: string, least: number, what: string): void => expect(contrastRatio(ink, ground), `${scheme} ${mode} ${what}`).toBeGreaterThanOrEqual(least);
        for (const tone of ['danger', 'success', 'warning', 'info', 'progress']) ratio(compositeOver(of(`tone.${tone}`), of('text.primary'), 0.4), of('bg.subtle'), 7, `ink ${tone}`);
        for (const tone of ['danger', 'success']) {
          ratio(of('text.primary'), compositeOver(of(`tone.${tone}`), of('bg.subtle'), 0.12), 7, `line ${tone}`);
          ratio(of('text.primary'), compositeOver(of(`tone.${tone}`), of('bg.subtle'), 0.28), 4.5, `word ${tone}`);
          ratio(of('text.secondary'), compositeOver(of(`tone.${tone}`), of('bg.subtle'), 0.12), 4.5, `number ${tone}`);
        }
        ratio(of('accent.contrast'), of('accent'), 4.5, 'marked number');
      }
    }
  });
});

describe('the story of the catalogue page', () => {
  it('goes from the first call to a folded group, and never shows a call twice', () => {
    for (let time = 0; time <= STORY_END; time += 100) {
      const { calls, live } = traceAt(time);
      expect(new Set(calls.map(({ id }) => id)).size).toBe(calls.length);
      expect(calls.filter(({ state }) => state === 'running').length).toBe(live ? 1 : 0);
    }
    expect(traceAt(STORY_END).calls).toHaveLength(6);
    expect(thinkingAt(0).state).toBe('thinking');
    expect(thinkingAt(STORY_END)).toMatchObject({ state: 'done', elapsedMs: 6200 });
  });
});
