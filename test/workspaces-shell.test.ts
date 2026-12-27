// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import { composer, modelSelector } from '../catalogue/src/composer.js';
import { ThreadList } from '../catalogue/src/workspace.js';

describe('workspace shell controls', () => {
  it('renders grouped threads and toggles a group without losing its heading', () => {
    const redraw = vi.fn();
    const list = new ThreadList(redraw, () => undefined);
    const root = list.draw('uploads', 2, () => undefined);
    const priority = root.querySelector<HTMLButtonElement>('[aria-controls="threads-Priority"]');
    expect(priority?.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('[data-k="uploads"]')).not.toBeNull();
    priority?.click();
    expect(redraw).toHaveBeenCalled();
    const next = list.draw('uploads', 2, () => undefined);
    expect(next.querySelector('[aria-controls="threads-Priority"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(next.querySelector('#threads-Priority')?.hasAttribute('hidden')).toBe(true);
  });

  it('provides breadcrumbs and pane toggles in the workspace page DOM', async () => {
    const { workspacePage } = await import('../catalogue/src/pages/workspace.js');
    const page = workspacePage();
    const stage = page.stage({
      view: {
        path: 'workspace', layout: 'studio', look: 'tonal', panes: 'auto', skin: 'demo', mode: 'dark',
        frame: 'desktop', width: 1280, zoom: 'fit', tweaks: { accent: '', radius: 1, border: 0, space: 1, font: 'humanist' },
        state: 'normal', props: {},
      },
      tokens: {}, skin: {} as never, go: () => undefined, href: () => '#', redraw: () => undefined, copy: () => undefined,
    });
    const root = stage as HTMLElement;
    expect(root.querySelector('[aria-label="Breadcrumbs"]')).not.toBeNull();
    expect(root.querySelector('[aria-label="Thread panel"]')).not.toBeNull();
    expect(root.querySelector('[aria-controls="workspace-surface"]')).not.toBeNull();
    page.close?.();
  });

  it('uses the paperclip path and exposes an accessible model and effort selector', () => {
    const root = composer({
      name: 'test', label: 'Message', placeholder: 'Write', value: '', files: [], setFiles: () => undefined, send: () => undefined,
      extra: modelSelector('Core · Medium', () => undefined),
    });
    const attach = root.querySelector('[data-k="attach"] svg path')?.getAttribute('d') ?? '';
    expect(attach).toContain('a4 4 0 0 1');
    expect(attach).not.toBe('M8 3v10M3 8h10');
    const select = root.querySelector<HTMLSelectElement>('[aria-label="Model and effort"]');
    expect(select).not.toBeNull();
    expect(select?.options.length).toBe(9);
    expect(select?.value).toBe('Core · Medium');
  });
});
