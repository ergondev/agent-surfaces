// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  SIDEBAR_INDICATOR_ATTR,
  SIDEBAR_INDICATOR_MODES,
  applySidebarIndicatorMode,
  normalizeSidebarIndicatorMode,
} from '../src/index.js';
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

  it('exports sidebar indicator helpers and applies normalized attribute values', () => {
    expect(SIDEBAR_INDICATOR_MODES).toEqual(['left', 'right', 'right-clean']);
    expect(SIDEBAR_INDICATOR_ATTR).toBe('data-as-sidebar-indicator');
    expect(normalizeSidebarIndicatorMode('left')).toBe('left');
    expect(normalizeSidebarIndicatorMode('right')).toBe('right');
    expect(normalizeSidebarIndicatorMode('right-clean')).toBe('right-clean');
    expect(normalizeSidebarIndicatorMode('unknown')).toBe('left');
    expect(normalizeSidebarIndicatorMode(null)).toBe('left');
    expect(normalizeSidebarIndicatorMode(undefined)).toBe('left');
    expect(normalizeSidebarIndicatorMode(123)).toBe('left');

    const el = document.createElement('nav');
    expect(applySidebarIndicatorMode(el, 'right')).toBe('right');
    expect(el.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('right');
    expect(applySidebarIndicatorMode(el, 'right-clean')).toBe('right-clean');
    expect(el.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('right-clean');
    expect(applySidebarIndicatorMode(el, 'invalid' as never)).toBe('left');
    expect(el.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('left');
  });

  it('exposes controls.indicator on workspace page and avoids duplicate accessible status marks', () => {
    const page = workspacePage();
    expect(page.controls?.['indicator']).toEqual({ kind: 'choice', options: ['left', 'right', 'right-clean'] });

    const root = document.createElement('div');
    const makeCtx = (props: Record<string, string>): Ctx => ({
      view: {
        path: 'workspace', layout: 'studio', look: 'tonal', panes: 'auto', skin: 'demo', mode: 'dark',
        frame: 'desktop', width: 1280, zoom: 'fit', tweaks: NO_TWEAKS,
        state: 'normal', props,
      },
      tokens: {}, skin: DEMO, go: () => undefined, href: () => '#', redraw: () => undefined, copy: () => undefined,
    });

    const defaultCtx = makeCtx({});
    expect(page.value?.('indicator', defaultCtx.view)).toBe('left');
    render(root, page.stage(defaultCtx));
    const leftSide = root.querySelector<HTMLElement>('.side');
    expect(leftSide?.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('left');
    const leftRow = leftSide?.querySelector<HTMLElement>('[data-k="uploads"]');
    expect(leftRow?.querySelector('.side-ind-left')?.getAttribute('aria-hidden')).toBeNull();
    expect(leftRow?.querySelector('.side-ind-right')?.getAttribute('aria-hidden')).toBe('true');
    expect(leftRow?.querySelector('.side-count')?.getAttribute('aria-hidden')).toBe('true');
    expect(leftSide?.querySelector('.side-group .side-count')?.getAttribute('aria-hidden')).toBeNull();

    const rightCtx = makeCtx({ indicator: 'right' });
    expect(page.value?.('indicator', rightCtx.view)).toBe('right');
    render(root, page.stage(rightCtx));
    const rightSide = root.querySelector<HTMLElement>('.side');
    expect(rightSide?.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('right');
    const rightRow = rightSide?.querySelector<HTMLElement>('[data-k="uploads"]');
    expect(rightRow?.querySelector('.side-ind-left')?.getAttribute('aria-hidden')).toBe('true');
    expect(rightRow?.querySelector('.side-ind-right')?.getAttribute('aria-hidden')).toBeNull();
    expect(rightRow?.querySelector('.side-count')?.getAttribute('aria-hidden')).toBe('true');
    expect(rightSide?.querySelector('.side-group .side-count')?.getAttribute('aria-hidden')).toBeNull();

    const cleanCtx = makeCtx({ indicator: 'right-clean' });
    expect(page.value?.('indicator', cleanCtx.view)).toBe('right-clean');
    render(root, page.stage(cleanCtx));
    expect(root.querySelector('.side')?.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('right-clean');
    expect(root.querySelector('.side-group .side-count')).not.toBeNull();
    page.close?.();
  });

  it('defines 3-mode sidebar indicator CSS invariants in primitives.css and surfaces.css', () => {
    const primitives = readFileSync(resolve(process.cwd(), 'src/web/primitives.css'), 'utf8');
    expect(primitives).toContain('.as-sb-right-ind');
    expect(primitives).toMatch(/\.as-sb-left-slot\s*\{[^}]*justify-content:\s*flex-start;[^}]*min-width:\s*16px;[^}]*flex:\s*none;/s);
    expect(primitives).not.toMatch(/\.as-sb-left-slot\s*\{[^}]*(?<!min-)width:\s*16px;/s);
    expect(primitives).toMatch(/\.as-sb-ind\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;[^}]*flex:\s*none;/s);
    expect(primitives).not.toMatch(/\[data-as-sidebar-indicator="left"\] \.as-sb-left-slot \.as-sb-ind\s*\{[^}]*visibility:\s*visible;/s);
    expect(primitives).toContain('[data-as-sidebar-indicator="right"] .as-sb-left-slot .as-sb-ind');
    expect(primitives).toContain('[data-as-sidebar-indicator="right-clean"] .as-sb-left-slot .as-sb-ind');
    expect(primitives).toMatch(/\[data-as-sidebar-indicator="right"\] \.as-sb-left-slot \.as-sb-ind,\s*\[data-as-sidebar-indicator="right-clean"\] \.as-sb-left-slot \.as-sb-ind\s*\{[^}]*visibility:\s*hidden;[^}]*pointer-events:\s*none;/s);
    expect(primitives).not.toMatch(/\[data-as-sidebar-indicator="right"\] \.as-sb-left-slot \.as-sb-ind,\s*\[data-as-sidebar-indicator="right-clean"\] \.as-sb-left-slot \.as-sb-ind\s*\{[^}]*display:\s*none;/s);
    expect(primitives).toContain('.as-sb-left-slot > .as-sb-chevron');
    expect(primitives).toContain('width: 16px;');
    expect(primitives).toContain('height: 16px;');
    expect(primitives).toContain('[data-as-sidebar-indicator="right-clean"] .as-sb-badge');

    const surfaces = readFileSync(resolve(process.cwd(), 'catalogue/src/surfaces.css'), 'utf8');
    expect(surfaces).toMatch(/\.side \.side-row\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/s);
    expect(surfaces).toMatch(/\.side \.side-title\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;/s);
    expect(surfaces).toMatch(/\.side \.side-ind-left\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;[^}]*flex:\s*none;/s);
    expect(surfaces).not.toMatch(/\.side\[data-as-sidebar-indicator="left"\] \.side-ind-left\s*\{[^}]*visibility:\s*visible;/s);
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="left"] .side-ind-right');
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="right"] .side-ind-left');
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="right-clean"] .side-ind-left');
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator="right"\] \.side-ind-left,\s*\.side\[data-as-sidebar-indicator="right-clean"\] \.side-ind-left\s*\{\s*visibility:\s*hidden;\s*\}/s);
    expect(surfaces).not.toMatch(/\.side\[data-as-sidebar-indicator="right"\] \.side-ind-left,\s*\.side\[data-as-sidebar-indicator="right-clean"\] \.side-ind-left\s*\{\s*display:\s*none;\s*\}/s);
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="right"] .side-ind-right');
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="right-clean"] .side-ind-right');
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="right-clean"] .side-count');
  });
});
