// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import * as rootExports from '../src/index.js';
import * as webExports from '../src/web/index.js';
import {
  GIB,
  MIB,
  applyMove,
  applyReorder,
  applyResize,
  buildDiskPlanExport,
  clampResizeSize,
  computeDiskSegments,
  computeDiskTotals,
  computeResizeBounds,
  renderDiskPartitionPlanner,
  type DiskLayoutSnapshot,
} from '../src/web/disk-planner.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeFixture(): DiskLayoutSnapshot {
  return {
    id: 'test-layout',
    nodes: [
      {
        id: 'node-01',
        name: 'node-01',
        role: 'compute',
        disks: [
          {
            id: 'd1',
            device: '/dev/nvme0n1',
            model: 'Generic NVMe 500GB',
            bus: 'NVMe',
            tableType: 'GPT',
            sizeBytes: 500 * GIB,
            partitions: [
              {
                id: 'p-efi',
                label: 'EFI',
                fsType: 'vfat',
                mountPoint: '/boot/efi',
                startBytes: 0,
                sizeBytes: 2 * GIB,
                usedBytes: 256 * MIB,
                locked: true,
                lockReason: 'EFI partition is locked.',
              },
              {
                id: 'p-root',
                label: 'Root',
                fsType: 'ext4',
                mountPoint: '/',
                startBytes: 2 * GIB,
                sizeBytes: 100 * GIB,
                usedBytes: 60 * GIB,
              },
              {
                id: 'p-data',
                label: 'Data',
                fsType: 'btrfs',
                mountPoint: '/data',
                startBytes: 150 * GIB,
                sizeBytes: 120 * GIB,
                usedBytes: 40 * GIB,
              },
            ],
          },
          {
            id: 'd2',
            device: '/dev/sda',
            model: 'Generic SATA 1TB',
            bus: 'SATA',
            tableType: 'GPT',
            sizeBytes: 1000 * GIB,
            partitions: [
              {
                id: 'p-archive',
                label: 'Archive',
                fsType: 'xfs',
                mountPoint: '/archive',
                startBytes: 0,
                sizeBytes: 200 * GIB,
                usedBytes: 80 * GIB,
              },
            ],
          },
        ],
      },
      {
        id: 'node-02',
        name: 'node-02',
        role: 'storage',
        disks: [
          {
            id: 'd3',
            device: '/dev/sdb',
            model: 'Generic SATA 500GB',
            bus: 'SATA',
            tableType: 'GPT',
            sizeBytes: 500 * GIB,
            partitions: [
              {
                id: 'p-small-gap-blocker',
                label: 'Ledger',
                fsType: 'zfs',
                mountPoint: '/ledger',
                startBytes: 0,
                sizeBytes: 450 * GIB,
                usedBytes: 200 * GIB,
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('disk-planner exports', () => {
  it('re-exports planner API from src/index.ts and src/web/index.ts', () => {
    expect(rootExports.renderDiskPartitionPlanner).toBe(renderDiskPartitionPlanner);
    expect(webExports.renderDiskPartitionPlanner).toBe(renderDiskPartitionPlanner);
    expect(rootExports.computeDiskSegments).toBe(computeDiskSegments);
    expect(webExports.applyResize).toBe(applyResize);
  });
});

describe('disk-planner pure layout engine', () => {
  it('computes contiguous segments covering [0, disk.sizeBytes] with exact gaps', () => {
    const snap = makeFixture();
    const disk = snap.nodes[0]!.disks[0]!;
    const segments = computeDiskSegments(disk, 'node-01');

    expect(segments.map((s) => s.kind)).toEqual([
      'partition',
      'partition',
      'unallocated',
      'partition',
      'unallocated',
    ]);
    expect(segments[0]!.startBytes).toBe(0);
    expect(segments[segments.length - 1]!.endBytes).toBe(disk.sizeBytes);

    let total = 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      total += seg.sizeBytes;
      if (i > 0) {
        expect(seg.startBytes).toBe(segments[i - 1]!.endBytes);
      }
    }
    expect(total).toBe(disk.sizeBytes);

    const totals = computeDiskTotals(disk);
    expect(totals.totalBytes).toBe(500 * GIB);
    expect(totals.allocatedBytes).toBe(222 * GIB);
    expect(totals.freeBytes).toBe(278 * GIB);
    expect(totals.unallocatedGapCount).toBe(2);
  });

  it('computes exact resize bounds for right and left edges', () => {
    const disk = makeFixture().nodes[0]!.disks[0]!;
    const rightBounds = computeResizeBounds(disk, 'p-root', 'right');
    expect(rightBounds).not.toBeNull();
    expect(rightBounds!.minSizeBytes).toBe(60 * GIB); // usedBytes floor
    expect(rightBounds!.maxSizeBytes).toBe(148 * GIB); // up to p-data start (150G - 2G)

    const leftBounds = computeResizeBounds(disk, 'p-data', 'left');
    expect(leftBounds).not.toBeNull();
    expect(leftBounds!.minSizeBytes).toBe(40 * GIB); // usedBytes floor
    expect(leftBounds!.maxSizeBytes).toBe(168 * GIB); // 120G + 48G gap before p-data
  });

  it('clamps resize strictly at usedBytes floor and rejects strict shrink below used', () => {
    const snap = makeFixture();
    const bounds = computeResizeBounds(snap.nodes[0]!.disks[0]!, 'p-root', 'right')!;
    expect(clampResizeSize(bounds, 10 * GIB)).toBe(60 * GIB);
    expect(clampResizeSize(bounds, 999 * GIB)).toBe(148 * GIB);

    const strictFail = applyResize(snap, {
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 30 * GIB,
      clamp: false,
    });
    expect(strictFail.ok).toBe(false);
    expect(strictFail.validation.code).toBe('below_used');

    const clampedOk = applyResize(snap, {
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 30 * GIB,
      clamp: true,
    });
    expect(clampedOk.ok).toBe(true);
    expect(clampedOk.operation?.after.sizeBytes).toBe(60 * GIB);
    expect(clampedOk.operation?.sizeDeltaBytes).toBe(-40 * GIB);
  });

  it('resizes from the left edge shifting startBytes cleanly without moving endBytes', () => {
    const snap = makeFixture();
    const res = applyResize(snap, {
      partitionId: 'p-data',
      edge: 'left',
      newSizeBytes: 140 * GIB,
      clamp: false,
    });
    expect(res.ok).toBe(true);
    expect(res.operation?.before.startBytes).toBe(150 * GIB);
    expect(res.operation?.after.startBytes).toBe(130 * GIB);
    expect(res.operation!.after.startBytes + res.operation!.after.sizeBytes).toBe(270 * GIB);
  });

  it('rejects resize and move on locked partitions', () => {
    const snap = makeFixture();
    const resizeLocked = applyResize(snap, {
      partitionId: 'p-efi',
      edge: 'right',
      newSizeBytes: 4 * GIB,
    });
    expect(resizeLocked.ok).toBe(false);
    expect(resizeLocked.validation.code).toBe('locked');

    const moveLocked = applyMove(snap, {
      partitionId: 'p-efi',
      targetNodeId: 'node-01',
      targetDiskId: 'd2',
    });
    expect(moveLocked.ok).toBe(false);
    expect(moveLocked.validation.code).toBe('locked');
  });

  it('moves partition within same disk, across disks, and across nodes', () => {
    const snap = makeFixture();

    // Same-disk move of p-root into trailing gap (270G..500G)
    const sameDisk = applyMove(snap, {
      partitionId: 'p-root',
      targetNodeId: 'node-01',
      targetDiskId: 'd1',
      targetStartBytes: 300 * GIB,
    });
    expect(sameDisk.ok).toBe(true);
    expect(sameDisk.operation?.type).toBe('move');

    // Cross-disk migration (node-01 d1 -> node-01 d2)
    const crossDisk = applyMove(snap, {
      partitionId: 'p-data',
      targetNodeId: 'node-01',
      targetDiskId: 'd2',
    });
    expect(crossDisk.ok).toBe(true);
    expect(crossDisk.operation?.type).toBe('migrate_disk');
    expect(crossDisk.snapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-data')).toBeUndefined();
    expect(crossDisk.snapshot.nodes[0]!.disks[1]!.partitions.find((p) => p.id === 'p-data')).toBeDefined();

    // Cross-node migration disabled
    const crossNodeBlocked = applyMove(snap, {
      partitionId: 'p-data',
      targetNodeId: 'node-02',
      targetDiskId: 'd3',
      allowCrossNode: false,
    });
    expect(crossNodeBlocked.ok).toBe(false);
    expect(crossNodeBlocked.validation.code).toBe('cross_node_disabled');

    // Insufficient space on node-02 d3 (only 50G free, p-data is 120G)
    const noSpace = applyMove(snap, {
      partitionId: 'p-data',
      targetNodeId: 'node-02',
      targetDiskId: 'd3',
    });
    expect(noSpace.ok).toBe(false);
    expect(noSpace.validation.code).toBe('insufficient_space');

    // Cross-node migration succeeds when target has enough space
    const crossNodeOk = applyMove(
      {
        ...snap,
        nodes: [
          snap.nodes[0]!,
          {
            ...snap.nodes[1]!,
            disks: [{ ...snap.nodes[1]!.disks[0]!, sizeBytes: 700 * GIB }],
          },
        ],
      },
      {
        partitionId: 'p-data',
        targetNodeId: 'node-02',
        targetDiskId: 'd3',
      },
    );
    expect(crossNodeOk.ok).toBe(true);
    expect(crossNodeOk.operation?.type).toBe('migrate_node');
  });

  it('reorders unlocked partitions and rejects moving locked partitions', () => {
    const snap = makeFixture();
    const lockedFail = applyReorder(snap, {
      diskId: 'd1',
      orderedPartitionIds: ['p-root', 'p-efi', 'p-data'],
    });
    expect(lockedFail.ok).toBe(false);
    expect(lockedFail.validation.code).toBe('locked');

    const ok = applyReorder(snap, {
      diskId: 'd1',
      orderedPartitionIds: ['p-efi', 'p-data', 'p-root'],
    });
    expect(ok.ok).toBe(true);
    expect(ok.operation?.type).toBe('reorder');
    const parts = ok.snapshot.nodes[0]!.disks[0]!.partitions;
    expect(parts.map((p) => p.id)).toEqual(['p-efi', 'p-data', 'p-root']);
    expect(parts[1]!.startBytes).toBe(2 * GIB);
    expect(parts[2]!.startBytes).toBe(122 * GIB);
  });

  it('exports a structured non-destructive JSON plan with diff', () => {
    const snap = makeFixture();
    const r1 = applyResize(snap, {
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 120 * GIB,
    });
    const plan = buildDiskPlanExport(snap, r1.snapshot, [r1.operation!]);
    expect(plan.version).toBe(1);
    expect(plan.nonDestructive).toBe(true);
    expect(plan.operationCount).toBe(1);
    expect(plan.diff).toHaveLength(1);
    expect(plan.diff[0]!.resized).toBe(true);
    expect(plan.diff[0]!.sizeDeltaBytes).toBe(20 * GIB);
  });
});

describe('disk-planner DOM component', () => {
  it('renders transparent fieldset/legend nodes, disks, partitions, used overlays, and no inspector or top filter chrome', () => {
    const onChange = vi.fn();
    const handle = renderDiskPartitionPlanner(makeFixture(), { onChange });
    document.body.appendChild(handle.element);

    const nodes = handle.element.querySelectorAll('fieldset.as-dp-node');
    expect(nodes).toHaveLength(2);
    expect(handle.element.querySelectorAll('legend.as-dp-node-legend')).toHaveLength(2);
    expect(handle.element.querySelectorAll('.as-dp-disk')).toHaveLength(3);
    expect(handle.element.querySelectorAll('.as-dp-part')).toHaveLength(5);
    expect(handle.element.querySelectorAll('.as-dp-gap').length).toBeGreaterThanOrEqual(3);
    expect(handle.element.querySelectorAll('.as-dp-used-fill')).toHaveLength(5);
    expect(handle.element.querySelectorAll('.as-sr-only')).toHaveLength(0);
    expect(handle.element.querySelectorAll('.as-sr').length).toBeGreaterThanOrEqual(1);

    // No inspector panel, no top header/filter chrome, no HTML5 draggable
    expect(handle.element.querySelector('.as-dp-inspector')).toBeNull();
    expect(handle.element.querySelector('.as-dp-input')).toBeNull();
    expect(handle.element.querySelector('.as-dp-slider')).toBeNull();
    expect(handle.element.querySelector('.as-dp-header')).toBeNull();
    expect(handle.element.querySelector('[draggable="true"]')).toBeNull();

    // Minimal footer strip present with Undo / Redo / Reset / Copy JSON / Apply
    const footer = handle.element.querySelector('footer.as-dp-footer');
    expect(footer).not.toBeNull();
    const btnLabels = Array.from(footer!.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(btnLabels).toEqual(['Undo', 'Redo', 'Reset', 'Copy JSON', 'Apply']);
    expect(handle.element.dataset['surface']).toBe('card');

    handle.destroy();
  });

  it('supports inline window-delegated pointer edge-drag resize clamped at content floor', () => {
    const handle = renderDiskPartitionPlanner(makeFixture());
    document.body.appendChild(handle.element);

    const bar = handle.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    Object.defineProperty(bar, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, right: 500, bottom: 68, width: 500, height: 68 }),
    });

    // Drag p-root right edge +20px (+20 GiB on 500 GiB / 500px bar)
    const rightHandle = handle.element.querySelector<HTMLElement>(
      '.as-dp-handle-right[data-partition-id="p-root"]',
    )!;
    rightHandle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 102, clientY: 30, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 122, clientY: 30 }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 122, clientY: 30 }));

    expect(handle.getState().operations).toHaveLength(1);
    expect(handle.getState().operations[0]!.type).toBe('resize');
    expect(handle.getState().operations[0]!.after.sizeBytes).toBe(120 * GIB);

    // Drag p-root right edge far left past usedBytes (60 GiB) -> clamps at floor and shows tooltip readout
    const rightHandle2 = handle.element.querySelector<HTMLElement>(
      '.as-dp-handle-right[data-partition-id="p-root"]',
    )!;
    rightHandle2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 122, clientY: 30, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 10, clientY: 30 }));
    const tooltip = handle.element.querySelector<HTMLElement>('.as-dp-drag-tooltip')!;
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toContain('at content floor');
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 10, clientY: 30 }));

    expect(handle.getState().operations).toHaveLength(2);
    expect(handle.getState().operations[1]!.after.sizeBytes).toBe(60 * GIB);

    handle.destroy();
  });

  it('supports inline pointer body-drag move within disk and across disks/nodes', () => {
    const snap = makeFixture();
    // Give node-02 d3 enough free space for p-data (120 GiB)
    const roomy: DiskLayoutSnapshot = {
      ...snap,
      nodes: [
        snap.nodes[0]!,
        {
          ...snap.nodes[1]!,
          disks: [{ ...snap.nodes[1]!.disks[0]!, sizeBytes: 700 * GIB }],
        },
      ],
    };
    const handle = renderDiskPartitionPlanner(roomy);
    document.body.appendChild(handle.element);

    const mockRect = (el: HTMLElement | null, left: number, top: number, right: number, bottom: number) => {
      if (!el) return;
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left, top, right, bottom, width: right - left, height: bottom - top }),
      });
    };

    const bar = handle.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    mockRect(bar, 0, 10, 500, 78);

    // Mock target gap on node-02 d3 (trailing gap after p-small-gap-blocker)
    const targetGap = handle.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d3"]')!;
    mockRect(targetGap, 200, 300, 500, 368);

    // Drag p-data from d1 across nodes onto d3 gap
    const dataPart = handle.element.querySelector<HTMLElement>('[data-partition-id="p-data"]')!;
    mockRect(dataPart, 150, 10, 270, 78);

    dataPart.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 10, button: 0, clientX: 200, clientY: 40, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 10, clientX: 260, clientY: 330 }));

    // Highlighted gaps and floating drag ghost are shown during off-disk drag
    expect(handle.element.querySelectorAll('.as-dp-drop-valid').length).toBeGreaterThanOrEqual(1);
    expect(handle.element.querySelector<HTMLElement>('.as-dp-drag-ghost')!.hidden).toBe(false);

    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 10, clientX: 260, clientY: 330 }));

    expect(handle.getState().operations).toHaveLength(1);
    expect(handle.getState().operations[0]!.type).toBe('migrate_node');

    // Now move p-root within d1 into trailing gap
    const d1Bar = handle.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    mockRect(d1Bar, 0, 10, 500, 78);
    const d1Gaps = handle.element.querySelectorAll<HTMLElement>('.as-dp-gap[data-disk-id="d1"]');
    const trailingGap = d1Gaps[d1Gaps.length - 1]!;
    mockRect(trailingGap, 150, 10, 490, 78);

    const rootPart = handle.element.querySelector<HTMLElement>('[data-partition-id="p-root"]')!;
    rootPart.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 11, button: 0, clientX: 50, clientY: 40, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 11, clientX: 300, clientY: 40 }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, clientX: 300, clientY: 40 }));

    expect(handle.getState().operations).toHaveLength(2);
    expect(handle.getState().operations[1]!.type).toBe('move');

    handle.destroy();
  });

  it('supports keyboard handle resize, undo, redo, reset, and exportPlan', () => {
    const onExportPlan = vi.fn();
    const handle = renderDiskPartitionPlanner(makeFixture(), { onExportPlan });
    document.body.appendChild(handle.element);

    // Select p-root via its focusable body button (sibling of resize handles inside role="group")
    const rootBody = handle.element.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-root"]')!;
    rootBody.click();
    expect(handle.getState().selectedPartitionId).toBe('p-root');
    const updatedRootBody = handle.element.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-root"]')!;
    expect(updatedRootBody.getAttribute('aria-pressed')).toBe('true');

    // Resize p-root right edge via ArrowRight on handle (+1 GiB)
    const rightHandle = handle.element.querySelector<HTMLElement>(
      '.as-dp-handle-right[data-partition-id="p-root"]',
    )!;
    expect(rightHandle.parentElement?.getAttribute('role')).toBe('group');
    expect(rightHandle.getAttribute('aria-valuetext')).toBe('100 GiB');
    rightHandle.focus();
    rightHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

    expect(handle.getState().operations).toHaveLength(1);
    expect(handle.getState().operations[0]!.after.sizeBytes).toBe(101 * GIB);
    expect(handle.element.querySelectorAll('.as-dp-op-row')).toHaveLength(1);

    // Undo / Redo / Export / Reset
    expect(handle.undo()).toBe(true);
    expect(handle.getState().operations).toHaveLength(0);
    expect(handle.getState().canRedo).toBe(true);

    expect(handle.redo()).toBe(true);
    expect(handle.getState().operations).toHaveLength(1);

    const plan = handle.exportPlan();
    expect(onExportPlan).toHaveBeenCalledTimes(1);
    expect(plan.operationCount).toBe(1);
    expect(plan.nonDestructive).toBe(true);

    handle.reset();
    expect(handle.getState().operations).toHaveLength(0);
    expect(handle.getState().canUndo).toBe(false);

    handle.destroy();
  });

  it('omits mutating buttons completely in readOnly mode', () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const handle = renderDiskPartitionPlanner(makeFixture(), { readOnly: true, onApply });
    document.body.appendChild(handle.element);

    const res = handle.resizePartition({
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 120 * GIB,
    });
    expect(res.ok).toBe(false);
    expect(res.validation.code).toBe('read_only');
    expect(handle.element.querySelectorAll('.as-dp-handle')).toHaveLength(0);

    // Mutating buttons must NOT be rendered (not even disabled)
    expect(handle.element.querySelector('[data-dp-action="undo"]')).toBeNull();
    expect(handle.element.querySelector('[data-dp-action="redo"]')).toBeNull();
    expect(handle.element.querySelector('[data-dp-action="reset"]')).toBeNull();
    expect(handle.element.querySelector('[data-dp-action="apply"]')).toBeNull();
    // Read-only button remains available and enabled
    const copyBtn = handle.element.querySelector<HTMLButtonElement>('[data-dp-action="copy"]');
    expect(copyBtn).not.toBeNull();
    expect(copyBtn!.disabled).toBe(false);

    handle.destroy();
  });

  it('satisfies CSS invariants: no thick left accent borders, transparent dotted layout, 12px handles', () => {
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    const dpStart = css.indexOf('/* ---------------------------------------------------------------- disk & partition planner */');
    const dpEnd = css.indexOf('/* ---------------------------------------------------------------- less motion */');
    expect(dpStart).toBeGreaterThan(-1);
    expect(dpEnd).toBeGreaterThan(dpStart);

    const section = css.slice(dpStart, dpEnd);
    expect(section).not.toMatch(/border-left\s*:\s*[2-9]px/i);
    expect(section).not.toMatch(/border-inline-start\s*:\s*[2-9]px/i);
    expect(section).not.toContain('position: fixed');
    expect(section).not.toContain('.as-dp-inspector');
    expect(section).toContain('var(--as-');
    expect(section).toContain('tabular-nums');
    expect(section).toContain('forced-colors: active');
    expect(section).toContain('overflow-x: clip');
    expect(section).toContain('min-width: 0');
    expect(section).toContain('border: 1px dotted var(--as-border-strong)');
    expect(section).toContain('background: transparent');
    expect(section).toContain('width: 12px');
    expect(section).toContain('cursor: ew-resize');
    expect(section).toContain('touch-action: none');
    expect(section).toContain('min-width: 8px');
    expect(section).toContain('.as-dp [hidden]');
    expect(section).toContain('display: none !important');
    expect(section).toContain('.as-dp-ruler');
    expect(section).toContain('.as-dp-ruler-tick::after');
    expect(section).toContain('.as-dp-used-floor-line');
    expect(section).toContain('.as-dp-gap-footprint');
    expect(section).toContain('--as-dp-fs-color');
    expect(section).toContain('width: 3px');
    expect(section).toContain('height: 20px');
    expect(section).toContain('.as-dp[data-surface="card"]');
    expect(section).toContain('.as-dp[data-surface="plain"]');
    expect(section).toContain('background: var(--as-bg-elevated)');
    expect(section).toContain('border: 1px solid var(--as-border-hairline)');
    expect(section).toContain('.as-dp-btn-primary');
    expect(section).toContain('padding: var(--as-space-2) var(--as-space-3)');
  });

  it('renders Option B precision capacity tick-ruler above each disk bar', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    const disks = h.element.querySelectorAll<HTMLElement>('.as-dp-disk');
    expect(disks).toHaveLength(3);

    const d1 = disks[0]!;
    const ruler = d1.querySelector<HTMLElement>('.as-dp-ruler')!;
    const bar = d1.querySelector<HTMLElement>('.as-dp-bar')!;
    expect(ruler).not.toBeNull();
    expect(ruler.getAttribute('aria-hidden')).toBe('true');
    expect(ruler.nextElementSibling).toBe(bar);

    const ticks = Array.from(ruler.querySelectorAll<HTMLElement>('.as-dp-ruler-tick'));
    expect(ticks).toHaveLength(5);
    expect(ticks.map((t) => t.textContent)).toEqual([
      '0',
      '125 GiB',
      '250 GiB',
      '375 GiB',
      '500 GiB',
    ]);

    h.destroy();
  });

  it('renders dual-tone interior fill and content-floor hairline only when partially used', () => {
    const snap: DiskLayoutSnapshot = {
      id: 'floor-line-test',
      nodes: [
        {
          id: 'n1',
          name: 'n1',
          disks: [
            {
              id: 'd1',
              device: '/dev/nvme0n1',
              model: 'Generic',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 400 * GIB,
              partitions: [
                { id: 'p-empty', label: 'Empty', fsType: 'ext4', startBytes: 0, sizeBytes: 100 * GIB, usedBytes: 0 },
                { id: 'p-partial', label: 'Partial', fsType: 'btrfs', startBytes: 100 * GIB, sizeBytes: 100 * GIB, usedBytes: 35 * GIB },
                { id: 'p-full', label: 'Full', fsType: 'xfs', startBytes: 200 * GIB, sizeBytes: 100 * GIB, usedBytes: 100 * GIB },
              ],
            },
          ],
        },
      ],
    };

    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const emptyFill = h.element.querySelector<HTMLElement>('[data-partition-id="p-empty"] .as-dp-used-fill')!;
    const emptyLine = h.element.querySelector<HTMLElement>('[data-partition-id="p-empty"] .as-dp-used-floor-line')!;
    expect(emptyFill.style.width).toBe('0.00%');
    expect(emptyLine.hidden).toBe(true);

    const partialFill = h.element.querySelector<HTMLElement>('[data-partition-id="p-partial"] .as-dp-used-fill')!;
    const partialLine = h.element.querySelector<HTMLElement>('[data-partition-id="p-partial"] .as-dp-used-floor-line')!;
    expect(partialFill.style.width).toBe('35.00%');
    expect(partialLine.hidden).toBe(false);
    expect(partialLine.getAttribute('aria-hidden')).toBe('true');
    expect(partialLine.style.insetInlineStart).toBe('35.00%');

    const fullFill = h.element.querySelector<HTMLElement>('[data-partition-id="p-full"] .as-dp-used-fill')!;
    const fullLine = h.element.querySelector<HTMLElement>('[data-partition-id="p-full"] .as-dp-used-floor-line')!;
    expect(fullFill.style.width).toBe('100.00%');
    expect(fullLine.hidden).toBe(true);

    // Live resize updates both dual-tone fill and hairline position
    const bar = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    Object.defineProperty(bar, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, right: 400, bottom: 68, width: 400, height: 68 }),
    });
    const fullHandle = h.element.querySelector<HTMLElement>('.as-dp-handle-right[data-partition-id="p-full"]')!;
    fullHandle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, button: 0, clientX: 300, clientY: 30, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, clientX: 400, clientY: 30 }));
    expect(fullFill.style.width).toBe('50.00%');
    expect(fullLine.hidden).toBe(false);
    expect(fullLine.style.insetInlineStart).toBe('50.00%');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    h.destroy();
  });

  it('renders tactile resize handles only on unlocked partitions', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    expect(h.element.querySelectorAll('.as-dp-part[data-partition-id="p-efi"] .as-dp-handle')).toHaveLength(0);
    expect(h.element.querySelectorAll('.as-dp-part[data-partition-id="p-root"] .as-dp-handle')).toHaveLength(2);
    expect(h.element.querySelectorAll('.as-dp-part[data-partition-id="p-data"] .as-dp-handle')).toHaveLength(2);

    h.destroy();
  });

  it('shows proportional drop footprint preview inside valid gaps and cleans up on leave/invalid/Escape/cancel/drop', () => {
    const snap = makeFixture();
    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const mockRect = (el: HTMLElement | null, left: number, top: number, right: number, bottom: number) => {
      if (!el) return;
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left, top, right, bottom, width: right - left, height: bottom - top }),
      });
    };

    const dataPart = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-data"]')!; // 120 GiB
    const d2Gap = h.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d2"]')!; // 800 GiB
    const d3Gap = h.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d3"]')!; // 50 GiB (too small for 120 GiB)
    const d1Gaps = h.element.querySelectorAll<HTMLElement>('.as-dp-gap[data-disk-id="d1"]');
    const d1AdjacentGap = d1Gaps[0]!; // 48 GiB adjacent to p-data -> valid, clamps footprint to 100%

    mockRect(d1AdjacentGap, 100, 10, 180, 78);
    mockRect(d2Gap, 100, 120, 600, 188);
    mockRect(d3Gap, 100, 240, 300, 308);

    // 1. Hover valid larger gap (120 / 800 = 15.00%)
    dataPart.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 20, button: 0, clientX: 50, clientY: 40, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 20, clientX: 200, clientY: 150 }));
    const fp1 = d2Gap.querySelector<HTMLElement>('.as-dp-gap-footprint');
    expect(fp1).not.toBeNull();
    expect(fp1!.getAttribute('aria-hidden')).toBe('true');
    expect(fp1!.style.width).toBe('15.00%');

    // 2. Move to smaller adjacent valid gap -> clamped to 100.00% and previous footprint removed
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 20, clientX: 120, clientY: 40 }));
    expect(d2Gap.querySelector('.as-dp-gap-footprint')).toBeNull();
    const fpAdj = d1AdjacentGap.querySelector<HTMLElement>('.as-dp-gap-footprint');
    expect(fpAdj).not.toBeNull();
    expect(fpAdj!.style.width).toBe('100.00%');

    // 3. Move to invalid gap -> no footprint
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 20, clientX: 150, clientY: 260 }));
    expect(h.element.querySelectorAll('.as-dp-gap-footprint')).toHaveLength(0);

    // 4. Move back to valid gap, then leave into empty space -> footprint removed
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 20, clientX: 200, clientY: 150 }));
    expect(d2Gap.querySelector('.as-dp-gap-footprint')).not.toBeNull();
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 20, clientX: 800, clientY: 800 }));
    expect(h.element.querySelectorAll('.as-dp-gap-footprint')).toHaveLength(0);

    // 5. Escape clears footprint
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 20, clientX: 200, clientY: 150 }));
    expect(d2Gap.querySelector('.as-dp-gap-footprint')).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(h.element.querySelectorAll('.as-dp-gap-footprint')).toHaveLength(0);

    // 6. Drop clears footprint
    const dataPart2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-data"]')!;
    const d2Gap2 = h.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d2"]')!;
    mockRect(d2Gap2, 100, 120, 600, 188);
    dataPart2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 21, button: 0, clientX: 50, clientY: 40, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 21, clientX: 200, clientY: 150 }));
    expect(d2Gap2.querySelector('.as-dp-gap-footprint')).not.toBeNull();
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 21, clientX: 200, clientY: 150 }));
    expect(h.element.querySelectorAll('.as-dp-gap-footprint')).toHaveLength(0);
    expect(h.getState().operations).toHaveLength(1);

    h.destroy();
  });

  it('uses in-drive slide-drag on same drive and activates cross-drive targets only when dragged off-drive', () => {
    const snap = makeFixture();
    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const mockRect = (el: HTMLElement | null, left: number, top: number, right: number, bottom: number) => {
      if (!el) return;
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left, top, right, bottom, width: right - left, height: bottom - top }),
      });
    };

    const d1Bar = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    const d2Gap = h.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d2"]')!;
    const d3Gap = h.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d3"]')!;
    const d1Gaps = h.element.querySelectorAll<HTMLElement>('.as-dp-gap[data-disk-id="d1"]');
    const d1AdjGap = d1Gaps[0]!;
    mockRect(d1Bar, 0, 10, 500, 78);
    mockRect(d1AdjGap, 102, 10, 150, 78);
    mockRect(d2Gap, 100, 140, 500, 208);
    mockRect(d3Gap, 100, 280, 300, 348);

    const rootPart = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-root"]')!;
    rootPart.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 91, button: 0, clientX: 50, clientY: 40, bubbles: true }));

    // Move horizontally within the current drive track (+20px, Y stays inside bar +/- 12px)
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 91, clientX: 70, clientY: 48 }));
    expect(rootPart.classList.contains('is-sliding')).toBe(true);
    expect(rootPart.style.transform).toBe('');
    expect(h.element.querySelector<HTMLElement>('.as-dp-drag-ghost')!.hidden).toBe(true);
    // Live adjacent gaps resize smoothly without green drop-target highlight
    const tempBefore = rootPart.previousElementSibling as HTMLElement;
    expect(tempBefore.classList.contains('as-dp-gap')).toBe(true);
    expect(tempBefore.classList.contains('as-dp-drop-valid')).toBe(false);
    expect(Number(tempBefore.dataset['sizeBytes'])).toBeCloseTo(20 * GIB, -3);
    expect(d1AdjGap.classList.contains('as-dp-drop-valid')).toBe(false);
    expect(Number(d1AdjGap.dataset['sizeBytes'])).toBeCloseTo(28 * GIB, -3);
    // Other drives must NOT be highlighted while staying on the same drive track
    expect(d2Gap.classList.contains('as-dp-drop-valid')).toBe(false);
    expect(d2Gap.classList.contains('as-dp-drop-invalid')).toBe(false);
    expect(d3Gap.classList.contains('as-dp-drop-valid')).toBe(false);
    expect(d3Gap.classList.contains('as-dp-drop-invalid')).toBe(false);

    // Drag off the drive vertically (Y > bar.bottom + 12px) -> cross-drive targets activate
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 91, clientX: 200, clientY: 170 }));
    expect(rootPart.classList.contains('is-sliding')).toBe(false);
    expect(rootPart.style.transform).toBe('');
    expect(h.element.querySelector<HTMLElement>('.as-dp-drag-ghost')!.hidden).toBe(false);
    expect(d2Gap.classList.contains('as-dp-drop-valid')).toBe(true);
    expect(d3Gap.classList.contains('as-dp-drop-invalid')).toBe(true);

    // Escape cancels cleanly without mutating state
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(h.getState().operations).toHaveLength(0);
    expect(rootPart.classList.contains('is-sliding')).toBe(false);
    expect(rootPart.classList.contains('is-dragging')).toBe(false);
    expect(d2Gap.classList.contains('as-dp-drop-valid')).toBe(false);

    // Slide-drag and release inside same drive commits a same-disk move
    const rootPart2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-root"]')!;
    const d1Bar2 = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    mockRect(d1Bar2, 0, 10, 500, 78);
    rootPart2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 92, button: 0, clientX: 50, clientY: 40, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 92, clientX: 80, clientY: 42 }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 92, clientX: 80, clientY: 42 }));
    expect(h.getState().operations).toHaveLength(1);
    expect(h.getState().operations[0]!.type).toBe('move');

    h.destroy();
  });

  it('renders clean "<free> / <total> free" drive capacity label without "alloc"', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    const caps = Array.from(h.element.querySelectorAll<HTMLElement>('.as-dp-disk-cap')).map((el) => el.textContent?.trim());
    expect(caps).toEqual([
      '278 GiB / 500 GiB free',
      '800 GiB / 1000 GiB free',
      '50.0 GiB / 500 GiB free',
    ]);
    for (const cap of caps) {
      expect(cap).not.toContain('alloc');
    }

    h.destroy();
  });

  it('renders pending operations collapsed by default in neutral disclosure with no top border, and hides when 0', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    // With 0 pending operations, disclosure is hidden completely
    expect(h.element.querySelector('.as-dp-pending-toggle')).toBeNull();
    expect(h.element.querySelector('.as-dp-pending-fold')).toBeNull();

    // Perform 1 resize operation -> disclosure appears collapsed by default
    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const toggle = h.element.querySelector<HTMLButtonElement>('.as-dp-pending-toggle')!;
    const fold = h.element.querySelector<HTMLElement>('.as-dp-pending-fold')!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('1 pending operation');
    expect(fold.dataset['asOpen']).toBe('false');
    expect(fold.hidden).toBe(true);

    // Clicking expands to show operation lines
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(fold.dataset['asOpen']).toBe('true');
    expect(fold.hidden).toBe(false);
    expect(fold.querySelectorAll('.as-dp-op-row')).toHaveLength(1);

    // Clicking again collapses
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(fold.hidden).toBe(true);

    // CSS invariants: per-drive card, neutral collapsed disclosure, no top border on footer
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    const dpStart = css.indexOf('/* ---------------------------------------------------------------- disk & partition planner */');
    const dpEnd = css.indexOf('/* ---------------------------------------------------------------- less motion */');
    const section = css.slice(dpStart, dpEnd);
    const diskRule = section.slice(section.indexOf('.as-dp-disk {'), section.indexOf('.as-dp-disk-meta {'));
    expect(diskRule).toContain('background: var(--as-bg-elevated)');
    expect(diskRule).toContain('border: 1px solid var(--as-border-hairline)');
    expect(diskRule).toContain('border-radius: var(--as-radius-md)');
    const footerRule = section.slice(section.indexOf('.as-dp-footer {'), section.indexOf('.as-dp-footer-bar {'));
    expect(footerRule).toContain('border-top: 0');
    const toggleRule = section.slice(section.indexOf('.as-dp-pending-toggle {'), section.indexOf('.as-dp-pending-toggle:hover {'));
    expect(toggleRule).toContain('color: var(--as-text-muted)');
    expect(toggleRule).not.toContain('var(--as-accent)');
    expect(section).not.toContain('.as-dp-pending-label:not([data-count="0"])');

    h.destroy();
  });
});

