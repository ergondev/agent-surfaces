// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Approval } from '../catalogue/src/approval.js';
import { BottomPill } from '../catalogue/src/bottom-pill.js';
import { Choice } from '../catalogue/src/composites.js';
import { deliver, emptyThread } from '../catalogue/src/delivery.js';
import { mark } from '../catalogue/src/preview/draw.js';
import { Surfaces } from '../catalogue/src/preview/live.js';
import { WORKING } from '../catalogue/src/simulation.js';
import { MESSAGE_STATES, ThreadWindow } from '../catalogue/src/thread.js';
import { Wire } from '../catalogue/src/wire.js';

const START = WORKING.reduce(deliver, emptyThread());

describe('catalogue floating bottom pill DOM regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('animates the floating pill across repeated morph redraws, protects approval shortcuts in editable fields, and restores focus on Escape', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const wire = new Wire();
    const surfaces = new Surfaces(() => undefined);
    const approval = new Approval(wire, () => redraw());
    let win: ThreadWindow | null = null;
    const pill = new BottomPill(wire, {
      changed: () => redraw(),
      compose: () => undefined,
    });
    win = new ThreadWindow(
      host,
      {
        act: () => undefined,
        send: () => undefined,
        way: () => 'queue',
        setWay: () => undefined,
      },
      {
        title: () => 'Uploads',
        pill,
        ask: () => approval.draw(surfaces),
        approvalState: () => approval.state,
      },
    );
    const redraw = (): void => {
      win?.refresh();
    };
    win.update(START, null);

    const liveShell = host.querySelector<HTMLElement>('.as-pill-shell');
    expect(liveShell).not.toBeNull();
    // Simulate a CSS-scaled canvas (scale 0.62): getBoundingClientRect() returns scaled px,
    // while offsetWidth/offsetHeight return the true unscaled layout dimensions.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('as-pill-shell')) {
        return this.classList.contains('is-open') ? 460 : 210;
      }
      if (this.classList.contains('as-pill-panel')) {
        return 460;
      }
      return 100;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('as-pill-shell')) {
        return this.classList.contains('is-open') ? 418 : 34;
      }
      if (this.classList.contains('as-pill-panel')) {
        return this.dataset['panel'] === 'needs' ? 280 : 180;
      }
      return 40;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const w = this.offsetWidth * 0.62;
      const h = this.offsetHeight * 0.62;
      return { width: w, height: h, top: 0, left: 0, bottom: h, right: w, x: 0, y: 0, toJSON: () => ({}) };
    });

    // Trigger an unrelated morph redraw BEFORE opening the pill (B3 regression).
    redraw();
    pill.toggle('needs');
    expect(liveShell?.classList.contains('is-moving')).toBe(true);
    expect(liveShell?.style.width).toBe('460px');
    expect(liveShell?.style.height).toBe('418px');
    expect(host.querySelector('.as-pill-panel')?.classList.contains('is-swap')).toBe(true);

    // Tab switch while open animates the live panel using unscaled height across morph redraws.
    pill.toggle('active');
    const activePanel = host.querySelector<HTMLElement>('.as-pill-panel');
    expect(activePanel?.classList.contains('is-swap')).toBe(true);
    expect(activePanel?.style.height).toBe('180px');

    // Ctrl+Backspace in the custom answer box must NOT reject the pending approval (B2 regression).
    pill.toggle('needs');
    pill.openItem('retry-policy');
    const customInput = host.querySelector<HTMLTextAreaElement>('.pill-question .composer textarea');
    expect(customInput).not.toBeNull();
    customInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(approval.state).toBe('pending');

    // The first Escape goes back to the list, with the focus on the row that was open.
    liveShell?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect([pill.panel, pill.item]).toEqual(['needs', null]);
    expect((document.activeElement as HTMLElement | null)?.dataset['item']).toBe('retry-policy');

    // Escape closes the pill and moves focus to a visible tab (N2/N3 regression).
    liveShell?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(pill.panel).toBe('collapsed');
    expect(document.activeElement?.classList.contains('as-pill-tab')).toBe(true);

    pill.reset();
    win.stop();
  });
});

