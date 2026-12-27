// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  A2UI_CATALOG_ID,
  A2UI_STATUS_VIEW_COMPONENT,
  AG_UI_RENDER_EVENT_NAME,
  STATUS_VIEW_SCHEMA_ID,
  createStatusViewRenderer,
  extractStatusViewSpecV1,
  isSafeStatusViewHttpUrl,
  isStatusViewSpecV1,
  renderOpenUiSurfaceDocument,
  renderStatusViewHtml,
  toA2uiStatusViewMessages,
  toAgUiStatusViewEvents,
  validateStatusViewSpecV1,
  type StatusViewSpecV1,
} from '../src/index.js';
import { StatusView } from '../src/react/index.js';

const VECTORS_PATH = resolve(process.cwd(), 'vectors/status-view.json');

interface VectorCase {
  readonly name: string;
  readonly expect_ok: boolean;
  readonly input: unknown;
}

function loadVectors(): readonly VectorCase[] {
  const raw = readFileSync(VECTORS_PATH, 'utf8');
  const parsed = JSON.parse(raw) as { cases: VectorCase[] };
  return parsed.cases;
}

function sampleSpec(): StatusViewSpecV1 {
  const validCase = loadVectors().find((c) => c.expect_ok);
  if (!validCase) throw new Error('missing valid vector');
  return validCase.input as StatusViewSpecV1;
}

describe('status-view.v1 contract & parity vectors', () => {
  it('matches every shared parity vector in vectors/status-view.json', () => {
    const cases = loadVectors();
    expect(cases.length).toBeGreaterThanOrEqual(8);
    for (const c of cases) {
      const res = validateStatusViewSpecV1(c.input);
      expect(res.ok, `vector ${c.name}`).toBe(c.expect_ok);
      expect(isStatusViewSpecV1(c.input), `guard ${c.name}`).toBe(c.expect_ok);
    }
  });

  it('enforces strict http/https URL validation for href and icon_url', () => {
    expect(isSafeStatusViewHttpUrl('https://example.org/a')).toBe(true);
    expect(isSafeStatusViewHttpUrl('http://example.org/a')).toBe(true);
    expect(isSafeStatusViewHttpUrl('mailto:user@example.org')).toBe(false);
    expect(isSafeStatusViewHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeStatusViewHttpUrl('data:image/svg+xml,<svg/>')).toBe(false);
    expect(isSafeStatusViewHttpUrl('https://ex\uFEFFample.org/a')).toBe(false);
    expect(isSafeStatusViewHttpUrl('https://us\u00A0er@example.org/')).toBe(false);
  });

  it('deterministically extracts StatusViewSpecV1 from direct, MCP dual-content, A2UI, and AG-UI envelopes', () => {
    const spec = sampleSpec();
    expect(extractStatusViewSpecV1(spec)?.surface_id).toBe(spec.surface_id);

    const a2ui = toA2uiStatusViewMessages(spec);
    expect(extractStatusViewSpecV1(a2ui)?.surface_id).toBe(spec.surface_id);

    const agui = toAgUiStatusViewEvents(spec);
    expect(extractStatusViewSpecV1(agui)?.surface_id).toBe(spec.surface_id);
    expect(extractStatusViewSpecV1(agui[0])?.surface_id).toBe(spec.surface_id);
    expect(extractStatusViewSpecV1(agui[1])?.surface_id).toBe(spec.surface_id);

    const mcpDual = {
      structuredContent: {
        schema: STATUS_VIEW_SCHEMA_ID,
        surface_id: spec.surface_id,
        spec,
        a2ui,
        agui,
      },
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            schema: STATUS_VIEW_SCHEMA_ID,
            surface_id: spec.surface_id,
            spec,
          }),
        },
      ],
    };
    expect(extractStatusViewSpecV1(mcpDual)?.surface_id).toBe(spec.surface_id);

    // Content-only fallback when structuredContent is absent
    const mcpTextOnly = {
      content: mcpDual.content,
    };
    expect(extractStatusViewSpecV1(mcpTextOnly)?.surface_id).toBe(spec.surface_id);

    // Zero heuristic sniffing on arbitrary objects
    expect(extractStatusViewSpecV1({ title: 'Not a status view', sections: [] })).toBeNull();
    expect(extractStatusViewSpecV1('plain text')).toBeNull();
  });

  it('rejects tree depth exceeding maxTreeDepth (16)', () => {
    type Node = { id: string; label: string; children?: Node[] };
    let leaf: Node = { id: 'n-17', label: 'Level 17' };
    for (let d = 16; d >= 1; d -= 1) {
      leaf = { id: `n-${d}`, label: `Level ${d}`, children: [leaf] };
    }
    const res = validateStatusViewSpecV1({
      schema: STATUS_VIEW_SCHEMA_ID,
      surface_id: 'deep-tree',
      title: 'Deep',
      sections: [{ kind: 'tree', id: 'tr', nodes: [leaf] }],
    });
    expect(res.ok).toBe(false);
  });
});

