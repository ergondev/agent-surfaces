// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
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
});
