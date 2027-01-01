// Dedicated catalogue showcase for the interactive Disk & Partition Planner component.
// Uses strictly generic, infra-agnostic fixture names (node-alpha, node-beta, node-gamma).
import primitives from '../../../src/web/primitives.css?inline';
import {
  GIB,
  MIB,
  renderDiskPartitionPlanner,
  type DiskLayoutSnapshot,
  type DiskPlanExport,
  type DiskPlannerHandle,
  type DiskPlannerSurface,
} from '../../../src/web/disk-planner.js';
import { h } from '../dom.js';
import { history, type Ctx, type Page } from '../page.js';

function attachPlannerSheets(host: HTMLElement): ShadowRoot {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  if (typeof CSSStyleSheet === 'function' && typeof CSSStyleSheet.prototype.replaceSync === 'function' && 'adoptedStyleSheets' in root) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(primitives);
    root.adoptedStyleSheets = [sheet];
  } else {
    let style = root.querySelector<HTMLStyleElement>('style[data-dp-primitives]');
    if (!style) {
      style = host.ownerDocument.createElement('style');
      style.setAttribute('data-dp-primitives', '');
      root.appendChild(style);
    }
    style.textContent = primitives;
  }
  return root;
}

function syncThemeAttributes(host: HTMLElement, plannerEl: HTMLElement, ctx: Ctx): void {
  const mode = ctx.view.mode;
  const scheme = ctx.view.skin === 't3' || ctx.view.skin === 'ergon' || ctx.view.skin === 'demo' ? ctx.view.skin : null;
  const motion = ctx.view.props['lessMotion'] === 'true' ? 'reduced' : null;
  const stageEl = host.closest<HTMLElement>('.stage');
  const contrast = stageEl?.getAttribute('data-as-contrast') ?? ctx.view.props['contrast'] ?? null;
  const transparency = stageEl?.getAttribute('data-as-transparency') ?? ctx.view.props['transparency'] ?? null;

  for (const el of [host, plannerEl]) {
    if (mode) el.setAttribute('data-as-theme', mode);
    else el.removeAttribute('data-as-theme');
    if (scheme) el.setAttribute('data-as-scheme', scheme);
    else el.removeAttribute('data-as-scheme');
    if (contrast) el.setAttribute('data-as-contrast', contrast);
    else el.removeAttribute('data-as-contrast');
    if (motion) el.setAttribute('data-as-motion', motion);
    else el.removeAttribute('data-as-motion');
    if (transparency) el.setAttribute('data-as-transparency', transparency);
    else el.removeAttribute('data-as-transparency');
  }
}

