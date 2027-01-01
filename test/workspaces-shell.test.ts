// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  SIDEBAR_COUNTS_ATTR,
  SIDEBAR_INDICATOR_ATTR,
  SIDEBAR_INDICATOR_POSITIONS,
  SIDEBAR_INDICATOR_STACKS,
  SIDEBAR_INDICATOR_STACK_ATTR,
  SIDEBAR_INDICATOR_STYLES,
  SIDEBAR_INDICATOR_STYLE_ATTR,
  applySidebarCountsVisibility,
  applySidebarIndicatorPosition,
  applySidebarIndicatorStack,
  applySidebarIndicatorStyle,
  normalizeSidebarIndicatorPosition,
  normalizeSidebarIndicatorStack,
  normalizeSidebarIndicatorStyle,
} from '../src/index.js';
import { composer, modelSelector } from '../catalogue/src/composer.js';
import { render } from '../catalogue/src/dom.js';
import { DEMO } from '../catalogue/src/overlay.js';
import type { Ctx } from '../catalogue/src/page.js';
import { workspacePage } from '../catalogue/src/pages/workspace.js';
import { ICON_PATHS } from '../catalogue/src/preview/icons.js';
import { NO_TWEAKS } from '../catalogue/src/theme.js';
import { ThreadList, sortAttentionKinds } from '../catalogue/src/workspace.js';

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
        frame: 'desktop', width: 1280, height: null, zoom: 'fit', tweaks: NO_TWEAKS,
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
      frame: 'desktop', width: 1280, height: null, zoom: 'fit', tweaks: NO_TWEAKS,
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

  it('exports sidebar indicator, counts, style, and stack helpers and applies normalized attribute values', () => {
    expect(SIDEBAR_INDICATOR_POSITIONS).toEqual(['left', 'right']);
    expect(SIDEBAR_INDICATOR_STYLES).toEqual(['icons', 'dots']);
    expect(SIDEBAR_INDICATOR_STACKS).toEqual(['stagger', 'single']);
    expect(SIDEBAR_INDICATOR_ATTR).toBe('data-as-sidebar-indicator');
    expect(SIDEBAR_COUNTS_ATTR).toBe('data-as-sidebar-counts');
    expect(SIDEBAR_INDICATOR_STYLE_ATTR).toBe('data-as-sidebar-indicator-style');
    expect(SIDEBAR_INDICATOR_STACK_ATTR).toBe('data-as-sidebar-indicator-stack');
    expect(normalizeSidebarIndicatorPosition('left')).toBe('left');
    expect(normalizeSidebarIndicatorPosition('right')).toBe('right');
    expect(normalizeSidebarIndicatorPosition('right-clean')).toBe('right');
    expect(normalizeSidebarIndicatorPosition('unknown')).toBe('right');
    expect(normalizeSidebarIndicatorPosition(null)).toBe('right');
    expect(normalizeSidebarIndicatorPosition(undefined)).toBe('right');
    expect(normalizeSidebarIndicatorPosition(123)).toBe('right');

    expect(normalizeSidebarIndicatorStyle('icons')).toBe('icons');
    expect(normalizeSidebarIndicatorStyle('dots')).toBe('dots');
    expect(normalizeSidebarIndicatorStyle('unknown')).toBe('icons');
    expect(normalizeSidebarIndicatorStyle(null)).toBe('icons');

    expect(normalizeSidebarIndicatorStack('stagger')).toBe('stagger');
    expect(normalizeSidebarIndicatorStack('single')).toBe('single');
    expect(normalizeSidebarIndicatorStack('unknown')).toBe('stagger');
    expect(normalizeSidebarIndicatorStack(undefined)).toBe('stagger');

    const el = document.createElement('nav');
    expect(applySidebarIndicatorPosition(el, 'left')).toBe('left');
    expect(el.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('left');
    expect(applySidebarIndicatorPosition(el, 'right')).toBe('right');
    expect(el.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('right');
    expect(applySidebarIndicatorPosition(el, 'invalid' as never)).toBe('right');
    expect(el.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe('right');

    expect(applySidebarIndicatorStyle(el, 'dots')).toBe('dots');
    expect(el.getAttribute(SIDEBAR_INDICATOR_STYLE_ATTR)).toBe('dots');
    expect(applySidebarIndicatorStyle(el, 'icons')).toBe('icons');
    expect(el.getAttribute(SIDEBAR_INDICATOR_STYLE_ATTR)).toBe('icons');
    expect(applySidebarIndicatorStyle(el, 'invalid' as never)).toBe('icons');
    expect(el.getAttribute(SIDEBAR_INDICATOR_STYLE_ATTR)).toBe('icons');

    expect(applySidebarIndicatorStack(el, 'single')).toBe('single');
    expect(el.getAttribute(SIDEBAR_INDICATOR_STACK_ATTR)).toBe('single');
    expect(applySidebarIndicatorStack(el, 'stagger')).toBe('stagger');
    expect(el.getAttribute(SIDEBAR_INDICATOR_STACK_ATTR)).toBe('stagger');
    expect(applySidebarIndicatorStack(el, 'invalid' as never)).toBe('stagger');
    expect(el.getAttribute(SIDEBAR_INDICATOR_STACK_ATTR)).toBe('stagger');

    expect(applySidebarCountsVisibility(el, true)).toBe('show');
    expect(el.getAttribute(SIDEBAR_COUNTS_ATTR)).toBe('show');
    expect(applySidebarCountsVisibility(el, false)).toBe('hide');
    expect(el.getAttribute(SIDEBAR_COUNTS_ATTR)).toBe('hide');
  });

  it('exposes independent indicator, style, stack, and counts controls across combinations and removes thread comment icons', () => {
    const page = workspacePage();
    expect(page.controls?.['indicator']).toEqual({ kind: 'choice', options: ['left', 'right'] });
    expect(page.controls?.['style']).toEqual({ kind: 'choice', options: ['icons', 'dots'] });
    expect(page.controls?.['stack']).toEqual({ kind: 'choice', options: ['stagger', 'single'] });
    expect(page.controls?.['counts']).toEqual({ kind: 'toggle' });

    const root = document.createElement('div');
    const makeCtx = (props: Record<string, string>): Ctx => ({
      view: {
        path: 'workspace', layout: 'studio', look: 'tonal', panes: 'auto', skin: 'demo', mode: 'dark',
        frame: 'desktop', width: 1280, height: null, zoom: 'fit', tweaks: NO_TWEAKS,
        state: 'normal', props,
      },
      tokens: {}, skin: DEMO, go: () => undefined, href: () => '#', redraw: () => undefined, copy: () => undefined,
    });

    const combos = [
      { props: {}, expectedPos: 'right', expectedStyle: 'icons', expectedStack: 'stagger', expectedCounts: false, expectedCountsAttr: 'hide' },
      { props: { indicator: 'left', style: 'dots', stack: 'single', counts: 'false' }, expectedPos: 'left', expectedStyle: 'dots', expectedStack: 'single', expectedCounts: false, expectedCountsAttr: 'hide' },
      { props: { indicator: 'right', style: 'dots', stack: 'stagger', counts: 'true' }, expectedPos: 'right', expectedStyle: 'dots', expectedStack: 'stagger', expectedCounts: true, expectedCountsAttr: 'show' },
      { props: { indicator: 'right', style: 'icons', stack: 'single', counts: 'false' }, expectedPos: 'right', expectedStyle: 'icons', expectedStack: 'single', expectedCounts: false, expectedCountsAttr: 'hide' },
    ];

    for (const { props, expectedPos, expectedStyle, expectedStack, expectedCounts, expectedCountsAttr } of combos) {
      const ctx = makeCtx(props);
      expect(page.value?.('indicator', ctx.view)).toBe(expectedPos);
      expect(page.value?.('style', ctx.view)).toBe(expectedStyle);
      expect(page.value?.('stack', ctx.view)).toBe(expectedStack);
      expect(page.value?.('counts', ctx.view)).toBe(expectedCounts);
      render(root, page.stage(ctx));

      const side = root.querySelector<HTMLElement>('.side');
      expect(side?.getAttribute(SIDEBAR_INDICATOR_ATTR)).toBe(expectedPos);
      expect(side?.getAttribute(SIDEBAR_INDICATOR_STYLE_ATTR)).toBe(expectedStyle);
      expect(side?.getAttribute(SIDEBAR_INDICATOR_STACK_ATTR)).toBe(expectedStack);
      expect(side?.getAttribute(SIDEBAR_COUNTS_ATTR)).toBe(expectedCountsAttr);

      const threadRow = side?.querySelector<HTMLElement>('[data-k="uploads"]');
      expect(threadRow?.querySelector('.side-ind-left')?.getAttribute('aria-hidden')).toBe(expectedPos === 'right' ? 'true' : null);
      expect(threadRow?.querySelector('.side-ind-right')?.getAttribute('aria-hidden')).toBe(expectedPos === 'right' ? null : 'true');
      expect(threadRow?.querySelector('.side-count')?.getAttribute('aria-hidden')).toBe('true');
      expect(side?.querySelector('.side-group .side-count')?.getAttribute('aria-hidden')).toBeNull();

      // Regular thread rows have no leading icon beside the status indicator.
      expect(threadRow?.querySelector('.side-left > .as-icon')).toBeNull();
      expect(side?.querySelector('[data-k="days"] .side-left > .as-icon')).toBeNull();
      expect(side?.querySelector('[data-k="retry"] .side-left > .as-icon')).toBeNull();

      // Top-level Inbox row keeps its leading icon and has no Orchestrators section.
      expect(side?.querySelector('[data-k="inbox"] .side-left > .as-icon')).not.toBeNull();
      expect(side?.querySelector('[data-k="Orchestrators"]')).toBeNull();
      expect(side?.querySelector('[data-k="release"]')).toBeNull();
    }

    page.close?.();
  });

  it('orders sections Inbox, Priority, Projects (with generic project rows), then Snoozed and Settled above Environments', () => {
    const list = new ThreadList(() => undefined, () => undefined);
    const root = list.draw('uploads', 2, () => undefined);
    const groups = root.querySelector('.side-groups');
    expect(groups).not.toBeNull();

    const orderedKeys = [...(groups?.querySelectorAll('[data-k="inbox"], section[data-k]') ?? [])].map((el) =>
      el.getAttribute('data-k'),
    );
    expect(orderedKeys).toEqual(['inbox', 'Priority', 'Projects', 'Snoozed', 'Settled']);

    // Bottom container wraps Snoozed and Settled right above Environments.
    const bottomKeys = [...(root.querySelectorAll('.side-groups-bottom > section[data-k]') ?? [])].map((el) =>
      el.getAttribute('data-k'),
    );
    expect(bottomKeys).toEqual(['Snoozed', 'Settled']);
    expect(root.querySelector('.side-hosts')?.getAttribute('aria-label')).toBe('Environments');
    expect(root.querySelector('[data-k="Orchestrators"]')).toBeNull();

    // Projects contains expandable generic project rows with their own icons.
    const projectIds = [...(root.querySelectorAll('#threads-Projects .side-project') ?? [])].map((el) =>
      el.getAttribute('data-k'),
    );
    expect(projectIds).toEqual(['project-api-gateway', 'project-web-app', 'project-docs-site']);
    const apiBtn = root.querySelector<HTMLButtonElement>('[aria-controls="threads-project-api-gateway"]');
    expect(apiBtn?.getAttribute('aria-expanded')).toBe('true');
    apiBtn?.click();
    const afterToggle = list.draw('uploads', 2, () => undefined);
    expect(afterToggle.querySelector('[aria-controls="threads-project-api-gateway"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(afterToggle.querySelector('#threads-project-api-gateway')?.hasAttribute('hidden')).toBe(true);
  });

  it('uses hover-swap leading chevrons with non-interactive Projects label, distinct project app icons, and stackable attention icons', () => {
    const list = new ThreadList(() => undefined, () => undefined);
    const root = list.draw('uploads', 2, () => undefined);

    // Projects section title is a quiet non-interactive heading with no chevron or hover button.
    const projectsSection = root.querySelector('section[data-k="Projects"]');
    const projectsTitle = projectsSection?.querySelector('.side-section-title');
    expect(projectsSection?.getAttribute('aria-labelledby')).toBe('side-projects-heading');
    expect(projectsTitle?.tagName).toBe('H3');
    expect(projectsTitle?.id).toBe('side-projects-heading');
    expect(projectsTitle?.textContent?.trim()).toBe('Projects');
    expect(projectsTitle?.querySelector('.as-icon, svg, button')).toBeNull();
    expect(projectsSection?.querySelector('.side-group')).toBeNull();

    const groupButtons = [...root.querySelectorAll<HTMLButtonElement>('.side-group')];
    expect(groupButtons.map((btn) => btn.querySelector('.side-group-label')?.textContent)).toEqual([
      'Priority',
      'Snoozed',
      'Settled',
    ]);
    for (const btn of groupButtons) {
      expect(btn.classList.contains('as-sb-toggle')).toBe(true);
      // Group labels sit flush left (no leading hover-swap icon/chevron).
      expect(btn.firstElementChild?.classList.contains('side-group-label')).toBe(true);
      expect(btn.querySelector('.side-lead-swap')).toBeNull();
      // Trailing chevron sits on the right (after label and count).
      const chevron = btn.lastElementChild;
      expect(chevron?.classList.contains('side-group-chevron')).toBe(true);
      expect(chevron?.querySelector('.as-icon')).not.toBeNull();
    }

    const projectButtons = [...root.querySelectorAll<HTMLButtonElement>('.side-project-row')];
    expect(projectButtons.length).toBe(3);
    for (const btn of projectButtons) {
      expect(btn.classList.contains('as-sb-toggle')).toBe(true);
      const swap = btn.firstElementChild;
      expect(swap?.classList.contains('side-lead-swap')).toBe(true);
      expect(swap?.querySelector('.side-lead-icon .side-project-icon')).not.toBeNull();
      expect(swap?.querySelector('.side-lead-chevron .as-icon')).not.toBeNull();
      // Last element should never be a chevron icon.
      expect(btn.lastElementChild?.classList.contains('as-icon')).toBe(false);
    }

    // Distinct custom inline SVG app/repo badges with CSP-safe CSS custom properties on each project row.
    const projectIcons = [...root.querySelectorAll<HTMLElement>('.side-project-row .side-project-icon')];
    expect(projectIcons.length).toBe(3);
    const iconPaths = projectIcons.map((el) => el.querySelector('svg path')?.getAttribute('d'));
    expect(new Set(iconPaths).size).toBe(3);
    expect(projectIcons.map((el) => el.getAttribute('data-project-icon'))).toEqual([
      'api-gateway',
      'web-app',
      'docs-site',
    ]);
    const badgeBgs = projectIcons.map((el) => el.style.getPropertyValue('--project-badge-bg'));
    const badgeFgs = projectIcons.map((el) => el.style.getPropertyValue('--project-badge-fg'));
    expect(badgeBgs.every((v) => v.length > 0)).toBe(true);
    expect(badgeFgs.every((v) => v.length > 0)).toBe(true);
    expect(new Set(badgeBgs).size).toBe(3);
    expect(new Set(badgeFgs).size).toBe(3);
    const workspaceSrc = readFileSync(resolve(process.cwd(), 'catalogue/src/workspace.ts'), 'utf8');
    expect(workspaceSrc).not.toMatch(/style:\s*`--project-badge-bg/);
    expect(workspaceSrc).toMatch(/style:\s*\{\s*'--project-badge-bg':\s*project\.badgeBg,\s*'--project-badge-fg':\s*project\.badgeFg\s*\}/);

    // Priority-ordered stacked attention icons on Priority rows.
    expect(sortAttentionKinds(['adr-review', 'ready-for-test', 'question', 'approval'])).toEqual([
      'approval',
      'question',
      'ready-for-test',
      'adr-review',
    ]);
    const uploadsStack = root.querySelector('[data-k="uploads"] .side-ind-left .as-sb-attn-stack');
    expect(uploadsStack?.getAttribute('data-attn-count')).toBe('2');
    expect([...(uploadsStack?.querySelectorAll('[data-attn]') ?? [])].map((el) => el.getAttribute('data-attn'))).toEqual([
      'question',
      'ready-for-test',
    ]);
    expect(uploadsStack?.getAttribute('aria-label')).toContain('Ready for test');
    expect(uploadsStack?.getAttribute('aria-label')).toContain('Question prompt');

    const daysStack = root.querySelector('[data-k="days"] .side-ind-left .as-sb-attn-stack');
    expect(daysStack?.getAttribute('data-attn-count')).toBe('2');
    expect([...(daysStack?.querySelectorAll('[data-attn]') ?? [])].map((el) => el.getAttribute('data-attn'))).toEqual([
      'approval',
      'adr-review',
    ]);

    // Single-state attention rows.
    expect(root.querySelector('[data-k="retry"] .side-ind-left [data-attn="approval"]')).not.toBeNull();
    expect(root.querySelector('[data-k="docs"] .side-ind-left [data-attn="adr-review"]')).not.toBeNull();
    expect(root.querySelector('[data-k="rate-limit"] .side-ind-left [data-attn="ready-for-test"]')).not.toBeNull();
  });

  it('aligns Inbox, section headers, and project rows with identical padding-inline and gap in CSS', () => {
    const primitives = readFileSync(resolve(process.cwd(), 'src/web/primitives.css'), 'utf8');
    expect(primitives).toContain('.as-sb-lead-swap');
    expect(primitives).toContain('.as-sb-toggle:is(:hover, :focus-visible) .as-sb-lead-swap > .as-sb-lead-icon');
    expect(primitives).toContain('.as-sb-attn-stack');
    expect(primitives).toContain('.as-sb-attn-icon[data-attn="ready-for-test"]');
    expect(primitives).toContain('.as-sb-attn-icon[data-attn="adr-review"]');
    expect(primitives).toContain('.as-sb-attn-icon[data-attn="question"]');
    expect(primitives).toContain('.as-sb-attn-icon[data-attn="approval"]');

    const surfaces = readFileSync(resolve(process.cwd(), 'catalogue/src/surfaces.css'), 'utf8');
    expect(surfaces).toMatch(/\.side \.side-group\s*\{[^}]*gap:\s*8px;[^}]*padding-inline:\s*8px;/s);
    expect(surfaces).toMatch(/\.side \.side-project-row\s*\{[^}]*gap:\s*8px;[^}]*padding-inline:\s*8px;/s);
    expect(surfaces).toMatch(/\.side \.side-row\s*\{[^}]*gap:\s*8px;[^}]*padding-inline:\s*8px;/s);
  });

  it('collapses individual projects instead of stranding the Projects section on Collapse all groups', () => {
    const list = new ThreadList(() => undefined, () => undefined);
    const root = list.draw('uploads', 2, () => undefined);
    root.querySelector<HTMLButtonElement>('[aria-label="Collapse all groups"]')?.click();
    const collapsed = list.draw('uploads', 2, () => undefined);

    expect(collapsed.querySelector('#threads-Priority')?.hasAttribute('hidden')).toBe(true);
    expect(collapsed.querySelector('#threads-Snoozed')?.hasAttribute('hidden')).toBe(true);
    expect(collapsed.querySelector('#threads-Settled')?.hasAttribute('hidden')).toBe(true);
    expect(collapsed.querySelector('#threads-Projects')?.hasAttribute('hidden')).toBe(false);
    for (const id of ['api-gateway', 'web-app', 'docs-site']) {
      expect(collapsed.querySelector(`[aria-controls="threads-project-${id}"]`)?.getAttribute('aria-expanded')).toBe('false');
      expect(collapsed.querySelector(`#threads-project-${id}`)?.hasAttribute('hidden')).toBe(true);
    }

    collapsed.querySelector<HTMLButtonElement>('[aria-label="Expand all groups"]')?.click();
    const expanded = list.draw('uploads', 2, () => undefined);
    expect(expanded.querySelector('#threads-Priority')?.hasAttribute('hidden')).toBe(false);
    expect(expanded.querySelector('#threads-Projects')?.hasAttribute('hidden')).toBe(false);
    for (const id of ['api-gateway', 'web-app', 'docs-site']) {
      expect(expanded.querySelector(`[aria-controls="threads-project-${id}"]`)?.getAttribute('aria-expanded')).toBe('true');
      expect(expanded.querySelector(`#threads-project-${id}`)?.hasAttribute('hidden')).toBe(false);
    }
  });

  it('collapses left indicator slot and empty left wrapper with display: none in primitives.css and surfaces.css', () => {
    const primitives = readFileSync(resolve(process.cwd(), 'src/web/primitives.css'), 'utf8');
    expect(primitives).toContain('.as-sb-right-ind');
    expect(primitives).toMatch(/\.as-sb-left-slot\s*\{[^}]*justify-content:\s*flex-start;[^}]*min-width:\s*0;[^}]*flex:\s*none;/s);
    expect(primitives).not.toMatch(/\.as-sb-left-slot\s*\{[^}]*min-width:\s*16px;/s);
    expect(primitives).toMatch(/\.as-sb-ind\s*\{[^}]*display:\s*none;[^}]*min-width:\s*16px;[^}]*height:\s*16px;[^}]*flex:\s*0 0 auto;/s);
    expect(primitives).not.toMatch(/\.as-sb-ind\s*\{[^}]*(?<!min-)width:\s*16px;/s);
    expect(primitives).toMatch(/\.as-sb-badge\s*\{[^}]*display:\s*none;/s);
    expect(primitives).toMatch(/\.as-sb-right-ind\s*\{[^}]*display:\s*inline-flex;[^}]*min-width:\s*16px;[^}]*height:\s*16px;/s);
    expect(primitives).toMatch(/\.as-sb-left-slot:not\(:has\(> :not\(\.as-sb-ind\)\)\)\s*\{\s*display:\s*none;/s);
    expect(primitives).toMatch(/\[data-as-sidebar-indicator="left"\] \.as-sb-left-slot \.as-sb-ind,\s*\[data-as-sidebar-indicator="left"\] \.as-sb-ind\s*\{\s*display:\s*inline-flex;/s);
    expect(primitives).toMatch(/\[data-as-sidebar-indicator="left"\] \.as-sb-left-slot:not\(:empty\)\s*\{\s*display:\s*inline-flex;/s);
    expect(primitives).toMatch(/\[data-as-sidebar-indicator="left"\] \.as-sb-right-ind\s*\{\s*display:\s*none;/s);
    expect(primitives).toMatch(/\[data-as-sidebar-counts="show"\] \.as-sb-badge\s*\{\s*display:\s*inline-flex;/s);
    expect(primitives).toMatch(/\.as-sb-attn-icon\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;[^}]*border:\s*0;[^}]*transition:\s*margin-inline-start 140ms ease;/s);
    expect(primitives).not.toMatch(/\.as-sb-attn-icon\s*\{[^}]*box-shadow:\s*0 0 0 1\.5px/s);
    expect(primitives).toMatch(/\.as-sb-attn-icon \+ \.as-sb-attn-icon\s*\{\s*margin-inline-start:\s*-6px;\s*\}/s);
    expect(primitives).toMatch(/\.as-sb-attn-stack:hover \.as-sb-attn-icon \+ \.as-sb-attn-icon,[\s\S]*?margin-inline-start:\s*2px;/);
    expect(primitives).toMatch(/\.as-sb-row:hover \.as-sb-attn-icon \+ \.as-sb-attn-icon,[\s\S]*?margin-inline-start:\s*2px;/);
    expect(primitives).toMatch(/\.as-sb-attn-icon svg\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/s);
    expect(primitives).toMatch(/\.as-sb-ind \.as-mark,\s*\.as-sb-right-ind \.as-mark\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/s);
    expect(primitives).toMatch(/\.as-sb-ind \.as-mark\[data-shape='check'\],\s*\.as-sb-right-ind \.as-mark\[data-shape='check'\]\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/s);
    expect(primitives).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.as-sb-attn-icon\s*\{\s*transition:\s*none;/s);
    expect(primitives).toContain('[data-as-sidebar-indicator-style="dots"] .as-sb-attn-icon');
    expect(primitives).toMatch(/\[data-as-sidebar-indicator-style="dots"\] \.as-sb-attn-icon\s*\{[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/s);
    expect(primitives).toMatch(/\[data-as-sidebar-indicator-style="dots"\] \.as-sb-attn-icon \+ \.as-sb-attn-icon\s*\{\s*margin-inline-start:\s*-4px;\s*\}/s);
    expect(primitives).toMatch(/\[data-as-sidebar-indicator-style="dots"\] \.as-sb-attn-stack:hover \.as-sb-attn-icon \+ \.as-sb-attn-icon,[\s\S]*?margin-inline-start:\s*3px;/);
    expect(primitives).toMatch(/\[data-as-sidebar-indicator-style="dots"\] \.as-sb-ind \.as-mark\[data-shape='check'\],[\s\S]*?background:\s*transparent;/);
    expect(primitives).toContain('[data-as-sidebar-indicator-stack="single"] .as-sb-attn-stack');
    expect(primitives).toMatch(/\[data-as-sidebar-indicator="right"\] \.as-sb-left-slot \.as-sb-ind,[\s\S]*?display:\s*none;/);
    expect(primitives).not.toMatch(/\[data-as-sidebar-indicator="right"\] \.as-sb-left-slot \.as-sb-ind\s*\{[^}]*visibility:\s*hidden;/s);
    expect(primitives).toContain('[data-as-sidebar-indicator="right"] .as-sb-left-slot:not(:has(> :not(.as-sb-ind)))');
    expect(primitives).toContain('[data-as-sidebar-indicator="right-clean"] .as-sb-right-ind');
    expect(primitives).toContain('[data-as-sidebar-indicator="right-clean"]:not([data-as-sidebar-counts="show"]) .as-sb-badge');
    expect(primitives).toContain('.as-sb-left-slot > .as-sb-chevron');
    expect(primitives).toContain('[data-as-sidebar-counts="hide"] .as-sb-badge');

    const surfaces = readFileSync(resolve(process.cwd(), 'catalogue/src/surfaces.css'), 'utf8');
    expect(surfaces).toMatch(/\.side \.side-row\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/s);
    expect(surfaces).toMatch(/\.side \.side-title\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;/s);
    expect(surfaces).toMatch(/\.side \.side-ind-left\s*\{[^}]*min-width:\s*16px;[^}]*height:\s*16px;[^}]*flex:\s*0 0 auto;/s);
    expect(surfaces).toMatch(/\.side \.as-sb-attn-icon\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;[^}]*border:\s*0;[^}]*transition:\s*margin-inline-start 140ms ease;/s);
    expect(surfaces).not.toMatch(/\.side \.as-sb-attn-icon\s*\{[^}]*box-shadow:\s*0 0 0 1\.5px/s);
    expect(surfaces).toMatch(/\.side \.as-sb-attn-icon \+ \.as-sb-attn-icon\s*\{\s*margin-inline-start:\s*-6px;\s*\}/s);
    expect(surfaces).toMatch(/\.side \.as-sb-attn-stack:hover \.as-sb-attn-icon \+ \.as-sb-attn-icon,[\s\S]*?margin-inline-start:\s*2px;/);
    expect(surfaces).toMatch(/\.side \.side-row:hover \.as-sb-attn-icon \+ \.as-sb-attn-icon,[\s\S]*?margin-inline-start:\s*2px;/);
    expect(surfaces).toMatch(/\.side \.as-sb-attn-icon svg\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/s);
    expect(surfaces).toMatch(/\.side \.as-sb-ind \.as-mark,\s*\.side \.as-sb-right-ind \.as-mark\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/s);
    expect(surfaces).toMatch(/\.side \.as-mark\[data-shape='check'\]\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/s);
    expect(surfaces).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.side \.as-sb-attn-icon\s*\{\s*transition:\s*none;/s);
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator-style="dots"\] \.as-sb-attn-icon\s*\{[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/s);
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator-style="dots"\] \.as-sb-attn-icon \+ \.as-sb-attn-icon\s*\{\s*margin-inline-start:\s*-4px;\s*\}/s);
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator-style="dots"\] \.as-sb-attn-stack:hover \.as-sb-attn-icon \+ \.as-sb-attn-icon,[\s\S]*?margin-inline-start:\s*3px;/);
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator-style="dots"\] \.as-sb-ind \.as-mark\[data-shape='check'\],[\s\S]*?background:\s*transparent;/);
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator="left"\] \.side-project-threads \.side-left\s*\{\s*min-width:\s*16px;\s*width:\s*auto;\s*flex:\s*0 0 auto;/s);
    expect(surfaces).not.toMatch(/\.side :is\([^)]*\.side-group:hover[^)]*\)/);
    expect(surfaces).toMatch(/\.side \.side-group:hover\s*\{[^}]*background:\s*transparent;/s);
    expect(surfaces).toMatch(/\.side \.side-group-chevron\s*\{[^}]*margin-inline-start:\s*auto;/s);
    expect(surfaces).toMatch(/\.side \.side-section-title\s*\{[^}]*font-size:\s*11px;[^}]*color:\s*var\(--as-text-muted\);[^}]*cursor:\s*default;/s);
    expect(surfaces).toMatch(/\.side \.side-section-title:hover\s*\{[^}]*background:\s*transparent;/s);
    expect(surfaces).toContain('.side[data-as-sidebar-indicator-style="dots"] .as-sb-attn-icon');
    expect(surfaces).toContain('.side[data-as-sidebar-indicator-stack="single"] .as-sb-attn-stack');
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator="right"\] \.side-project-threads \.side-row\s*\{\s*padding-inline-start:\s*32px;\s*\}/);
    expect(surfaces).toMatch(/\.side \.side-group:focus-visible,[\s\S]*?outline-offset:\s*calc\(var\(--as-focus-width\) \* -1\);/);
    expect(surfaces).toMatch(/\.side \.side-hosts button\s*\{\s*min-height:\s*26px;\s*padding-inline:\s*8px;\s*gap:\s*8px;\s*\}/);
    expect(surfaces).toMatch(/\.side \.side-hosts button > \.as-icon\s*\{\s*display:\s*inline-flex;\s*align-items:\s*center;\s*justify-content:\s*center;\s*width:\s*16px;\s*height:\s*16px;\s*flex:\s*none;\s*\}/);
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="left"] .side-ind-right');
    expect(surfaces).toMatch(/\.side\[data-as-sidebar-indicator="right"\] \.side-ind-left\s*\{\s*display:\s*none;\s*\}/s);
    expect(surfaces).not.toMatch(/\.side\[data-as-sidebar-indicator="right"\] \.side-ind-left\s*\{\s*visibility:\s*hidden;\s*\}/s);
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="right"] .side-left:not(:has(> :not(.side-ind-left)))');
    expect(surfaces).toContain('.side[data-as-sidebar-indicator="right"] .side-ind-right');
    expect(surfaces).toContain('.side[data-as-sidebar-counts="hide"] .side-count');
    expect(surfaces).not.toContain('right-clean');
  });
});