describe('catalogue pill lists, composers and notes', () => {
  let host: HTMLElement, wire: Wire, pill: BottomPill, approval: Approval, win: ThreadWindow, sent: string[];
  const all = <T extends HTMLElement = HTMLElement>(selector: string): T[] => [...host.querySelectorAll<T>(selector)];
  const one = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const found = host.querySelector<T>(selector);
    if (!found) throw new Error(`Nothing matches ${selector}`);
    return found;
  };
  const type = (field: HTMLTextAreaElement, text: string): void => {
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (el: HTMLElement, name: string, more: KeyboardEventInit = {}): boolean => el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }));
  const tab = (id: string): void => one(`[data-tab="${id}"]`).click();
  const items = (): (string | undefined)[] => all('.as-pill-panel [data-item]').map((el) => el.dataset['item']);
  const shapes = (selector: string): (string | undefined)[] => all(`${selector} .as-mark`).map((el) => el.dataset['shape']);

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    wire = new Wire();
    sent = [];
    const surfaces = new Surfaces(() => undefined),
      redraw = (): void => win?.refresh();
    approval = new Approval(wire, redraw);
    pill = new BottomPill(wire, { changed: redraw, compose: () => undefined });
    win = new ThreadWindow(
      host,
      { act: () => undefined, send: (text) => void sent.push(text), way: () => 'queue', setWay: () => undefined },
      { title: () => 'Uploads', pill, ask: () => approval.draw(surfaces), approvalState: () => approval.state },
    );
    win.update(START, null);
  });
  afterEach(() => {
    pill.reset();
    win.stop();
    document.body.innerHTML = '';
  });

  it('opens Needs you and Approvals as lists, also with one thing in them, and each time again', () => {
    tab('approvals');
    expect(items()).toEqual(['approval']);
    expect(host.querySelector('.ask')).toBeNull();
    // A key cannot answer a request that is not open.
    key(one('[data-composer="main"] textarea'), 'Enter', { ctrlKey: true });
    expect(approval.state).toBe('pending');

    one('[data-item="approval"]').click();
    expect(host.querySelector('.ask')).not.toBeNull();
    expect(document.activeElement?.getAttribute('data-k')).toBe('pill-back');

    tab('needs');
    expect(items()).toEqual(['approval', 'retry-policy', 'report-parts']);
    expect(host.querySelector('.pill-question')).toBeNull();
    one('[data-item="retry-policy"]').click();
    expect(host.querySelector('.pill-question')).not.toBeNull();
    tab('needs');
    tab('needs');
    expect(items()).toHaveLength(3);

    // With one question left, the list still comes first.
    approval.decide('approve', 'sha256:1');
    pill.answerQuestion('retry-policy');
    tab('active');
    tab('needs');
    expect(host.querySelector('.pill-question')).toBeNull();
    expect(items()).toEqual(['report-parts', 'approval', 'retry-policy']);
    expect(one('[data-tab="needs"]').getAttribute('aria-label')).toBe('1 needs you');
  });

  it('has the paperclip at the left end and Send at the right end, in the thread and in the own answer', () => {
    pill.panel = 'needs';
    pill.openItem('retry-policy');
    const forms = all('form.composer');
    expect(forms.map((form) => form.dataset['composer'])).toEqual(['answer-retry-policy', 'main']);
    for (const form of forms) {
      const bar = [...form.querySelectorAll<HTMLElement>('.composer-bar button')].map((button) => button.getAttribute('aria-label') ?? button.textContent);
      expect(bar[0]).toBe('Attach files');
      expect(bar.at(-1)).toMatch(/^Send/);
      expect(bar.at(-2)).toMatch(/dictation|Dictate/);
      expect(form.querySelector('textarea')).not.toBeNull();
    }
    expect(forms[0]?.querySelector('textarea')?.getAttribute('rows')).toBe('2');
  });

  it('keeps the two fields apart, and Enter in the own answer sends only the answer', () => {
    pill.panel = 'needs';
    pill.openItem('retry-policy');
    const own = one<HTMLTextAreaElement>('.pill-question .composer textarea');
    type(own, 'Ask me first');
    key(own, 'Enter', { shiftKey: true });
    expect(pill.question('retry-policy')?.answer).toBeNull();
    win.compose('For the thread');
    expect(own.value).toBe('Ask me first');
    key(own, 'Enter');
    expect([pill.question('retry-policy')?.answer, sent]).toEqual(['Ask me first', []]);
    key(one('[data-composer="main"] textarea'), 'Enter');
    expect(sent).toEqual(['For the thread']);
  });

  it('puts the dictated words into the own answer, behind the words that stand there', () => {
    pill.panel = 'needs';
    pill.openItem('retry-policy');
    type(one<HTMLTextAreaElement>('.pill-question .composer textarea'), 'Please:');
    one('[data-k="answer-voice"]').click();
    expect(one('[data-k="answer-voice"]').getAttribute('aria-pressed')).toBe('true');
    one('[data-k="answer-voice"]').click();
    expect(one<HTMLTextAreaElement>('.pill-question .composer textarea').value).toBe('Please: Retry three times, then pause and ask me.');
  });

  it('gives a note to the one selected answer, and keeps it when the selection goes and comes back', () => {
    pill.panel = 'needs';
    pill.openItem('retry-policy');
    const picked = (): (string | null)[] => all('[data-picked]').map((el) => el.getAttribute('data-k'));
    expect(all('.note-button')).toHaveLength(1);
    one('.note-button').click();
    const field = one<HTMLTextAreaElement>('.answer-note textarea');
    expect(document.activeElement).toBe(field);
    type(field, 'Only on mobile');
    key(field, 'Enter');
    expect([picked(), one('.answer-note-saved').textContent]).toEqual([['retry-backoff'], 'Only on mobile']);

    one('[data-k="pause-ask"] .pill-choice-pick').click();
    expect([picked(), host.querySelector('.answer-note-saved')]).toEqual([['pause-ask'], null]);
    one('[data-k="retry-backoff"] .pill-choice-pick').click();
    expect(one('.answer-note-saved').textContent).toBe('Only on mobile');
    pill.answerQuestion('retry-policy');
    expect(pill.question('retry-policy')?.answer).toBe('Exponential backoff (up to 5 retries) (note: Only on mobile)');
  });

  it('gives each of several selected answers its own note, and an open one goes with the answer', () => {
    pill.panel = 'needs';
    pill.openItem('report-parts');
    expect(all('.note-button')).toHaveLength(0);
    for (const id of ['retries', 'waiting']) one(`[data-k="${id}"] .pill-choice-pick`).click();
    expect(all('.note-button')).toHaveLength(2);
    for (const id of ['retries', 'waiting']) one(`[data-k="${id}"] .note-button`).click();
    // Both fields are open at the same time, and both answers stay selected.
    type(one<HTMLTextAreaElement>('[data-k="retries"] .answer-note textarea'), 'Sort by count');
    type(one<HTMLTextAreaElement>('[data-k="waiting"] .answer-note textarea'), 'In seconds');
    expect(all('[aria-checked="true"]')).toHaveLength(2);
    key(one('[data-k="waiting"] .answer-note textarea'), 'Escape');
    // Escape belongs to the note, so the question stays open.
    expect([pill.item, all('.answer-note').length, all('[aria-checked="true"]').length]).toEqual(['report-parts', 1, 2]);
    one('.pill-sheet-actions [data-kind="primary"]').click();
    expect(pill.question('report-parts')?.answer).toBe('Retries for each file (note: Sort by count); Time spent on the network');
  });

  it.each(['single', 'multiple'] as const)('sends the notes of a %s choice in the feed with its answers', async (mode) => {
    vi.useFakeTimers();
    const choice = new Choice(wire, () => host.replaceChildren(choice.draw()));
    choice.load(mode);
    host.replaceChildren(choice.draw());
    const wanted = mode === 'single' ? ['client'] : ['server', 'client'];
    for (const id of wanted) one(`[data-k="${id}"] [data-k="choose"]`).click();
    expect(all('.note-button')).toHaveLength(wanted.length);
    one('[data-k="client"] .note-button').click();
    type(one<HTMLTextAreaElement>('.answer-note textarea'), 'Only for one day');
    all<HTMLButtonElement>('.choice-foot button').at(-1)?.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(wire.lines[0]?.text).toContain('"The browser remembers" (note: Only for one day)');
    expect(all('.plan[data-picked]')).toHaveLength(wanted.length);
    choice.stop();
    vi.useRealTimers();
  });

  it('has one sign for each state: a question mark, a warning sign and a live ring', () => {
    expect(shapes('[data-tab="active"]')).toEqual(['ring']);
    expect(shapes('[data-tab="pending"]')).toEqual(['warning']);
    expect(shapes('[data-tab="needs"]')).toEqual(['warning']);
    tab('active');
    expect(new Set(shapes('.as-pill-panel'))).toEqual(new Set(['ring']));
    tab('pending');
    expect(new Set(shapes('.as-pill-panel'))).toEqual(new Set(['warning']));
    expect([MESSAGE_STATES.steering_waiting.shape, MESSAGE_STATES.steering.shape]).toEqual(['warning', 'ring']);
    // The arc turns on a quiet track. A row that stays keeps its element, so the turn never starts again.
    expect(mark('ring', 'progress').querySelector('.track')).not.toBeNull();
    const ring = one('[data-tab="active"] .as-mark');
    win.refresh();
    expect(one('[data-tab="active"] .as-mark')).toBe(ring);
    // A paused run has no live sign.
    pill.togglePause();
    expect(shapes('[data-tab="active"]')).toEqual(['hollow']);
  });

  it('sends attached files on Ctrl+Enter without approving an open approval', () => {
    pill.panel = 'approvals';
    pill.openItem('approval');
    (win as unknown as { files: string[] }).files = ['report.pdf'];
    win.refresh();
    const box = one<HTMLTextAreaElement>('[data-composer="main"] textarea');
    expect(one('[data-composer="main"] .send').classList.contains('is-ready')).toBe(true);
    key(box, 'Enter', { ctrlKey: true });
    expect(approval.state).toBe('pending');
    expect(sent).toEqual(['Attached: report.pdf']);
  });

  it('renders only icon and count in bottom pill tabs without visible category words', () => {
    const tabs = all('.as-pill-tab');
    expect(tabs).toHaveLength(4);
    for (const btn of tabs) {
      expect(btn.textContent?.trim()).toMatch(/^\d+$/);
      expect(btn.getAttribute('aria-label')).toMatch(/^\d+ (active|pending|approvals?|needs you)$/);
      expect(btn.getAttribute('title')).toBe(btn.getAttribute('aria-label'));
    }
  });
});