describe('status-view A2UI, AG-UI, and OpenUI adapters', () => {
  it('emits valid A2UI messages and applies image origin policy', () => {
    const spec = sampleSpec();
    // Default image policy blocks external icon_url
    const blockedMsgs = toA2uiStatusViewMessages(spec);
    expect(blockedMsgs).toHaveLength(3);
    const surfaceUpdate = blockedMsgs[0];
    expect(surfaceUpdate && 'surfaceUpdate' in surfaceUpdate).toBe(true);
    if (surfaceUpdate && 'surfaceUpdate' in surfaceUpdate) {
      expect(surfaceUpdate.surfaceUpdate.components[0]?.component).toHaveProperty(
        A2UI_STATUS_VIEW_COMPONENT,
      );
    }
    const dataModel = blockedMsgs[1];
    if (dataModel && 'dataModelUpdate' in dataModel) {
      const transported = dataModel.dataModelUpdate.contents['spec'] as StatusViewSpecV1;
      const treeSec = transported.sections[0];
      if (treeSec?.kind === 'tree') {
        expect(treeSec.nodes[0]?.icon_url).toBeUndefined();
      }
    }
    const begin = blockedMsgs[2];
    if (begin && 'beginRendering' in begin) {
      expect(begin.beginRendering.catalogId).toBe(A2UI_CATALOG_ID);
    }

    // Allowed origin preserves icon_url
    const allowedMsgs = toA2uiStatusViewMessages(spec, {
      allowedImageOrigins: ['https://example.org'],
    });
    const allowedModel = allowedMsgs[1];
    if (allowedModel && 'dataModelUpdate' in allowedModel) {
      const transported = allowedModel.dataModelUpdate.contents['spec'] as StatusViewSpecV1;
      const treeSec = transported.sections[0];
      if (treeSec?.kind === 'tree') {
        expect(treeSec.nodes[0]?.icon_url).toBe('https://example.org/icons/surfaces.svg');
      }
    }
  });

  it('emits valid AG-UI STATE_SNAPSHOT and CUSTOM agent-surfaces.render events', () => {
    const spec = sampleSpec();
    const events = toAgUiStatusViewEvents(spec, {
      allowedImageOrigins: ['https://example.org'],
    });
    expect(events).toHaveLength(2);
    expect(events[0]?.type).toBe('STATE_SNAPSHOT');
    expect(events[1]?.type).toBe('CUSTOM');
    if (events[1]?.type === 'CUSTOM') {
      expect(events[1].name).toBe(AG_UI_RENDER_EVENT_NAME);
      expect(events[1].value['schema']).toBe(STATUS_VIEW_SCHEMA_ID);
    }
  });

  it('renders escaped, script-free OpenUI HTML fallback with --as-* tokens', () => {
    const spec: StatusViewSpecV1 = {
      ...sampleSpec(),
      title: 'Status <script>alert(1)</script>',
    };
    const html = renderOpenUiSurfaceDocument(spec, {
      theme: 'dark',
      allowedImageOrigins: ['https://example.org'],
    });
    expect(html).toContain('data-openui-schema="agent-surfaces.status-view.v1"');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('referrerpolicy="no-referrer"');
    expect(html).toContain('8 / 12 tasks');

    const directHtml = renderStatusViewHtml(spec);
    expect(directHtml).not.toContain('<img ');
  });
});