const PRESETS: Readonly<Record<string, DiskLayoutSnapshot>> = {
  cluster: {
    id: 'preset-cluster',
    nodes: [
      {
        id: 'node-alpha',
        name: 'node-alpha',
        role: 'compute',
        disks: [
          {
            id: 'alpha-nvme0',
            device: '/dev/nvme0n1',
            model: 'Generic NVMe Gen4 1TB',
            bus: 'NVMe',
            tableType: 'GPT',
            sizeBytes: 1000 * GIB,
            partitions: [
              {
                id: 'a-efi',
                label: 'EFI',
                device: '/dev/nvme0n1p1',
                fsType: 'vfat',
                mountPoint: '/boot/efi',
                startBytes: 0,
                sizeBytes: 2 * GIB,
                usedBytes: 256 * MIB,
                locked: true,
                lockReason: 'EFI system partition is locked while system firmware references it.',
              },
              {
                id: 'a-root',
                label: 'System Root',
                device: '/dev/nvme0n1p2',
                fsType: 'ext4',
                mountPoint: '/',
                startBytes: 2 * GIB,
                sizeBytes: 240 * GIB,
                usedBytes: 118 * GIB,
              },
              {
                id: 'a-data',
                label: 'Workloads',
                device: '/dev/nvme0n1p3',
                fsType: 'btrfs',
                mountPoint: '/var/lib/workloads',
                startBytes: 342 * GIB,
                sizeBytes: 380 * GIB,
                usedBytes: 210 * GIB,
              },
            ],
          },
          {
            id: 'alpha-sda',
            device: '/dev/sda',
            model: 'Generic SATA SSD 2TB',
            bus: 'SATA',
            tableType: 'GPT',
            sizeBytes: 2000 * GIB,
            partitions: [
              {
                id: 'a-archive',
                label: 'Archive Pool',
                device: '/dev/sda1',
                fsType: 'xfs',
                mountPoint: '/srv/archive',
                startBytes: 0,
                sizeBytes: 1200 * GIB,
                usedBytes: 740 * GIB,
              },
            ],
          },
        ],
      },
      {
        id: 'node-beta',
        name: 'node-beta',
        role: 'storage',
        disks: [
          {
            id: 'beta-nvme0',
            device: '/dev/nvme0n1',
            model: 'Generic NVMe Gen4 1TB',
            bus: 'NVMe',
            tableType: 'GPT',
            sizeBytes: 1000 * GIB,
            partitions: [
              {
                id: 'b-swap',
                label: 'Swap',
                device: '/dev/nvme0n1p1',
                fsType: 'swap',
                mountPoint: 'swap',
                startBytes: 0,
                sizeBytes: 32 * GIB,
                usedBytes: 4 * GIB,
              },
              {
                id: 'b-db',
                label: 'Database',
                device: '/dev/nvme0n1p2',
                fsType: 'zfs',
                mountPoint: '/srv/db',
                startBytes: 32 * GIB,
                sizeBytes: 420 * GIB,
                usedBytes: 280 * GIB,
              },
            ],
          },
        ],
      },
      {
        id: 'node-gamma',
        name: 'node-gamma',
        role: 'replica',
        disks: [
          {
            id: 'gamma-sdb',
            device: '/dev/sdb',
            model: 'Generic SATA SSD 1TB',
            bus: 'SATA',
            tableType: 'GPT',
            sizeBytes: 1000 * GIB,
            partitions: [
              {
                id: 'g-cache',
                label: 'Build Cache',
                device: '/dev/sdb1',
                fsType: 'ext4',
                mountPoint: '/var/cache/build',
                startBytes: 0,
                sizeBytes: 300 * GIB,
                usedBytes: 95 * GIB,
              },
            ],
          },
        ],
      },
    ],
  },
  single: {
    id: 'preset-single',
    nodes: [
      {
        id: 'node-alpha',
        name: 'node-alpha',
        role: 'workstation',
        disks: [
          {
            id: 'single-nvme0',
            device: '/dev/nvme0n1',
            model: 'Generic NVMe 512GB',
            bus: 'NVMe',
            tableType: 'GPT',
            sizeBytes: 512 * GIB,
            partitions: [
              {
                id: 's-efi',
                label: 'EFI',
                device: '/dev/nvme0n1p1',
                fsType: 'vfat',
                mountPoint: '/boot/efi',
                startBytes: 0,
                sizeBytes: 1 * GIB,
                usedBytes: 180 * MIB,
                locked: true,
              },
              {
                id: 's-os',
                label: 'OS',
                device: '/dev/nvme0n1p2',
                fsType: 'ext4',
                mountPoint: '/',
                startBytes: 1 * GIB,
                sizeBytes: 160 * GIB,
                usedBytes: 84 * GIB,
              },
              {
                id: 's-home',
                label: 'Home',
                device: '/dev/nvme0n1p3',
                fsType: 'btrfs',
                mountPoint: '/home',
                startBytes: 240 * GIB,
                sizeBytes: 180 * GIB,
                usedBytes: 112 * GIB,
              },
            ],
          },
        ],
      },
    ],
  },
};

const USAGE_CODE = `import { renderDiskPartitionPlanner, GIB, MIB } from '@ergondev/agent-surfaces';

const planner = renderDiskPartitionPlanner(snapshot, {
  surface: 'card',
  showUsedOverlay: true,
  allowCrossNode: true,
  readOnly: false,
  alignBytes: 1 * MIB,
  onChange: (state) => {
    console.log('Pending ops:', state.operations.length);
  },
  onExportPlan: (plan) => {
    console.log('Exported JSON diff:', plan.diff);
  },
  onApply: async (plan) => {
    console.log('Applied layout:', plan.operationCount, 'ops');
  },
});

container.appendChild(planner.element);`;