describe('disk-planner PR #38 regression tests', () => {
  it('places same-disk drop by target byte range instead of first-fit when gap IDs merge', () => {
    const snap: DiskLayoutSnapshot = {
      nodes: [
        {
          id: 'n',
          name: 'n',
          disks: [
            {
              id: 'd',
              device: 'd',
              model: 'm',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 800 * GIB,
              partitions: [
                { id: 'A', label: 'A', fsType: 'ext4', startBytes: 200 * GIB, sizeBytes: 100 * GIB, usedBytes: 0 },
                { id: 'B', label: 'B', fsType: 'ext4', startBytes: 500 * GIB, sizeBytes: 100 * GIB, usedBytes: 0 },
              ],
            },
          ],
        },
      ],
    };
    const gaps = computeDiskSegments(snap.nodes[0]!.disks[0]!, 'n').filter((g) => g.kind === 'unallocated');
    const lastGap = gaps[gaps.length - 1]!;
    const r = applyMove(snap, {
      partitionId: 'B',
      targetNodeId: 'n',
      targetDiskId: 'd',
      targetGapId: lastGap.id,
      targetStartBytes: 700 * GIB,
    });
    expect(r.ok).toBe(true);
    const movedB = r.snapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'B')!;
    expect(movedB.startBytes).toBe(700 * GIB);

    // Non-adjacent gap with explicit targetStartBytes honors requested offset
    const r2 = applyMove(snap, {
      partitionId: 'A',
      targetNodeId: 'n',
      targetDiskId: 'd',
      targetGapId: lastGap.id,
      targetStartBytes: 700 * GIB,
    });
    expect(r2.ok).toBe(true);
    const movedA = r2.snapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'A')!;
    expect(movedA.startBytes).toBe(700 * GIB);
  });

  it('allows sliding a partition into a smaller adjacent gap on the same disk', () => {
    const snap: DiskLayoutSnapshot = {
      nodes: [
        {
          id: 'n',
          name: 'n',
          disks: [
            {
              id: 'd',
              device: 'd',
              model: 'm',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 800 * GIB,
              partitions: [
                { id: 'A', label: 'A', fsType: 'ext4', startBytes: 0, sizeBytes: 100 * GIB, usedBytes: 0 },
                { id: 'B', label: 'B', fsType: 'ext4', startBytes: 150 * GIB, sizeBytes: 650 * GIB, usedBytes: 0 },
              ],
            },
          ],
        },
      ],
    };
    const gap = computeDiskSegments(snap.nodes[0]!.disks[0]!, 'n').find((g) => g.kind === 'unallocated')!;
    const r = applyMove(snap, {
      partitionId: 'A',
      targetNodeId: 'n',
      targetDiskId: 'd',
      targetGapId: gap.id,
    });
    expect(r.ok).toBe(true);
    expect(r.snapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'A')!.startBytes).toBe(50 * GIB);
  });

  it('never overlaps neighbour or forces growth on a 16 MiB partition (left and right edges)', () => {
    const snap: DiskLayoutSnapshot = {
      nodes: [
        {
          id: 'n',
          name: 'n',
          disks: [
            {
              id: 'd',
              device: 'd',
              model: 'm',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 800 * GIB,
              partitions: [
                { id: 'msr', label: 'msr', fsType: 'raw', startBytes: 0, sizeBytes: 16 * MIB, usedBytes: 0 },
                { id: 'root', label: 'root', fsType: 'ext4', startBytes: 16 * MIB, sizeBytes: 100 * GIB, usedBytes: 0 },
              ],
            },
          ],
        },
      ],
    };
    const disk = snap.nodes[0]!.disks[0]!;
    const rightBounds = computeResizeBounds(disk, 'msr', 'right')!;
    expect(rightBounds.maxSizeBytes).toBe(16 * MIB);
    expect(rightBounds.minSizeBytes).toBe(16 * MIB);

    // Zero-distance pointermove on DOM handle must not grow msr over root
    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);
    const hd = h.element.querySelector<HTMLElement>('.as-dp-handle-right[data-partition-id="msr"]')!;
    hd.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, pointerId: 1, button: 0 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10, pointerId: 1 }));
    expect(h.getState().operations).toHaveLength(0);
    expect(h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions[0]!.sizeBytes).toBe(16 * MIB);
    h.destroy();

    // Left edge on a 16 MiB partition with free space on the left must not force growth to 64 MiB
    const snapLeft: DiskLayoutSnapshot = {
      nodes: [
        {
          id: 'n',
          name: 'n',
          disks: [
            {
              id: 'd',
              device: 'd',
              model: 'm',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 800 * GIB,
              partitions: [
                { id: 'bios', label: 'bios', fsType: 'raw', startBytes: 100 * MIB, sizeBytes: 16 * MIB, usedBytes: 0 },
                { id: 'root', label: 'root', fsType: 'ext4', startBytes: 116 * MIB, sizeBytes: 100 * GIB, usedBytes: 0 },
              ],
            },
          ],
        },
      ],
    };
    const leftBounds = computeResizeBounds(snapLeft.nodes[0]!.disks[0]!, 'bios', 'left')!;
    expect(leftBounds.minSizeBytes).toBe(16 * MIB);
    expect(leftBounds.maxSizeBytes).toBe(116 * MIB);
    const resLeft = applyResize(snapLeft, { partitionId: 'bios', edge: 'left', newSizeBytes: 16 * MIB });
    expect(resLeft.ok).toBe(false);
    expect(resLeft.validation.code).toBe('no_change');
  });

  it('supports keyboard sliding and cross-gap moving while preserving focus', () => {
    const snap = makeFixture();
    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const dataBody = h.element.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-data"]')!;
    dataBody.focus();
    dataBody.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-partition-id')).toBe('p-data');

    // Slide p-data right by +1 GiB with ArrowRight
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(h.getState().operations).toHaveLength(1);
    expect(h.getState().operations[0]!.type).toBe('move');
    expect(h.getState().operations[0]!.after.startBytes).toBe(151 * GIB);
    expect(document.activeElement?.getAttribute('data-partition-id')).toBe('p-data');

    // Slide larger step with Shift+ArrowRight (+5 GiB)
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    expect(h.getState().operations[1]!.after.startBytes).toBe(156 * GIB);

    // Jump to another valid gap across disks with ]
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    expect(h.getState().operations.length).toBeGreaterThanOrEqual(3);
    expect(document.activeElement?.getAttribute('data-partition-id')).toBe('p-data');

    // Undo / Redo / Reset / Copy focus preservation
    const undoBtn = h.element.querySelector<HTMLElement>('[data-dp-action="undo"]')!;
    undoBtn.focus();
    undoBtn.click();
    expect(h.element.contains(document.activeElement)).toBe(true);

    const copyBtn = h.element.querySelector<HTMLElement>('[data-dp-action="copy"]')!;
    copyBtn.focus();
    copyBtn.click();
    expect(document.activeElement?.getAttribute('data-dp-action')).toBe('copy');

    h.destroy();
  });

  it('escapes hostile partition IDs, blocks prototype keys, sanitizes bidi, and rejects NaN', () => {
    const hostileId = 'a"b';
    const snap: DiskLayoutSnapshot = {
      nodes: [
        {
          id: 'n',
          name: 'n',
          disks: [
            {
              id: 'd',
              device: 'd',
              model: 'm',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 500 * GIB,
              partitions: [
                { id: hostileId, label: 'x\u202Egpj', fsType: 'constructor', startBytes: 0, sizeBytes: 100 * GIB, usedBytes: 10 * GIB },
                { id: 'b', label: 'B', fsType: 'ext4', startBytes: 100 * GIB, sizeBytes: 100 * GIB, usedBytes: 0 },
              ],
            },
          ],
        },
      ],
    };

    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);
    const partEl = h.element.querySelector<HTMLElement>('.as-dp-part')!;
    expect(partEl.className).not.toContain('native code');
    expect(partEl.className).toContain('as-dp-fs-ext4');
    expect(partEl.getAttribute('aria-label')).toContain('[U+202E]');

    // Keyboard action on hostile ID must not throw
    const bodyBtn = h.element.querySelector<HTMLElement>('.as-dp-part-body')!;
    bodyBtn.focus();
    expect(() => bodyBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))).not.toThrow();

    // NaN strict resize and NaN move rejected
    const nanResize = applyResize(snap, { partitionId: hostileId, edge: 'right', newSizeBytes: Number.NaN, clamp: false });
    expect(nanResize.ok).toBe(false);
    const nanMove = applyMove(snap, { partitionId: hostileId, targetNodeId: 'n', targetDiskId: 'd', targetStartBytes: Number.NaN });
    expect(nanMove.ok).toBe(false);

    h.destroy();
  });

  it('aborts active drag on undo/reset/update/Escape and ignores secondary pointers', () => {
    const snap = makeFixture();
    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);
    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });

    const hd = h.element.querySelector<HTMLElement>('.as-dp-handle-right[data-partition-id="p-root"]')!;
    hd.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10, pointerId: 1, button: 0 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 30, clientY: 10, pointerId: 1 }));

    // Secondary pointer must be ignored
    const otherPart = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-data"]')!;
    otherPart.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 10, pointerId: 2, button: 0 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 10, pointerId: 2 }));

    // Undo during drag must cancel it so releasing pointer 1 does not commit stale state
    expect(h.undo()).toBe(true);
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 30, clientY: 10, pointerId: 1 }));
    expect(h.getState().operations).toHaveLength(0);
    expect(h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(100 * GIB);

    // Drag body then cancel with pointercancel reconciles selection in DOM
    const dataBody = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-data"]')!;
    dataBody.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10, pointerId: 3, button: 0 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 80, clientY: 10, pointerId: 3 }));
    window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, clientX: 80, clientY: 10, pointerId: 3 }));
    expect(h.element.querySelector('.as-dp-part.is-selected')?.getAttribute('data-partition-id')).toBe('p-data');

    h.destroy();
  });

  it('only shows Copied after clipboard writeText resolves', async () => {
    const origClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    let resolveWrite!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveWrite = res;
        }),
    );
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const h = renderDiskPartitionPlanner(makeFixture());
      document.body.replaceChildren(h.element);
      h.exportPlan();
      expect(h.element.querySelector('.as-dp-btn-accent')?.textContent).toBe('Copy JSON');
      resolveWrite();
      await Promise.resolve();
      await Promise.resolve();
      expect(h.element.querySelector('.as-dp-btn-accent')?.textContent).toContain('Copied');
      h.destroy();
    } finally {
      if (origClipboard) {
        Object.defineProperty(window.navigator, 'clipboard', origClipboard);
      } else {
        Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined });
      }
    }
  });

  it('keeps catalogue disk-planner page mounted in a shadow root with .as-dp styles across morph redraws', async () => {
    const { morph } = await import('../catalogue/src/dom.js');
    const { diskPlannerPage } = await import('../catalogue/src/pages/disk-planner.js');

    const page = diskPlannerPage();
    const makeCtx = (props: Record<string, string>, mode = 'dark', skin = 'ergon') => ({
      view: { path: 'surfaces/disk-planner', props, mode, skin, density: 'comfortable', font: 'system' },
      set: () => {},
      copy: () => {},
      announce: () => {},
      go: () => {},
    });

    const ctx1 = makeCtx({ preset: 'cluster', lessMotion: 'true' }) as any;
    const stageEl = page.stage(ctx1) as HTMLElement;
    document.body.replaceChildren(stageEl);
    page.after?.(stageEl, ctx1);

    const mount = stageEl.matches('[data-own="disk-planner-mount"]')
      ? stageEl
      : stageEl.querySelector<HTMLElement>('[data-own="disk-planner-mount"]')!;
    expect(stageEl.matches('section.thread[data-own="disk-planner-feed"]')).toBe(true);
    expect(stageEl.querySelector('.msg .bubble')).not.toBeNull();
    expect(stageEl.querySelector('.reply p')).not.toBeNull();
    const shadow = mount.shadowRoot;
    expect(shadow).not.toBeNull();
    expect(shadow!.querySelectorAll('fieldset.as-dp-node').length).toBe(3);

    // Assert .as-dp styles are loaded inside the shadow root (adoptedStyleSheets or fallback <style>)
    const adoptedCount = shadow!.adoptedStyleSheets?.length ?? 0;
    const fallbackStyle = shadow!.querySelector<HTMLStyleElement>('style[data-dp-primitives]');
    const hasDpStyles =
      adoptedCount > 0 || (fallbackStyle !== null && fallbackStyle.textContent?.includes('.as-dp'));
    expect(hasDpStyles).toBe(true);

    const plannerEl = shadow!.querySelector<HTMLElement>('.as-dp')!;
    expect(plannerEl.dataset['surface']).toBe('card');
    expect(plannerEl.getAttribute('data-as-theme')).toBe('dark');
    expect(plannerEl.getAttribute('data-as-scheme')).toBe('ergon');
    expect(plannerEl.getAttribute('data-as-motion')).toBe('reduced');

    // Simulate catalogue redraw using morph() with a fresh stage() element
    const ctx2 = makeCtx({ preset: 'single', surface: 'plain', readOnly: 'true' }, 'light', 't3') as any;
    const nextStageEl = page.stage(ctx2) as HTMLElement;
    morph(stageEl, nextStageEl);
    page.after?.(stageEl, ctx2);
    expect(shadow!.querySelectorAll('fieldset.as-dp-node').length).toBe(1);
    expect(shadow!.querySelectorAll('.as-dp-handle').length).toBe(0);
    expect(shadow!.querySelector('.as-dp')?.getAttribute('data-as-theme')).toBe('light');
    expect(shadow!.querySelector('.as-dp')?.getAttribute('data-as-scheme')).toBe('t3');
    expect(shadow!.querySelector('.as-dp')?.getAttribute('data-as-motion')).toBeNull();

    page.close?.();
  });

  it('steps sequentially through all 5 disks (including middle disk) with [ ] and PageUp/PageDown', () => {
    const snap: DiskLayoutSnapshot = {
      id: 'five-disks',
      nodes: [
        {
          id: 'node-seq',
          name: 'node-seq',
          disks: [0, 1, 2, 3, 4].map((i) => ({
            id: `disk-${i}`,
            device: `/dev/vd${String.fromCharCode(97 + i)}`,
            model: `Generic Disk ${i}`,
            bus: 'VirtIO',
            tableType: 'GPT',
            sizeBytes: 100 * GIB,
            partitions:
              i === 0
                ? [
                    {
                      id: 'p-mover',
                      label: 'Mover',
                      fsType: 'ext4',
                      startBytes: 0,
                      sizeBytes: 100 * GIB,
                      usedBytes: 20 * GIB,
                    },
                  ]
                : [],
          })),
        },
      ],
    };

    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const diskOf = () =>
      h.getState().currentSnapshot.nodes[0]!.disks.find((d) =>
        d.partitions.some((p) => p.id === 'p-mover'),
      )!.id;

    const pressKey = (key: string) => {
      const body = h.element.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-mover"]')!;
      body.focus();
      body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    };

    expect(diskOf()).toBe('disk-0');

    // Step forward with ] across every single disk including middle disk-2
    const forwardBracket: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      pressKey(']');
      forwardBracket.push(diskOf());
    }
    expect(forwardBracket).toEqual(['disk-1', 'disk-2', 'disk-3', 'disk-4', 'disk-0']);

    // Step backward with [ across every single disk including middle disk-2
    const backwardBracket: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      pressKey('[');
      backwardBracket.push(diskOf());
    }
    expect(backwardBracket).toEqual(['disk-4', 'disk-3', 'disk-2', 'disk-1', 'disk-0']);

    // PageDown always moves strictly forwards
    const pageDownSeq: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      pressKey('PageDown');
      pageDownSeq.push(diskOf());
    }
    expect(pageDownSeq).toEqual(['disk-1', 'disk-2', 'disk-3', 'disk-4', 'disk-0']);

    // PageUp always moves strictly backwards
    const pageUpSeq: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      pressKey('PageUp');
      pageUpSeq.push(diskOf());
    }
    expect(pageUpSeq).toEqual(['disk-4', 'disk-3', 'disk-2', 'disk-1', 'disk-0']);

    h.destroy();
  });

  it('preserves focus inside a ShadowRoot across keyboard slide and undo', () => {
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    const shadow = host.attachShadow({ mode: 'open' });

    const h = renderDiskPartitionPlanner(makeFixture());
    shadow.appendChild(h.element);

    const body = shadow.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-root"]')!;
    body.focus();
    expect(shadow.activeElement).toBe(body);

    // Keyboard slide right
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    expect(h.getState().operations.length).toBe(1);
    const bodyAfterSlide = shadow.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-root"]')!;
    expect(shadow.activeElement).toBe(bodyAfterSlide);

    // Undo while partition body is focused
    expect(h.undo()).toBe(true);
    const bodyAfterUndo = shadow.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-root"]')!;
    expect(shadow.activeElement).toBe(bodyAfterUndo);

    // Resize handle focus preservation
    const handle = shadow.querySelector<HTMLElement>('.as-dp-handle[data-partition-id="p-root"][data-edge="right"]')!;
    handle.focus();
    expect(shadow.activeElement).toBe(handle);
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    const handleAfterResize = shadow.querySelector<HTMLElement>(
      '.as-dp-handle[data-partition-id="p-root"][data-edge="right"]',
    )!;
    expect(shadow.activeElement).toBe(handleAfterResize);

    h.destroy();
  });

  it('positions drag ghost and tooltip accurately under 0.5 CSS scale', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    Object.defineProperty(h.element, 'offsetWidth', { configurable: true, value: 1000 });
    Object.defineProperty(h.element, 'offsetHeight', { configurable: true, value: 400 });
    vi.spyOn(h.element, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 50,
      right: 600,
      bottom: 250,
      width: 500, // 0.5 scaleX
      height: 200, // 0.5 scaleY
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    const partEl = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-root"]')!;
    partEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 150, clientY: 80, pointerId: 1, button: 0 }));
    // Move to viewport (350, 150) => local offset from rootRect (100, 50) is (250, 100) scaled by 0.5 => unscaled (500, 200)
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 350, clientY: 150, pointerId: 1 }));

    const ghost = h.element.querySelector<HTMLElement>('.as-dp-drag-ghost')!;
    const tooltip = h.element.querySelector<HTMLElement>('.as-dp-drag-tooltip')!;
    expect(ghost.hidden).toBe(false);
    expect(ghost.style.left).toBe('512px'); // 500 + 12
    expect(ghost.style.top).toBe('212px'); // 200 + 12
    expect(tooltip.style.left).toBe('512px'); // 500 + 12
    expect(tooltip.style.top).toBe('172px'); // 200 - 28

    window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, clientX: 350, clientY: 150, pointerId: 1 }));
    h.destroy();
  });

  it('does not announce Exported plan JSON when clipboard write fails or is unavailable', async () => {
    const origClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    let rejectWrite!: (err: unknown) => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((_res, rej) => {
          rejectWrite = rej;
        }),
    );
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const h = renderDiskPartitionPlanner(makeFixture());
      document.body.replaceChildren(h.element);
      const live = h.element.querySelector<HTMLElement>('[role="status"]')!;

      h.exportPlan();
      expect(live.textContent).not.toContain('Exported plan JSON');

      rejectWrite(new Error('denied'));
      await Promise.resolve();
      await Promise.resolve();
      expect(h.element.querySelector('.as-dp-btn-accent')?.textContent).toBe('Copy failed');
      expect(live.textContent).toContain('Failed to copy');
      expect(live.textContent).not.toContain('Exported plan JSON');

      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined });
      h.exportPlan();
      expect(h.element.querySelector('.as-dp-btn-accent')?.textContent).toBe('Exported');
      expect(live.textContent).toContain('Clipboard unavailable');
      expect(live.textContent).not.toMatch(/^Exported plan JSON/);

      h.destroy();
    } finally {
      if (origClipboard) {
        Object.defineProperty(window.navigator, 'clipboard', origClipboard);
      } else {
        Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined });
      }
    }
  });

  it('commits no resize operation on zero-distance pointer move of an unaligned partition', () => {
    const unalignedSize = 100 * GIB + 512;
    const snap: DiskLayoutSnapshot = {
      id: 'unaligned-test',
      nodes: [
        {
          id: 'node-u',
          name: 'node-u',
          disks: [
            {
              id: 'disk-u',
              device: '/dev/vda',
              model: 'Generic',
              bus: 'VirtIO',
              tableType: 'GPT',
              sizeBytes: 200 * GIB,
              partitions: [
                {
                  id: 'p-unaligned',
                  label: 'Unaligned',
                  fsType: 'ext4',
                  startBytes: 0,
                  sizeBytes: unalignedSize,
                  usedBytes: 10 * GIB,
                },
              ],
            },
          ],
        },
      ],
    };

    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const handle = h.element.querySelector<HTMLElement>('.as-dp-handle-right[data-partition-id="p-unaligned"]')!;
    handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 50, pointerId: 1, button: 0 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 120, clientY: 50, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 120, clientY: 50, pointerId: 1 }));

    expect(h.getState().operations).toHaveLength(0);
    expect(
      h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-unaligned')!.sizeBytes,
    ).toBe(unalignedSize);

    h.destroy();
  });

  it('traverses past non-MiB-aligned disk end and partition boundaries with ] and [', () => {
    // 500,107,862,016 B is a real 500 GB NVMe size (not divisible by 1 MiB)
    const diskSize500GB = 500_107_862_016;
    const offAlignedEnd = 100 * GIB + 512;
    const snap: DiskLayoutSnapshot = {
      id: 'non-mib-traversal',
      nodes: [
        {
          id: 'n1',
          name: 'n1',
          disks: [
            {
              id: 'd1',
              device: '/dev/nvme0n1',
              model: '500GB NVMe',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: diskSize500GB,
              partitions: [
                {
                  id: 'p-guard',
                  label: 'Guard',
                  fsType: 'ext4',
                  startBytes: 0,
                  sizeBytes: offAlignedEnd,
                  usedBytes: 10 * GIB,
                },
                {
                  id: 'p-mover',
                  label: 'Mover',
                  fsType: 'ext4',
                  startBytes: 200 * GIB,
                  sizeBytes: 100 * GIB,
                  usedBytes: 20 * GIB,
                },
              ],
            },
            {
              id: 'd2',
              device: '/dev/nvme1n1',
              model: '500GB NVMe 2',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: diskSize500GB,
              partitions: [],
            },
          ],
        },
      ],
    };

    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const press = (key: string): void => {
      const btn = h.element.querySelector<HTMLElement>('.as-dp-part-body[data-partition-id="p-mover"]')!;
      btn.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    };

    // Pressing ] from d1 should slide to right edge of d1 (aligned) and then advance to d2 without sticking on no_change
    press(']');
    const afterFirstRight = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-mover');
    expect(afterFirstRight).toBeDefined();
    expect(afterFirstRight!.startBytes).toBeGreaterThan(200 * GIB);

    press(']');
    const onSecondDisk = h.getState().currentSnapshot.nodes[0]!.disks[1]!.partitions.find((p) => p.id === 'p-mover');
    expect(onSecondDisk).toBeDefined();

    // Pressing [ from d2 lands on d1 at the aligned left boundary (>= offAlignedEnd),
    // and another [ wraps cleanly back to d2 without sticking on no_change
    press('[');
    const backOnD1 = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-mover');
    expect(backOnD1).toBeDefined();
    expect(backOnD1!.startBytes).toBeGreaterThanOrEqual(offAlignedEnd);

    press('[');
    expect(h.getState().currentSnapshot.nodes[0]!.disks[1]!.partitions.find((p) => p.id === 'p-mover')).toBeDefined();

    // Also test pressing [ directly from d1's middle (200 GiB -> offAlignedEnd -> d2)
    h.reset();
    press('[');
    const slidLeft = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-mover');
    expect(slidLeft).toBeDefined();
    expect(slidLeft!.startBytes).toBeGreaterThanOrEqual(offAlignedEnd);
    expect(slidLeft!.startBytes).toBeLessThan(200 * GIB);

    press('[');
    expect(h.getState().currentSnapshot.nodes[0]!.disks[1]!.partitions.find((p) => p.id === 'p-mover')).toBeDefined();

    h.destroy();
  });

  it('positions ruler ticks at exact 0%-100% offsets and avoids duplicate 0 B labels on zero-size disks', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    const firstRuler = h.element.querySelector('.as-dp-ruler')!;
    const ticks = Array.from(firstRuler.querySelectorAll<HTMLElement>('.as-dp-ruler-tick'));
    expect(ticks.map((t) => t.style.insetInlineStart)).toEqual(['0%', '25%', '50%', '75%', '100%']);
    h.destroy();

    const zeroSnap: DiskLayoutSnapshot = {
      id: 'zero-disk',
      nodes: [
        {
          id: 'n0',
          name: 'n0',
          disks: [
            {
              id: 'd0',
              device: '/dev/null0',
              model: 'Empty',
              bus: 'VirtIO',
              tableType: 'GPT',
              sizeBytes: 0,
              partitions: [],
            },
          ],
        },
      ],
    };
    const hZero = renderDiskPartitionPlanner(zeroSnap);
    document.body.replaceChildren(hZero.element);
    const zeroTicks = Array.from(hZero.element.querySelectorAll<HTMLElement>('.as-dp-ruler-tick'));
    expect(zeroTicks.map((t) => t.textContent)).toEqual(['0', '0 B']);
    expect(zeroTicks.map((t) => t.style.insetInlineStart)).toEqual(['0%', '100%']);
    hZero.destroy();
  });

  it('aligns same-disk drop footprint preview with actual landing offset and clears on blur or released mouse button', () => {
    const snap: DiskLayoutSnapshot = {
      id: 'same-disk-footprint',
      nodes: [
        {
          id: 'n1',
          name: 'n1',
          disks: [
            {
              id: 'd1',
              device: '/dev/nvme0n1',
              model: 'NVMe',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 1000 * GIB,
              partitions: [
                {
                  id: 'p-mover',
                  label: 'Mover',
                  fsType: 'ext4',
                  startBytes: 0,
                  sizeBytes: 100 * GIB,
                  usedBytes: 40 * GIB,
                },
                {
                  id: 'p-barrier',
                  label: 'Barrier',
                  fsType: 'xfs',
                  startBytes: 100 * GIB,
                  sizeBytes: 100 * GIB,
                  usedBytes: 50 * GIB,
                  locked: true,
                },
              ],
            },
          ],
        },
      ],
    };

    const h = renderDiskPartitionPlanner(snap);
    document.body.replaceChildren(h.element);

    const gap = h.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d1"]')!;
    vi.spyOn(gap, 'getBoundingClientRect').mockReturnValue({
      left: 200,
      top: 40,
      right: 1000,
      bottom: 108,
      width: 800,
      height: 68,
      x: 200,
      y: 40,
      toJSON: () => ({}),
    });

    const partEl = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-mover"]')!;
    partEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 70, pointerId: 1, button: 0, pointerType: 'mouse', buttons: 1 }));
    // Pointer near 95% of the 800px gap (x = 960): gap is 800 GiB, part is 100 GiB => maxOffset = 700 GiB => 0.95 * 700 = 665 GiB => 83.125%
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 960, clientY: 70, pointerId: 1, pointerType: 'mouse', buttons: 1 }));

    const fp = gap.querySelector<HTMLElement>('.as-dp-gap-footprint');
    expect(fp).not.toBeNull();
    expect(parseFloat(fp!.style.insetInlineStart)).toBeCloseTo(83.13, 1);
    expect(parseFloat(fp!.style.width)).toBeCloseTo(12.5, 1);

    // Window blur cancels drag and removes footprint
    window.dispatchEvent(new Event('blur'));
    expect(h.element.querySelectorAll('.as-dp-gap-footprint')).toHaveLength(0);
    expect(h.element.querySelector<HTMLElement>('.as-dp-drag-ghost')!.hidden).toBe(true);
    expect(h.getState().operations).toHaveLength(0);

    // Mouse move with buttons === 0 also cancels active drag without committing on subsequent pointerup
    const gap2 = h.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d1"]')!;
    vi.spyOn(gap2, 'getBoundingClientRect').mockReturnValue({
      left: 200,
      top: 40,
      right: 1000,
      bottom: 108,
      width: 800,
      height: 68,
      x: 200,
      y: 40,
      toJSON: () => ({}),
    });
    const partEl2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p-mover"]')!;
    partEl2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 70, pointerId: 2, button: 0, pointerType: 'mouse', buttons: 1 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 960, clientY: 70, pointerId: 2, pointerType: 'mouse', buttons: 1 }));
    expect(h.element.querySelectorAll('.as-dp-gap-footprint')).toHaveLength(1);
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 960, clientY: 70, pointerId: 2, pointerType: 'mouse', buttons: 0 }));
    expect(h.element.querySelectorAll('.as-dp-gap-footprint')).toHaveLength(0);
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 960, clientY: 70, pointerId: 2, pointerType: 'mouse', buttons: 0 }));
    expect(h.getState().operations).toHaveLength(0);

    h.destroy();
  });

  it('supports configurable surface ("card" | "plain") and Apply button with onApply callback', async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const h = renderDiskPartitionPlanner(makeFixture(), { onApply });
    document.body.replaceChildren(h.element);

    // Default surface is 'card'
    expect(h.element.dataset['surface']).toBe('card');

    // Apply button is disabled when there are 0 pending operations
    const getApplyBtn = () => h.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(getApplyBtn()).not.toBeNull();
    expect(getApplyBtn().disabled).toBe(true);
    expect(await h.applyPlan()).toBeNull();
    expect(onApply).not.toHaveBeenCalled();

    // Switching surface via update() works cleanly
    h.update(makeFixture(), { surface: 'plain' });
    expect(h.element.dataset['surface']).toBe('plain');
    h.update(makeFixture(), { surface: 'card' });
    expect(h.element.dataset['surface']).toBe('card');

    // Performing an operation enables Apply and renders the padded operations list
    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    expect(h.element.querySelector('.as-dp-op-list')).not.toBeNull();
    expect(getApplyBtn().disabled).toBe(false);

    // Clicking Apply invokes onApply with the structured plan export and shows Applied feedback
    getApplyBtn().click();
    await Promise.resolve();
    await Promise.resolve();
    expect(onApply).toHaveBeenCalledTimes(1);
    const passedPlan = onApply.mock.calls[0]![0];
    expect(passedPlan.operationCount).toBe(1);
    expect(passedPlan.nonDestructive).toBe(true);
    expect(getApplyBtn().textContent).toContain('Applied');

    // Apply is omitted completely in readOnly mode (not just disabled)
    const ro = renderDiskPartitionPlanner(makeFixture(), { readOnly: true, onApply });
    expect(ro.element.querySelector('[data-dp-action="apply"]')).toBeNull();
    expect(ro.element.querySelector('[data-dp-action="undo"]')).toBeNull();
    expect(ro.element.querySelector('[data-dp-action="redo"]')).toBeNull();
    expect(ro.element.querySelector('[data-dp-action="reset"]')).toBeNull();
    expect(ro.element.querySelector('[data-dp-action="copy"]')).not.toBeNull();
    ro.destroy();

    h.destroy();
  });

  it('uses zero inline style attributes in catalogue/src/pages/disk-planner.ts and defines breakout feed CSS', () => {
    const pageSrc = readFileSync(resolve(repoRoot, 'catalogue/src/pages/disk-planner.ts'), 'utf8');
    expect(pageSrc).not.toMatch(/\bstyle\s*:\s*['"`]/);
    expect(pageSrc).not.toMatch(/\bstyle\s*=\s*['"`]/);
    expect(pageSrc).not.toMatch(/setAttribute\(\s*['"`]style['"`]/);

    const studioCss = readFileSync(resolve(repoRoot, 'catalogue/src/studio.css'), 'utf8');
    expect(studioCss).toContain('.dp-feed');
    expect(studioCss).toContain('--prose:');
    expect(studioCss).toContain('--breakout:');
    expect(studioCss).toContain('.dp-feed-mount');
  });

  it('preserves pending operations and undo stack when updating display options without a new snapshot', () => {
    const h = renderDiskPartitionPlanner(makeFixture(), { surface: 'card', onApply: vi.fn() });
    document.body.replaceChildren(h.element);

    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    expect(h.getState().operations).toHaveLength(1);
    expect(h.getState().canUndo).toBe(true);

    h.update(undefined, { surface: 'plain', showUsedOverlay: false });
    expect(h.element.dataset['surface']).toBe('plain');
    expect(h.getState().operations).toHaveLength(1);
    expect(h.getState().canUndo).toBe(true);
    expect(h.getState().initialSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(100 * GIB);
    expect(h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(120 * GIB);

    h.destroy();
  });

  it('keeps focus inside planner when pressing Apply and syncs accessible name with status text', async () => {
    let resolveApply!: () => void;
    const onApply = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveApply = resolve;
        }),
    );
    const h = renderDiskPartitionPlanner(makeFixture(), { onApply });
    document.body.replaceChildren(h.element);

    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const applyBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    applyBtn.focus();
    expect(document.activeElement).toBe(applyBtn);

    applyBtn.click();
    // During in-flight apply: status text and aria-label say Applying…, focus is NOT on body
    const applyingBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(applyingBtn.disabled).toBe(true);
    expect(applyingBtn.textContent).toContain('Applying…');
    expect(applyingBtn.getAttribute('aria-label')).toBe('Applying…');
    expect(document.activeElement).not.toBe(document.body);
    expect(h.element.contains(document.activeElement)).toBe(true);

    // Mutating operations are locked during in-flight apply
    const lockedResize = h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 130 * GIB });
    expect(lockedResize.ok).toBe(false);
    expect(lockedResize.validation.code).toBe('applying');
    expect(h.undo()).toBe(false);

    resolveApply();
    await Promise.resolve();
    await Promise.resolve();

    // After resolve: applied ops cleared, baseline updated, second Apply cannot resend, focus still inside planner
    expect(h.getState().operations).toHaveLength(0);
    expect(h.getState().canUndo).toBe(false);
    expect(h.getState().initialSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(120 * GIB);
    const appliedBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(appliedBtn.disabled).toBe(true);
    expect(appliedBtn.textContent).toContain('Applied (1 op)');
    expect(appliedBtn.getAttribute('aria-label')).toBe('Applied (1 op)');
    expect(document.activeElement).not.toBe(document.body);
    expect(h.element.contains(document.activeElement)).toBe(true);
    expect(await h.applyPlan()).toBeNull();
    expect(onApply).toHaveBeenCalledTimes(1);

    h.destroy();
  });

  it('ignores stale async onApply resolution if update(snapshot) runs in flight', async () => {
    let resolveApply!: () => void;
    const onApply = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveApply = resolve;
        }),
    );
    const h = renderDiskPartitionPlanner(makeFixture(), { onApply });
    document.body.replaceChildren(h.element);

    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const applyPromise = h.applyPlan();

    // Replace layout while apply is in flight
    const base = makeFixture();
    const replacement: DiskLayoutSnapshot = {
      ...base,
      nodes: base.nodes.map((node, ni) =>
        ni !== 0
          ? node
          : {
              ...node,
              disks: node.disks.map((disk, di) =>
                di !== 0
                  ? disk
                  : {
                      ...disk,
                      partitions: disk.partitions.map((part, pi) =>
                        pi !== 1 ? part : { ...part, sizeBytes: 90 * GIB },
                      ),
                    },
              ),
            },
      ),
    };
    h.update(replacement);
    expect(h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(90 * GIB);

    // Now the stale apply finishes — it must NOT overwrite the replacement snapshot or show Applied
    resolveApply();
    expect(await applyPromise).toBeNull();
    expect(h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(90 * GIB);
    const applyBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(applyBtn.textContent).not.toContain('Applied');

    h.destroy();
  });

  it('shows Apply failed in accessible name when onApply rejects and keeps pending ops', async () => {
    const onApply = vi.fn().mockRejectedValue(new Error('boom'));
    const h = renderDiskPartitionPlanner(makeFixture(), { onApply });
    document.body.replaceChildren(h.element);

    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const result = await h.applyPlan();
    expect(result).toBeNull();
    expect(h.getState().operations).toHaveLength(1);
    const applyBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(applyBtn.disabled).toBe(false);
    expect(applyBtn.textContent).toContain('Apply failed');
    expect(applyBtn.getAttribute('aria-label')).toBe('Apply failed');

    h.destroy();
  });

  it('disables Apply and does not report Applied when no onApply handler is configured', async () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const applyBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(applyBtn.disabled).toBe(true);
    expect(await h.applyPlan()).toBeNull();
    expect(applyBtn.textContent).not.toContain('Applied');

    h.destroy();
  });

  it('includes as-root on the feed section and matches measure.ts narrow prose width', async () => {
    const { diskPlannerPage } = await import('../catalogue/src/pages/disk-planner.js');
    const page = diskPlannerPage();
    const ctx = {
      view: { path: 'surfaces/disk-planner', props: {}, mode: 'dark', skin: 'ergon', density: 'comfortable', font: 'system' },
      copy: () => {},
      go: () => {},
    } as any;
    const stageEl = page.stage(ctx) as HTMLElement;
    expect(stageEl.matches('section.thread.dp-feed.as-root')).toBe(true);

    const studioCss = readFileSync(resolve(repoRoot, 'catalogue/src/studio.css'), 'utf8');
    expect(studioCss).toContain('--prose-narrow: calc(100cqi - 32px);');
    page.close?.();
  });

  it('preserves pending operations and undo history when toggling display controls on the catalogue page', async () => {
    const { morph } = await import('../catalogue/src/dom.js');
    const { diskPlannerPage } = await import('../catalogue/src/pages/disk-planner.js');

    const page = diskPlannerPage();
    const makeCtx = (props: Record<string, string>, mode = 'dark', skin = 'ergon') => ({
      view: { path: 'surfaces/disk-planner', props, mode, skin, density: 'comfortable', font: 'system' },
      copy: () => {},
      go: () => {},
    });

    const ctx1 = makeCtx({ preset: 'cluster', surface: 'card' }) as any;
    const stageEl = page.stage(ctx1) as HTMLElement;
    document.body.replaceChildren(stageEl);
    page.after?.(stageEl, ctx1);

    const mount = stageEl.querySelector<HTMLElement>('[data-own="disk-planner-mount"]')!;
    const shadow = mount.shadowRoot!;

    // Trigger a resize via keyboard handle on a-root so we have 1 pending op and undo enabled
    const rightHandle = shadow.querySelector<HTMLElement>('.as-dp-handle-right[data-partition-id="a-root"]')!;
    rightHandle.focus();
    rightHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

    const statusEl = stageEl.querySelector<HTMLElement>('[data-own="disk-planner-apply-status"]')!;
    expect(statusEl.textContent).toBe('');
    expect(statusEl.hidden).toBe(true);
    expect(shadow.querySelectorAll('.as-dp-pending-toggle')).toHaveLength(1);
    expect(shadow.querySelectorAll('.as-dp-op-row')).toHaveLength(1);
    const undoBtnBefore = shadow.querySelector<HTMLButtonElement>('[data-dp-action="undo"]')!;
    expect(undoBtnBefore.disabled).toBe(false);

    // Toggle surface from 'card' -> 'plain' (exercises update(undefined, ...) path)
    const ctx2 = makeCtx({ preset: 'cluster', surface: 'plain' }) as any;
    const nextStageEl = page.stage(ctx2) as HTMLElement;
    morph(stageEl, nextStageEl);
    page.after?.(stageEl, ctx2);

    expect(shadow.querySelector<HTMLElement>('.as-dp')?.dataset['surface']).toBe('plain');
    expect(shadow.querySelectorAll('.as-dp-op-row')).toHaveLength(1);
    expect(statusEl.textContent).toBe('');
    expect(statusEl.hidden).toBe(true);
    const undoBtnAfter = shadow.querySelector<HTMLButtonElement>('[data-dp-action="undo"]')!;
    expect(undoBtnAfter.disabled).toBe(false);

    // Undo should still revert the operation performed before the surface toggle
    undoBtnAfter.click();
    expect(shadow.querySelectorAll('.as-dp-op-row')).toHaveLength(0);
    expect(shadow.querySelectorAll('.as-dp-pending-toggle')).toHaveLength(0);
    expect(statusEl.textContent).toBe('');
    expect(statusEl.hidden).toBe(true);

    page.close?.();
  });

  it('preserves the active theme/context when clicking Apply after switching theme on the catalogue page', async () => {
    const { morph } = await import('../catalogue/src/dom.js');
    const { diskPlannerPage } = await import('../catalogue/src/pages/disk-planner.js');

    const page = diskPlannerPage();
    const makeCtx = (props: Record<string, string>, mode = 'dark', skin = 'ergon') => ({
      view: { path: 'surfaces/disk-planner', props, mode, skin, density: 'comfortable', font: 'system' },
      copy: () => {},
      go: () => {},
    });

    const ctx1 = makeCtx({ preset: 'cluster', surface: 'card' }, 'dark', 'ergon') as any;
    const stageEl = page.stage(ctx1) as HTMLElement;
    document.body.replaceChildren(stageEl);
    page.after?.(stageEl, ctx1);

    const mount = stageEl.querySelector<HTMLElement>('[data-own="disk-planner-mount"]')!;
    const shadow = mount.shadowRoot!;

    // Create 1 pending operation while in dark / ergon theme
    const rightHandle = shadow.querySelector<HTMLElement>('.as-dp-handle-right[data-partition-id="a-root"]')!;
    rightHandle.focus();
    rightHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(shadow.querySelectorAll('.as-dp-op-row')).toHaveLength(1);

    // Switch theme/context to light / t3 without changing preset/display options
    const ctx2 = makeCtx({ preset: 'cluster', surface: 'card' }, 'light', 't3') as any;
    const nextStageEl = page.stage(ctx2) as HTMLElement;
    morph(stageEl, nextStageEl);
    page.after?.(stageEl, ctx2);

    const plannerBeforeApply = shadow.querySelector<HTMLElement>('.as-dp')!;
    expect(plannerBeforeApply.getAttribute('data-as-theme')).toBe('light');
    expect(plannerBeforeApply.getAttribute('data-as-scheme')).toBe('t3');

    // Click Apply — handleApply must sync using latestCtx (light / t3), not stale ctx1 (dark / ergon)
    const applyBtn = shadow.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    applyBtn.click();
    await Promise.resolve();
    await Promise.resolve();

    const statusEl = stageEl.querySelector<HTMLElement>('[data-own="disk-planner-apply-status"]')!;
    expect(statusEl.textContent).toContain('Applied 1 operation');
    const plannerAfterApply = shadow.querySelector<HTMLElement>('.as-dp')!;
    expect(mount.getAttribute('data-as-theme')).toBe('light');
    expect(mount.getAttribute('data-as-scheme')).toBe('t3');
    expect(plannerAfterApply.getAttribute('data-as-theme')).toBe('light');
    expect(plannerAfterApply.getAttribute('data-as-scheme')).toBe('t3');

    page.close?.();
  });

  it('ignores stale async onApply resolution and rejection when reset() runs in flight', async () => {
    // 1. Stale resolution after reset()
    let resolveApply!: () => void;
    const onApplyResolve = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveApply = resolve;
        }),
    );
    const h1 = renderDiskPartitionPlanner(makeFixture(), { onApply: onApplyResolve });
    document.body.replaceChildren(h1.element);

    h1.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const p1 = h1.applyPlan();
    expect(h1.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!.textContent).toContain('Applying…');

    h1.reset();
    expect(h1.getState().operations).toHaveLength(0);
    expect(h1.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(100 * GIB);
    // isApplying is cleared so new mutations are allowed immediately
    const postResetResize = h1.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 110 * GIB });
    expect(postResetResize.ok).toBe(true);
    expect(h1.getState().operations).toHaveLength(1);
    const applyBtn1 = h1.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(applyBtn1.disabled).toBe(false);
    expect(applyBtn1.textContent).not.toContain('Applying…');

    // Resolve the stale promise — must be ignored
    resolveApply();
    expect(await p1).toBeNull();
    expect(h1.getState().operations).toHaveLength(1);
    expect(h1.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-root')!.sizeBytes).toBe(110 * GIB);
    const applyBtn1After = h1.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(applyBtn1After.textContent).not.toContain('Applied');
    expect(applyBtn1After.disabled).toBe(false);
    h1.destroy();

    // 2. Stale rejection after reset()
    let rejectApply!: (err: Error) => void;
    const onApplyReject = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectApply = reject;
        }),
    );
    const h2 = renderDiskPartitionPlanner(makeFixture(), { onApply: onApplyReject });
    document.body.replaceChildren(h2.element);

    h2.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const p2 = h2.applyPlan();
    h2.reset();
    expect(h2.getState().operations).toHaveLength(0);

    // Reject the stale promise — must be ignored (no "Apply failed")
    rejectApply(new Error('stale failure'));
    expect(await p2).toBeNull();
    const applyBtn2After = h2.element.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    expect(applyBtn2After.textContent).not.toContain('Apply failed');
    h2.destroy();
  });
});

