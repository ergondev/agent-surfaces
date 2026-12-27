// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Approval } from '../catalogue/src/approval.js';
import { BottomPill } from '../catalogue/src/bottom-pill.js';
import { deliver, emptyThread } from '../catalogue/src/delivery.js';
import { Surfaces } from '../catalogue/src/preview/live.js';
import { WORKING } from '../catalogue/src/simulation.js';
import { ThreadWindow } from '../catalogue/src/thread.js';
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
    const customInput = host.querySelector<HTMLInputElement>('.pill-custom-input');
    expect(customInput).not.toBeNull();
    customInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(approval.state).toBe('pending');

    // Escape closes the pill and moves focus to a visible tab (N2/N3 regression).
    liveShell?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(pill.panel).toBe('collapsed');
    expect(document.activeElement?.classList.contains('as-pill-tab')).toBe(true);

    pill.reset();
    win.stop();
  });
});
