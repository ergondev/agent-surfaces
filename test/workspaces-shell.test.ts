// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import { composer, modelSelector } from '../catalogue/src/composer.js';
import { render } from '../catalogue/src/dom.js';
import { DEMO } from '../catalogue/src/overlay.js';
import type { Ctx } from '../catalogue/src/page.js';
import { workspacePage } from '../catalogue/src/pages/workspace.js';
import { ICON_PATHS } from '../catalogue/src/preview/icons.js';
import { NO_TWEAKS } from '../catalogue/src/theme.js';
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

  it('shows matches in closed groups and restores the previous layout on clearing search', () => {
    const list = new ThreadList(() => undefined, () => undefined);
    const draw = () => list.draw('uploads', 0, () => undefined);
    const search = draw().querySelector<HTMLInputElement>('input[type="search"]');
    if (!search) throw new Error('Missing thread search');
    search.value = 'empty file';
    search.dispatchEvent(new Event('input'));
    expect(draw().querySelector('#threads-Settled:not([hidden]) [data-k="empty"]')).not.toBeNull();
    search.value = '';
    search.dispatchEvent(new Event('input'));
    expect(draw().querySelector('#threads-Settled[hidden]')).not.toBeNull();
  });

  it('switches the embedded pane without replacing the thread or the editable document', () => {
    const page = workspacePage();
    const root = document.createElement('div');
    const ctx: Ctx = {
      view: {
        path: 'workspace', layout: 'studio', look: 'tonal', panes: 'auto', skin: 'demo', mode: 'dark',
        frame: 'desktop', width: 1280, zoom: 'fit', tweaks: NO_TWEAKS,
        state: 'normal', props: {},
      },
      tokens: {}, skin: DEMO, go: () => undefined, href: () => '#', redraw: () => render(root, page.stage(ctx)), copy: () => undefined,
    };
    ctx.redraw();
    const click = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click();
    const panel = root.querySelector('[aria-label="Thread panel"]');
    const board = panel?.querySelector('[data-board]');
    const feed = panel?.querySelector('[data-window]');
    expect(panel?.querySelector('[aria-label="Breadcrumbs"]')?.textContent).toContain('# uploads/Large files');
    expect(board).toBeInstanceOf(HTMLElement);
    expect(feed).toBeInstanceOf(HTMLElement);
    expect(panel?.getAttribute('data-pane')).toBe('surface');
    click('Surface pane');
    expect(panel?.querySelector('.workspace-drawer')?.hasAttribute('inert')).toBe(true);
    click('Thread inspector');
    expect(panel?.getAttribute('data-pane')).toBe('inspector');
    expect(panel?.querySelector('#workspace-surface')?.hasAttribute('hidden')).toBe(true);
    click('Surface pane');
    expect(panel?.getAttribute('data-pane')).toBe('surface');
    expect(root.querySelector('[data-board]')).toBe(board);
    expect(root.querySelector('[data-window]')).toBe(feed);
    click('Close pane');
    expect(panel?.hasAttribute('data-pane')).toBe(false);
    page.close?.();
  });

  it('uses the paperclip path and exposes an accessible model and effort selector', () => {
    const choose = vi.fn();
    const root = composer({
      name: 'test', label: 'Message', placeholder: 'Write', value: '', files: [], setFiles: () => undefined, send: () => undefined,
      extra: modelSelector('Core · Medium', choose),
    });
    const attach = root.querySelector('[data-k="attach"] svg path')?.getAttribute('d') ?? '';
    expect(attach).toContain('a4 4 0 0 1');
    expect(attach).toBe(ICON_PATHS.attach);
    expect(attach).not.toBe(ICON_PATHS.add);
    const select = root.querySelector<HTMLSelectElement>('[aria-label="Model and effort"]');
    if (!select) throw new Error('Missing model selector');
    expect(select.value).toBe('Core · Medium');
    select.value = 'Swift · High';
    select.dispatchEvent(new Event('change'));
    expect(choose).toHaveBeenCalledWith('Swift · High');
  });

  it('clears unsent composer draft text when switching threads or starting a new thread', () => {
    const page = workspacePage();
    const root = document.createElement('div');
    let view: Ctx['view'] = {
      path: 'workspace', layout: 'studio', look: 'tonal', panes: 'auto', skin: 'demo', mode: 'dark',
      frame: 'desktop', width: 1280, zoom: 'fit', tweaks: NO_TWEAKS,
      state: 'normal', props: {},
    };
    const redraw = () => {
      render(root, page.stage(ctx));
      page.after?.(root, ctx);
    };
    const ctx: Ctx = {
      get view() { return view; },
      tokens: {}, skin: DEMO,
      go: (patch) => {
        view = { ...view, ...patch, props: patch.props ? { ...patch.props } : view.props };
        redraw();
      },
      href: () => '#', redraw, copy: () => undefined,
    };
    redraw();
    const box = () => root.querySelector<HTMLTextAreaElement>('[data-composer="main"] textarea');
    const field = box();
    if (!field) throw new Error('Missing main composer textarea');
    field.value = 'Draft for uploads thread';
    field.dispatchEvent(new Event('input'));
    expect(box()?.value).toBe('Draft for uploads thread');
    root.querySelector<HTMLButtonElement>('[aria-label="New thread"]')?.click();
    expect(box()?.value).toBe('');
    page.close?.();
  });
});