describe('disk-planner PR #47 review fixes', () => {
  const mockRect = (el: HTMLElement | null, left: number, top: number, right: number, bottom: number) => {
    if (!el) return;
    Object.defineProperty(el, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left, top, right, bottom, width: right - left, height: bottom - top }),
    });
  };

  function makeNonAdjacentFixture(): DiskLayoutSnapshot {
    // 500 GiB drive: [free 100][P1 100][P2 100][free 200]
    return {
      nodes: [
        {
          id: 'n1',
          name: 'node-1',
          disks: [
            {
              id: 'd1',
              device: '/dev/d1',
              model: 'Test Disk',
              bus: 'NVMe',
              tableType: 'GPT',
              sizeBytes: 500 * GIB,
              partitions: [
                { id: 'p1', label: 'P1', fsType: 'ext4', startBytes: 100 * GIB, sizeBytes: 100 * GIB, usedBytes: 10 * GIB },
                { id: 'p2', label: 'P2', fsType: 'ext4', startBytes: 200 * GIB, sizeBytes: 100 * GIB, usedBytes: 10 * GIB },
              ],
            },
          ],
        },
      ],
    };
  }

  it('uses move + footprint preview (not slide) when dragging onto a non-adjacent valid gap on the same drive', () => {
    const h = renderDiskPartitionPlanner(makeNonAdjacentFixture());
    document.body.replaceChildren(h.element);

    const bar = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    const p2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p2"]')!;
    const gaps = h.element.querySelectorAll<HTMLElement>('.as-dp-gap[data-disk-id="d1"]');
    const firstGap = gaps[0]!; // [0, 100 GiB]
    const lastGap = gaps[1]!; // [300 GiB, 500 GiB]
    mockRect(bar, 0, 10, 500, 78);
    mockRect(firstGap, 0, 10, 100, 78);
    mockRect(lastGap, 300, 10, 500, 78);

    const origElementFromPoint = (document as { elementFromPoint?: (x: number, y: number) => Element | null }).elementFromPoint;
    (document as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (x, y) => {
      if (y >= 10 && y <= 78 && x >= 0 && x <= 100) return firstGap;
      if (y >= 10 && y <= 78 && x >= 300 && x <= 500) return lastGap;
      return bar;
    };

    try {
      p2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 201, button: 0, clientX: 250, clientY: 40, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 201, clientX: 40, clientY: 40 }));

      // Must enter move+footprint mode on the non-adjacent gap, not slide mode.
      expect(p2.classList.contains('is-sliding')).toBe(false);
      expect(p2.style.transform).toBe('');
      expect(firstGap.classList.contains('is-drop-hover')).toBe(true);
      expect(firstGap.querySelector('.as-dp-gap-footprint')).not.toBeNull();
      expect(h.element.querySelector<HTMLElement>('.as-dp-drag-tooltip')!.textContent).toContain('Move P2 within /dev/d1');

      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 201, clientX: 40, clientY: 40 }));
      expect(h.getState().operations).toHaveLength(1);
      expect(h.getState().operations[0]!.type).toBe('move');
      const movedP2 = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p2')!;
      expect(movedP2.startBytes).toBe(0);
    } finally {
      if (origElementFromPoint) {
        (document as { elementFromPoint: typeof origElementFromPoint }).elementFromPoint = origElementFromPoint;
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      h.destroy();
    }
  });

  it('commits nothing on release when an in-drive slide is clamped at its original start position', () => {
    const h = renderDiskPartitionPlanner(makeNonAdjacentFixture());
    document.body.replaceChildren(h.element);

    const bar = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    const p2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p2"]')!;
    const gaps = h.element.querySelectorAll<HTMLElement>('.as-dp-gap[data-disk-id="d1"]');
    const firstGap = gaps[0]!; // [0, 100 GiB]
    mockRect(bar, 0, 10, 500, 78);
    mockRect(firstGap, 0, 10, 100, 78);

    const origElementFromPoint = (document as { elementFromPoint?: (x: number, y: number) => Element | null }).elementFromPoint;
    (document as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => bar;

    try {
      // Drag P2 left over P1 (clamped at 200 GiB because P1 is immediately adjacent on the left)
      p2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 202, button: 0, clientX: 250, clientY: 40, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 202, clientX: 150, clientY: 40 }));
      expect(p2.classList.contains('is-sliding')).toBe(true);
      expect(p2.style.transform).toBe('');
      expect(p2.previousElementSibling?.classList.contains('as-dp-gap-slide-temp')).toBe(false);
      expect(h.element.querySelector<HTMLElement>('.as-dp-drag-tooltip')!.textContent).toContain('Slide P2 within /dev/d1 (200 GiB)');

      // Even if pointerup happens over firstGap without a hover transition, clamped slide must commit nothing.
      (document as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => firstGap;
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 202, clientX: 50, clientY: 40 }));
      expect(h.getState().operations).toHaveLength(0);
      const stayedP2 = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p2')!;
      expect(stayedP2.startBytes).toBe(200 * GIB);
    } finally {
      if (origElementFromPoint) {
        (document as { elementFromPoint: typeof origElementFromPoint }).elementFromPoint = origElementFromPoint;
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      h.destroy();
    }
  });

  it('slides in the matching logical direction in RTL mode', () => {
    const h = renderDiskPartitionPlanner(makeNonAdjacentFixture());
    h.element.setAttribute('dir', 'rtl');
    h.element.style.direction = 'rtl';
    document.body.replaceChildren(h.element);

    const bar = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    const p2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p2"]')!;
    mockRect(bar, 0, 10, 500, 78);

    const origElementFromPoint = (document as { elementFromPoint?: (x: number, y: number) => Element | null }).elementFromPoint;
    (document as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => bar;

    try {
      // In RTL, logical start grows to the LEFT: dragging left (-50px) increases startBytes from 200 GiB to 250 GiB.
      p2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 203, button: 0, clientX: 250, clientY: 40, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 203, clientX: 200, clientY: 40 }));
      expect(p2.classList.contains('is-sliding')).toBe(true);
      expect(p2.style.transform).toBe('');
      expect(Number((p2.previousElementSibling as HTMLElement).dataset['sizeBytes'])).toBeCloseTo(50 * GIB, -3);
      expect(h.element.querySelector<HTMLElement>('.as-dp-drag-tooltip')!.textContent).toContain('250 GiB');

      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 203, clientX: 200, clientY: 40 }));
      expect(h.getState().operations).toHaveLength(1);
      const movedP2 = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p2')!;
      expect(movedP2.startBytes).toBe(250 * GIB);
    } finally {
      if (origElementFromPoint) {
        (document as { elementFromPoint: typeof origElementFromPoint }).elementFromPoint = origElementFromPoint;
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      h.destroy();
    }
  });

  it('does not invert slide direction for an LTR planner nested inside an RTL ancestor', () => {
    const h = renderDiskPartitionPlanner(makeNonAdjacentFixture());
    const rtlAncestor = document.createElement('div');
    rtlAncestor.setAttribute('dir', 'rtl');
    rtlAncestor.style.direction = 'rtl';
    h.element.setAttribute('dir', 'ltr');
    h.element.style.direction = 'ltr';
    rtlAncestor.appendChild(h.element);
    document.body.replaceChildren(rtlAncestor);

    const bar = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    const p2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p2"]')!;
    mockRect(bar, 0, 10, 500, 78);

    const origElementFromPoint = (document as { elementFromPoint?: (x: number, y: number) => Element | null }).elementFromPoint;
    (document as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => bar;

    try {
      // Computed direction is LTR despite the RTL ancestor: dragging right (+50px) increases startBytes from 200 GiB to 250 GiB.
      p2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 204, button: 0, clientX: 250, clientY: 40, bubbles: true }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 204, clientX: 300, clientY: 40 }));
      expect(p2.classList.contains('is-sliding')).toBe(true);
      expect(p2.style.transform).toBe('');
      expect(Number((p2.previousElementSibling as HTMLElement).dataset['sizeBytes'])).toBeCloseTo(50 * GIB, -3);
      expect(h.element.querySelector<HTMLElement>('.as-dp-drag-tooltip')!.textContent).toContain('250 GiB');

      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 204, clientX: 300, clientY: 40 }));
      expect(h.getState().operations).toHaveLength(1);
      const movedP2 = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p2')!;
      expect(movedP2.startBytes).toBe(250 * GIB);
    } finally {
      if (origElementFromPoint) {
        (document as { elementFromPoint: typeof origElementFromPoint }).elementFromPoint = origElementFromPoint;
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      h.destroy();
    }
  });

  it('assigns unique pending-ops panel IDs matching aria-controls across multiple planners', () => {
    const h1 = renderDiskPartitionPlanner(makeFixture());
    const h2 = renderDiskPartitionPlanner(makeFixture());
    const wrap = document.createElement('div');
    wrap.append(h1.element, h2.element);
    document.body.replaceChildren(wrap);

    h1.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    h2.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });

    const toggle1 = h1.element.querySelector<HTMLButtonElement>('.as-dp-pending-toggle')!;
    const panel1 = h1.element.querySelector<HTMLElement>('.as-dp-pending-fold')!;
    const toggle2 = h2.element.querySelector<HTMLButtonElement>('.as-dp-pending-toggle')!;
    const panel2 = h2.element.querySelector<HTMLElement>('.as-dp-pending-fold')!;

    expect(panel1.id).not.toBe('');
    expect(panel2.id).not.toBe('');
    expect(panel1.id).not.toBe(panel2.id);
    expect(toggle1.getAttribute('aria-controls')).toBe(panel1.id);
    expect(toggle2.getAttribute('aria-controls')).toBe(panel2.id);

    h1.destroy();
    h2.destroy();
  });

  it('keeps keyboard focus inside the planner when switching to readOnly or removing the last pending op', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    // 1. Focus Undo button, switch to readOnly -> focus moves to Copy JSON button (not body)
    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });
    const undoBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="undo"]')!;
    undoBtn.focus();
    expect(document.activeElement).toBe(undoBtn);

    h.update(undefined, { readOnly: true });
    const copyBtn = h.element.querySelector<HTMLButtonElement>('[data-dp-action="copy"]')!;
    expect(document.activeElement).toBe(copyBtn);

    // 2. Focus pending-ops disclosure toggle, undo last op -> focus moves to a focusable control (not body)
    h.update(undefined, { readOnly: false });
    const toggle = h.element.querySelector<HTMLButtonElement>('.as-dp-pending-toggle')!;
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    h.undo();
    expect(h.element.querySelector('.as-dp-pending-toggle')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(h.element.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute('data-dp-action')).toBe('copy');

    h.destroy();
  });

  it('wraps capacity label byte values in <bdi> elements for RTL legibility', () => {
    const h = renderDiskPartitionPlanner(makeFixture());
    document.body.replaceChildren(h.element);

    const firstCap = h.element.querySelector<HTMLElement>('.as-dp-disk-cap')!;
    const bdis = Array.from(firstCap.querySelectorAll('bdi')).map((b) => b.textContent);
    expect(bdis).toEqual(['278 GiB', '500 GiB']);
    expect(firstCap.textContent?.trim()).toBe('278 GiB / 500 GiB free');

    h.destroy();
  });

  it('reduces drive card padding at narrow viewports and prevents gap titles from wrapping letter-by-letter', () => {
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    expect(css).toMatch(/@media\s*\(max-width:\s*480px\)\s*\{[\s\S]*?\.as-dp-disk\s*\{[\s\S]*?padding:\s*var\(--as-space-2\)/);
    const titleStart = css.indexOf('.as-dp-gap-title {');
    const titleEnd = css.indexOf('}', titleStart);
    const titleRule = css.slice(titleStart, titleEnd);
    expect(titleRule).toContain('white-space: nowrap');
    expect(titleRule).toContain('overflow: hidden');
    expect(titleRule).toContain('text-overflow: ellipsis');
  });

  it('scopes card surface strictly to .as-dp-nodes so footer buttons and pending ops sit outside', () => {
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    const cardRootStart = css.indexOf('.as-dp[data-surface="card"] {');
    const cardRootRule = css.slice(cardRootStart, css.indexOf('}', cardRootStart));
    expect(cardRootRule).toContain('background: transparent');
    expect(cardRootRule).toContain('border: 0');
    expect(cardRootRule).toContain('padding: 0');

    const cardNodesStart = css.indexOf('.as-dp[data-surface="card"] .as-dp-nodes {');
    const cardNodesRule = css.slice(cardNodesStart, css.indexOf('}', cardNodesStart));
    expect(cardNodesRule).toContain('background: var(--as-bg-elevated)');
    expect(cardNodesRule).toContain('border: 1px solid var(--as-border-hairline)');
    expect(cardNodesRule).toContain('border-radius: var(--as-radius-lg)');
    expect(cardNodesRule).toContain('padding: var(--as-space-4) var(--as-space-5)');

    const h = renderDiskPartitionPlanner(makeFixture(), { surface: 'card' });
    document.body.replaceChildren(h.element);
    h.resizePartition({ partitionId: 'p-root', edge: 'right', newSizeBytes: 120 * GIB });

    const nodesBox = h.element.querySelector<HTMLElement>('.as-dp-nodes')!;
    const footer = h.element.querySelector<HTMLElement>('footer.as-dp-footer')!;
    expect(nodesBox.contains(footer)).toBe(false);
    expect(h.element.querySelectorAll('.as-dp-pending-toggle')).toHaveLength(1);
    expect(h.element.querySelectorAll('.as-dp-pending-fold')).toHaveLength(1);
    expect(nodesBox.querySelector('.as-dp-pending-toggle')).toBeNull();
    expect(nodesBox.querySelector('.as-dp-actions')).toBeNull();
    h.destroy();
  });

  it('keeps live-mutated adjacent gap in slide mode across multiple pointermove events without drop-target highlight or snap-back', () => {
    const h = renderDiskPartitionPlanner(makeNonAdjacentFixture());
    document.body.replaceChildren(h.element);

    const bar = h.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    const p2 = h.element.querySelector<HTMLElement>('.as-dp-part[data-partition-id="p2"]')!;
    const afterGap = p2.nextElementSibling as HTMLElement;
    expect(afterGap.classList.contains('as-dp-gap')).toBe(true);
    mockRect(bar, 0, 10, 500, 78);

    const origElementFromPoint = (document as { elementFromPoint?: (x: number, y: number) => Element | null }).elementFromPoint;
    (document as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => afterGap;

    try {
      p2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 205, button: 0, clientX: 250, clientY: 40, bubbles: true }));

      // Sequential pointer moves over the live-mutated adjacent gap.
      // After the first move, afterGap's data-start-bytes / data-size-bytes are mutated live,
      // so an attribute-based adjacency check would falsely treat it as non-adjacent and snap back.
      const steps: Array<{ clientX: number; expectedOffsetBytes: number }> = [
        { clientX: 270, expectedOffsetBytes: 20 * GIB },
        { clientX: 295, expectedOffsetBytes: 45 * GIB },
        { clientX: 320, expectedOffsetBytes: 70 * GIB },
        { clientX: 340, expectedOffsetBytes: 90 * GIB },
      ];

      for (const step of steps) {
        window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 205, clientX: step.clientX, clientY: 40 }));
        expect(p2.classList.contains('is-sliding')).toBe(true);
        expect(afterGap.classList.contains('as-dp-drop-valid')).toBe(false);
        expect(afterGap.classList.contains('as-dp-drop-invalid')).toBe(false);
        expect(afterGap.classList.contains('is-drop-hover')).toBe(false);
        expect(afterGap.querySelector('.as-dp-gap-footprint')).toBeNull();
        const leadingGap = p2.previousElementSibling as HTMLElement;
        expect(leadingGap.classList.contains('as-dp-gap-slide-temp')).toBe(true);
        expect(Number(leadingGap.dataset['sizeBytes'])).toBeCloseTo(step.expectedOffsetBytes, -3);
        expect(Number(afterGap.dataset['startBytes'])).toBeCloseTo(300 * GIB + step.expectedOffsetBytes, -3);
      }

      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 205, clientX: 340, clientY: 40 }));
      expect(h.getState().operations).toHaveLength(1);
      const movedP2 = h.getState().currentSnapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p2')!;
      expect(movedP2.startBytes).toBe(290 * GIB);
    } finally {
      if (origElementFromPoint) {
        (document as { elementFromPoint: typeof origElementFromPoint }).elementFromPoint = origElementFromPoint;
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      h.destroy();
    }
  });

  it('does not emit a duplicate pending-operations count from catalogue measured()', async () => {
    const { diskPlannerPage } = await import('../catalogue/src/pages/disk-planner.js');
    const page = diskPlannerPage();
    const ctx = {
      view: { path: 'surfaces/disk-planner', props: {}, mode: 'dark', skin: 'ergon', density: 'comfortable', font: 'system' },
      set: () => {},
      copy: () => {},
      announce: () => {},
      motion: 'reduced',
    } as any;

    const stageEl = page.stage(ctx) as HTMLElement;
    document.body.replaceChildren(stageEl);
    page.after?.(stageEl, ctx);

    // Clean state: measured() emits nothing (no stale "0 pending operations" in toolbar)
    expect(page.measured?.(ctx)).toBeNull();

    // Create a pending operation by resizing via a partition handle's keyboard shortcut
    const mount = stageEl.querySelector<HTMLElement>('[data-own="disk-planner-mount"]')!;
    const shadow = mount.shadowRoot!;
    const handle = shadow.querySelector<HTMLElement>('.as-dp-handle[data-edge="right"]')!;
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));

    // Planner itself shows strictly one pending-operations disclosure, and measured() stays empty
    expect(shadow.querySelectorAll('.as-dp-pending-toggle')).toHaveLength(1);
    expect(shadow.querySelector('.as-dp-pending-toggle')!.textContent).toContain('1 pending operation');
    expect(page.measured?.(ctx)).toBeNull();

    // After Apply, measured() still never emits a pending-operations count (only applied summary if set)
    const applyBtn = shadow.querySelector<HTMLButtonElement>('[data-dp-action="apply"]')!;
    applyBtn.click();
    await Promise.resolve();
    const measuredAfterApply = page.measured?.(ctx) as HTMLElement | null;
    expect(measuredAfterApply?.textContent ?? '').not.toContain('pending operation');

    page.close?.();
  });
});