export function diskPlannerPage(): Page {
  let handle: DiskPlannerHandle | null = null;
  let mountedEl: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let lastOpCount = 0;
  let lastAppliedSummary = '';
  let lastPreset = '';
  let lastSurface: DiskPlannerSurface = 'card';
  let lastShowUsed = true;
  let lastAllowCross = true;
  let lastReadOnly = false;

  const getPreset = (ctx: Ctx): string => {
    const raw = ctx.view.props['preset'];
    return raw === 'single' ? 'single' : 'cluster';
  };
  const getSurface = (ctx: Ctx): DiskPlannerSurface =>
    ctx.view.props['surface'] === 'plain' ? 'plain' : 'card';
  const getShowUsed = (ctx: Ctx): boolean => ctx.view.props['showUsedOverlay'] !== 'false';
  const getAllowCross = (ctx: Ctx): boolean => ctx.view.props['allowCrossNode'] !== 'false';
  const getReadOnly = (ctx: Ctx): boolean => ctx.view.props['readOnly'] === 'true';

  const updateStatusText = (): void => {
    if (!statusEl) return;
    statusEl.textContent = lastAppliedSummary
      ? lastAppliedSummary
      : `${lastOpCount} pending ${lastOpCount === 1 ? 'operation' : 'operations'}`;
  };

  return {
    area: 'live',
    group: 'Surfaces in the thread',
    label: 'review',
    path: 'surfaces/disk-planner',
    title: 'Disk & Partition Planner',
    summary:
      'Interactive, non-destructive disk and partition planner shown inside a realistic chat feed with a configurable card background block, precision capacity tick-ruler, full-height dual-tone interior fill, padded pending operations list, and Apply alongside Copy JSON.',
    ...history({
      '0.5.0': 'Shown inside a realistic chat transcript feed with a configurable card/plain surface (default card), padded pending operations list, and Apply button with onApply callback alongside Copy JSON.',
    }),
    rules: [
      'Defaults to surface: "card" with an elevated background block, 1px hairline border, subtle radius, and balanced inner padding so the planner stands out inside a chat feed; set surface: "plain" for transparent embedding.',
      'A 5-tick capacity ruler (tabular-nums) sits above each disk bar with hairline ticks at exact 0%–100% positions and zero horizontal overflow.',
      'Full-height dual-tone interior fill distinguishes used content from reclaimable space, with a dashed vertical hairline at the content-floor boundary when partially used.',
      'Resizing is clamped strictly at each partition\'s used-content floor so partitions can never shrink below used bytes.',
      'All resizing and moving happens inline on the disk bars via window-delegated Pointer Events (no inspector panel, no HTML5 draggable).',
      'Pending operations sit inside a padded container with an Apply primary action button (disabled when clean) alongside Undo, Redo, Reset, and Copy JSON.',
      'Locked partitions (for example EFI boot partitions) cannot be resized, moved, or reordered.',
      'Resize handles are keyboard-accessible separators (ArrowLeft/ArrowRight, Shift for larger step) with live region announcements.',
    ],
    wants: 1080,
    controls: {
      preset: { kind: 'choice', options: ['cluster', 'single'] },
      surface: { kind: 'choice', options: ['card', 'plain'] },
      showUsedOverlay: { kind: 'toggle' },
      allowCrossNode: { kind: 'toggle' },
      readOnly: { kind: 'toggle' },
    },
    value(name, view) {
      if (name === 'preset') return view.props['preset'] === 'single' ? 'single' : 'cluster';
      if (name === 'surface') return view.props['surface'] === 'plain' ? 'plain' : 'card';
      if (name === 'showUsedOverlay') return view.props['showUsedOverlay'] !== 'false';
      if (name === 'allowCrossNode') return view.props['allowCrossNode'] !== 'false';
      if (name === 'readOnly') return view.props['readOnly'] === 'true';
      return undefined;
    },
    measured: () =>
      h(
        'span',
        { class: 'on-canvas' },
        lastAppliedSummary || `${lastOpCount} pending ${lastOpCount === 1 ? 'operation' : 'operations'}`,
      ),
    stage() {
      return h(
        'section',
        {
          class: 'thread',
          'data-own': 'disk-planner-feed',
          'data-k': 'disk-planner-feed',
          style: 'width: 100%; min-width: 0; height: auto; min-height: 0; overflow: visible;',
        },
        h(
          'header',
          { class: 'thread-head' },
          h('span', { class: 'thread-title' }, 'Rebalance cluster storage layout'),
          h('span', { class: 'as-status' }, 'Interactive plan'),
        ),
        h(
          'div',
          { class: 'thread-scroll', style: 'overflow: visible;' },
          h(
            'ol',
            { class: 'thread-rows', style: 'list-style: none; margin: 0; padding: var(--as-space-5) var(--as-space-4);' },
            h(
              'li',
              { class: 'msg', 'data-state': 'committed' },
              h(
                'div',
                { class: 'bubble' },
                'Can you show the current partitions across our nodes so I can shrink Workloads and check free space before we rebalance?',
              ),
              h('div', { class: 'msg-line' }, h('span', { class: 'msg-word' }, 'Read in turn')),
            ),
            h(
              'li',
              { class: 'reply' },
              h(
                'p',
                { style: 'margin: 0; color: var(--as-text-primary); line-height: var(--as-line-height-normal);' },
                'Here is the current storage snapshot across the selected nodes. Drag any unlocked partition edge to resize (clamped at used space) or drag a partition body onto an unallocated gap to move it. When you are ready, click Apply to commit the planned layout or Copy JSON to inspect the diff.',
              ),
            ),
            h(
              'li',
              { class: 'part', 'data-wide': '' },
              h('div', {
                'data-own': 'disk-planner-mount',
                'data-k': 'disk-planner-mount',
                style: 'width: 100%; min-width: 0;',
              }),
            ),
            h(
              'li',
              { class: 'reply' },
              h(
                'p',
                {
                  'data-own': 'disk-planner-apply-status',
                  'data-k': 'disk-planner-apply-status',
                  style: 'margin: 0; color: var(--as-text-muted); font-size: var(--as-font-size-xs);',
                },
                lastAppliedSummary || `${lastOpCount} pending ${lastOpCount === 1 ? 'operation' : 'operations'}`,
              ),
            ),
          ),
        ),
      );
    },
    after(stage, next) {
      const mount = stage.matches('[data-own="disk-planner-mount"]')
        ? stage
        : stage.querySelector<HTMLElement>('[data-own="disk-planner-mount"]');
      if (!mount) return;
      statusEl = stage.querySelector<HTMLElement>('[data-own="disk-planner-apply-status"]');
      const presetKey = getPreset(next);
      const surfaceMode = getSurface(next);
      const showUsed = getShowUsed(next);
      const allowCross = getAllowCross(next);
      const readOnly = getReadOnly(next);
      const snapshot = PRESETS[presetKey] ?? PRESETS['cluster']!;

      const handleApply = (plan: DiskPlanExport): void => {
        const committed = handle?.getState().currentSnapshot ?? snapshot;
        lastOpCount = 0;
        lastAppliedSummary = `Applied ${plan.operationCount} ${plan.operationCount === 1 ? 'operation' : 'operations'} to the planned layout.`;
        updateStatusText();
        handle?.update(committed, {
          surface: surfaceMode,
          showUsedOverlay: showUsed,
          allowCrossNode: allowCross,
          readOnly,
        });
        syncThemeAttributes(mount, handle!.element, next);
      };

      if (!handle || mount !== mountedEl) {
        handle?.destroy();
        mountedEl = mount;
        lastPreset = presetKey;
        lastSurface = surfaceMode;
        lastShowUsed = showUsed;
        lastAllowCross = allowCross;
        lastReadOnly = readOnly;
        lastOpCount = 0;
        lastAppliedSummary = '';
        handle = renderDiskPartitionPlanner(snapshot, {
          surface: surfaceMode,
          showUsedOverlay: showUsed,
          allowCrossNode: allowCross,
          readOnly,
          alignBytes: 1 * MIB,
          onChange: (state) => {
            lastOpCount = state.operations.length;
            if (lastOpCount > 0) {
              lastAppliedSummary = '';
            }
            updateStatusText();
          },
          onExportPlan: (plan) => {
            next.copy(JSON.stringify(plan, null, 2), 'disk plan JSON');
          },
          onApply: handleApply,
        });
        const shadow = attachPlannerSheets(mount);
        const existingStyle = shadow.querySelector<HTMLStyleElement>('style[data-dp-primitives]');
        if (existingStyle) {
          shadow.replaceChildren(existingStyle, handle.element);
        } else {
          shadow.replaceChildren(handle.element);
        }
        syncThemeAttributes(mount, handle.element, next);
        updateStatusText();
      } else if (
        presetKey !== lastPreset ||
        surfaceMode !== lastSurface ||
        showUsed !== lastShowUsed ||
        allowCross !== lastAllowCross ||
        readOnly !== lastReadOnly
      ) {
        const snapshotChanged = presetKey !== lastPreset;
        lastPreset = presetKey;
        lastSurface = surfaceMode;
        lastShowUsed = showUsed;
        lastAllowCross = allowCross;
        lastReadOnly = readOnly;
        if (snapshotChanged) {
          lastAppliedSummary = '';
        }
        handle.update(snapshotChanged ? snapshot : handle.getState().currentSnapshot, {
          surface: surfaceMode,
          showUsedOverlay: showUsed,
          allowCrossNode: allowCross,
          readOnly,
          onApply: handleApply,
        });
        syncThemeAttributes(mount, handle.element, next);
        updateStatusText();
      } else {
        syncThemeAttributes(mount, handle.element, next);
        updateStatusText();
      }
    },
    snippets: (ctx) => [
      { title: 'Use it from the package', language: 'ts', text: USAGE_CODE },
      {
        title: 'Current fixture snapshot',
        language: 'json',
        text: JSON.stringify(PRESETS[getPreset(ctx)] ?? PRESETS['cluster'], null, 2),
      },
    ],
    close() {
      handle?.destroy();
      handle = null;
      mountedEl = null;
      statusEl = null;
    },
  };
}