describe('status-view Web DOM and React renderers', () => {
  it('renders all 4 section types, handles sorting, tree collapse, and link/thread callbacks safely', () => {
    const onOpenLink = vi.fn();
    const onOpenThread = vi.fn();
    const onAction = vi.fn();

    const controller = createStatusViewRenderer({
      theme: 'dark',
      allowedImageOrigins: ['https://example.org'],
      onOpenLink,
      onOpenThread,
      onAction,
    });
    const spec = sampleSpec();
    controller.update(spec);

    const root = controller.element;
    expect(root.getAttribute('data-as-surface-schema')).toBe(STATUS_VIEW_SCHEMA_ID);
    expect(root.querySelector('.as-sv-title')?.textContent).toBe('Workspace Status Breakdown');
    expect(root.querySelectorAll('.as-sv-metric')).toHaveLength(2);
    expect(root.querySelectorAll('.as-sv-section')).toHaveLength(4);

    // Icon renders with referrerpolicy="no-referrer"
    const icon = root.querySelector('img.as-sv-icon');
    expect(icon?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(icon?.getAttribute('src')).toBe('https://example.org/icons/surfaces.svg');

    // Tree toggle collapses children
    expect(root.querySelectorAll('[role="treeitem"]')).toHaveLength(2);
    const toggle = root.querySelector<HTMLButtonElement>('.as-sv-tree-toggle');
    toggle?.click();
    expect(root.querySelectorAll('[role="treeitem"]')).toHaveLength(1);

    // Thread button triggers callback without placing custom scheme into <a href>
    const threadBtn = root.querySelector<HTMLButtonElement>('.as-sv-action-btn');
    threadBtn?.click();
    expect(onOpenThread).toHaveBeenCalledWith('thread://workspace/surfaces-orch', {
      sectionId: 'sec-tree',
      itemId: 'proj-1',
    });

    // Link click triggers onOpenLink
    const link = root.querySelector<HTMLAnchorElement>('a.as-sv-link');
    link?.click();
    expect(onOpenLink).toHaveBeenCalledWith('https://example.org/projects/surfaces', {
      sectionId: 'sec-tree',
      itemId: 'proj-1',
    });

    // Sort button toggles aria-sort
    const sortBtn = root.querySelector<HTMLButtonElement>('.as-sv-sort-btn');
    sortBtn?.click();
    const sortedTh = root.querySelector('th[aria-sort="ascending"]');
    expect(sortedTh).not.toBeNull();

    // Donut chart renders SVG and legend
    expect(root.querySelector('[data-chart-type="donut"] svg')).not.toBeNull();
    expect(root.querySelectorAll('.as-sv-chart-legend-item')).toHaveLength(3);

    controller.destroy();
    expect(root.childNodes).toHaveLength(0);
  });

  it('renders React StatusView wrapper cleanly on SSR', () => {
    const markup = renderToStaticMarkup(createElement(StatusView, { spec: sampleSpec(), theme: 'dark' }));
    expect(markup).toContain('data-as-react-status-view="true"');
  });

  it('replaces React image policy atomically when props are removed', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const spec = sampleSpec();

    act(() => {
      root.render(createElement(StatusView, { spec }));
    });
    expect(host.querySelectorAll('img')).toHaveLength(0);

    act(() => {
      root.render(
        createElement(StatusView, {
          spec,
          allowedImageOrigins: ['https://example.org'],
        }),
      );
    });
    expect(host.querySelectorAll('img')).toHaveLength(2);

    act(() => {
      root.render(createElement(StatusView, { spec }));
    });
    expect(host.querySelectorAll('img')).toHaveLength(0);

    act(() => {
      root.render(
        createElement(StatusView, {
          spec,
          resolveImageUrl: (url: string) => url,
        }),
      );
    });
    expect(host.querySelectorAll('img')).toHaveLength(2);

    act(() => {
      root.render(
        createElement(StatusView, {
          spec,
          allowedImageOrigins: [],
        }),
      );
    });
    expect(host.querySelectorAll('img')).toHaveLength(0);

    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it('does not preventDefault on React links unless onOpenLink is provided', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const spec = sampleSpec();

    act(() => {
      root.render(createElement(StatusView, { spec }));
    });
    const link1 = host.querySelector<HTMLAnchorElement>('a.as-sv-link');
    expect(link1).not.toBeNull();
    const ev1 = new MouseEvent('click', { bubbles: true, cancelable: true });
    link1!.dispatchEvent(ev1);
    expect(ev1.defaultPrevented).toBe(false);

    const onOpenLink = vi.fn();
    act(() => {
      root.render(createElement(StatusView, { spec, onOpenLink }));
    });
    const link2 = host.querySelector<HTMLAnchorElement>('a.as-sv-link');
    const ev2 = new MouseEvent('click', { bubbles: true, cancelable: true });
    link2!.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(true);
    expect(onOpenLink).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(createElement(StatusView, { spec }));
    });
    const link3 = host.querySelector<HTMLAnchorElement>('a.as-sv-link');
    const ev3 = new MouseEvent('click', { bubbles: true, cancelable: true });
    link3!.dispatchEvent(ev3);
    expect(ev3.defaultPrevented).toBe(false);

    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it('enforces exact extraction identity, MCP text blocks, escaped JSON, and A2UI paths', () => {
    const spec = sampleSpec();

    // Mismatched outer/inner surface_id must be rejected
    expect(
      extractStatusViewSpecV1({
        schema: STATUS_VIEW_SCHEMA_ID,
        surface_id: 'other-surface',
        spec,
      }),
    ).toBeNull();

    // Non-text MCP content block with text field must be rejected
    expect(
      extractStatusViewSpecV1({
        content: [{ type: 'resource', text: JSON.stringify(spec) }],
      }),
    ).toBeNull();

    // Valid MCP text block with escaped hyphen in schema must succeed
    const escapedJson = JSON.stringify(spec).replace(
      'agent-surfaces.status-view.v1',
      'agent\\u002dsurfaces.status-view.v1',
    );
    expect(
      extractStatusViewSpecV1({
        content: [{ type: 'text', text: escapedJson }],
      })?.surface_id,
    ).toBe(spec.surface_id);

    // Unrelated A2UI dataModelUpdate path must be rejected
    const a2uiMsgs = toA2uiStatusViewMessages(spec);
    const badPath = a2uiMsgs.map((m) =>
      'dataModelUpdate' in m
        ? { dataModelUpdate: { ...m.dataModelUpdate, path: '/unrelated' } }
        : m,
    );
    expect(extractStatusViewSpecV1(badPath)).toBeNull();

    // A2UI trims surface_id on sanitizedSpec to match AG-UI
    const padded = { ...spec, surface_id: '  status-projects-001  ' };
    const paddedA2ui = toA2uiStatusViewMessages(padded);
    const dmu = paddedA2ui.find((m) => 'dataModelUpdate' in m);
    expect(dmu && 'dataModelUpdate' in dmu ? dmu.dataModelUpdate.surfaceId : '').toBe('status-projects-001');
    const innerSpec =
      dmu && 'dataModelUpdate' in dmu
        ? (dmu.dataModelUpdate.contents as { spec: StatusViewSpecV1 }).spec
        : null;
    expect(innerSpec?.surface_id).toBe('status-projects-001');
  });

  it('resets state across surfaces, disposes stale listeners, restores focus, and wires progress actions', () => {
    const onAction = vi.fn();

    const specA: StatusViewSpecV1 = {
      ...sampleSpec(),
      surface_id: 'surface-a',
      sections: [
        ...sampleSpec().sections.slice(0, 2),
        {
          kind: 'progress',
          id: 'sec-progress',
          title: 'Delivery Progress',
          items: [
            {
              id: 'p-1',
              label: 'acme/surfaces',
              action_ref: 'open-progress-1',
              progress: { done: 8, total: 12, unit: 'issues' },
            },
          ],
        },
      ],
    };

    const controller = createStatusViewRenderer({ onAction });
    const root = controller.element;
    document.body.appendChild(root);
    controller.update(specA);

    // Progress action_ref button triggers onAction
    const progressActionBtn = root.querySelector<HTMLButtonElement>('.as-sv-progress-item .as-sv-action-btn');
    expect(progressActionBtn).not.toBeNull();
    progressActionBtn!.click();
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actionRef: 'open-progress-1',
        sectionId: 'sec-progress',
        itemId: 'p-1',
      }),
    );
    onAction.mockClear();

    // Retain detached action button reference before re-render
    const staleBtn = progressActionBtn!;

    // Toggle tree node and verify focus is restored to the new toggle button
    const toggleBtn = root.querySelector<HTMLButtonElement>('.as-sv-tree-toggle');
    expect(toggleBtn).not.toBeNull();
    toggleBtn!.focus();
    toggleBtn!.click();
    const afterToggleBtn = root.querySelector<HTMLButtonElement>('.as-sv-tree-toggle');
    const afterTreeItem = root.querySelector<HTMLLIElement>('li[role="treeitem"]');
    expect(afterTreeItem?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(afterToggleBtn);

    // Stale detached button must NOT fire onAction after re-render
    staleBtn.click();
    expect(onAction).not.toHaveBeenCalled();

    // Switching to another surface with same section/node IDs resets collapsed state
    const specB: StatusViewSpecV1 = { ...specA, surface_id: 'surface-b' };
    controller.update(specB);
    const treeItemB = root.querySelector<HTMLLIElement>('li[role="treeitem"]');
    expect(treeItemB?.getAttribute('aria-expanded')).toBe('true');

    // Detached button after destroy must NOT fire onAction
    const actionBtnB = root.querySelector<HTMLButtonElement>('.as-sv-progress-item .as-sv-action-btn');
    controller.destroy();
    actionBtnB?.click();
    expect(onAction).not.toHaveBeenCalled();

    root.remove();
  });

  it('does not duplicate title/subtitle in OpenUI document rendering', () => {
    const spec = sampleSpec();
    const html = renderOpenUiSurfaceDocument(spec);
    const titleMatches = html.match(/Workspace Status Breakdown/g) ?? [];
    const subtitleMatches = html.match(/2 projects · active tasks/g) ?? [];
    // Bare StatusView renders title/subtitle once inside the status-view header
    expect(titleMatches.length).toBe(1);
    expect(subtitleMatches.length).toBe(1);

    // Explicit OpenUI header suppresses duplicate inner status-view header
    const withOuterHeader = renderOpenUiSurfaceDocument(spec, {
      title: 'Outer Title',
      subtitle: 'Outer Subtitle',
    });
    expect(withOuterHeader).toContain('Outer Title');
    expect(withOuterHeader).toContain('Outer Subtitle');
    expect(withOuterHeader).not.toContain('class="as-sv-header"');
  });

  it('applies React spec and image policy atomically across surface switches', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const specWithImages = sampleSpec();
    const imageFreeSpec: StatusViewSpecV1 = {
      schema: STATUS_VIEW_SCHEMA_ID,
      surface_id: 'status-image-free',
      title: 'Image Free',
      sections: [],
    };

    act(() => {
      root.render(createElement(StatusView, { spec: specWithImages }));
    });
    expect(host.querySelectorAll('img')).toHaveLength(0);

    const resolveImageUrl = vi.fn((url: string) => url);
    act(() => {
      root.render(
        createElement(StatusView, {
          spec: imageFreeSpec,
          resolveImageUrl,
        }),
      );
    });
    expect(resolveImageUrl).not.toHaveBeenCalled();
    expect(host.querySelectorAll('img')).toHaveLength(0);

    act(() => {
      root.unmount();
    });
    host.remove();
  });

  it('rejects conflicting surface_id and surfaceId across all envelope wrappers', () => {
    const spec = sampleSpec();

    // Conflicting snake_case and camelCase on direct envelope
    expect(
      extractStatusViewSpecV1({
        schema: STATUS_VIEW_SCHEMA_ID,
        surface_id: spec.surface_id,
        surfaceId: 'conflict-id',
        spec,
      }),
    ).toBeNull();

    // Conflicting camelCase on direct spec
    expect(
      extractStatusViewSpecV1({
        ...spec,
        surfaceId: 'conflict-id',
      }),
    ).toBeNull();

    // Mismatched surface_id inside A2UI dataModelUpdate contents
    expect(
      extractStatusViewSpecV1([
        {
          dataModelUpdate: {
            surfaceId: spec.surface_id,
            path: '/statusView',
            contents: {
              schema: STATUS_VIEW_SCHEMA_ID,
              surface_id: 'wrong-id',
              spec,
            },
          },
        },
      ]),
    ).toBeNull();

    // Mismatched surface_id inside AG-UI CUSTOM value
    expect(
      extractStatusViewSpecV1({
        type: 'CUSTOM',
        name: AG_UI_RENDER_EVENT_NAME,
        value: {
          schema: STATUS_VIEW_SCHEMA_ID,
          surface_id: 'wrong-id',
          spec,
        },
      }),
    ).toBeNull();

    // Mismatched surface_id inside AG-UI STATE_SNAPSHOT entry
    expect(
      extractStatusViewSpecV1({
        type: 'STATE_SNAPSHOT',
        snapshot: {
          surfaces: {
            [spec.surface_id]: {
              schema: STATUS_VIEW_SCHEMA_ID,
              surface_id: 'wrong-id',
              spec,
            },
          },
        },
      }),
    ).toBeNull();
  });

  it('renders with an injected document when global HTMLElement is absent', () => {
    const originalHtmlElement = (globalThis as Record<string, unknown>)['HTMLElement'];
    try {
      (globalThis as Record<string, unknown>)['HTMLElement'] = undefined;
      const controller = createStatusViewRenderer({ document });
      controller.update(sampleSpec());
      expect(controller.element.querySelectorAll('.as-sv-section')).toHaveLength(4);
      controller.destroy();
    } finally {
      (globalThis as Record<string, unknown>)['HTMLElement'] = originalHtmlElement;
    }
  });
});
