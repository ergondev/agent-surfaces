// The surfaces of one thread: what stands in its feed, and the approval in its composer. Each page has its own set. So a person
// meets every surface where the work happens, in the middle of a conversation, and never as a box on an empty page.
import { Approval } from './approval.js';
import { BottomPill } from './bottom-pill.js';
import { Choice, Results, TOOLS_DOC, picture } from './composites.js';
import { h } from './dom.js';
import { Editable } from './editable.js';
import { Surfaces } from './preview/live.js';
import type { SurfaceDoc } from '../../src/runtime/index.js';
import type { Part } from './thread.js';
import { Triage } from './triage.js';
import { Wire } from './wire.js';

export type PartName = 'tools' | 'choice' | 'results' | 'draft' | 'picture' | 'triage';

export interface PartHooks {
  /** With no name, the approval or the list of traffic changed. */
  readonly changed: (part?: string) => void;
  /** Puts a text into the composer of the thread. */
  readonly compose: (text: string) => void;
  /** The approval in the composer has another state. */
  readonly answered?: (() => void) | undefined;
}

/** An open editorial breakout surface with crisp hairline dividers rather than a heavy box. */
const breakout = (draw: () => HTMLElement): Part => ({ wide: true, draw: () => h('div', { class: 'breakout-surface' }, draw()) });

export class ThreadSurfaces {
  readonly wire: Wire;
  readonly approval: Approval;
  readonly pill: BottomPill;
  readonly draft: Editable;
  triage: Triage;
  choice: Choice;
  private results: Results;
  private readonly tools: Surfaces;
  private readonly asks: Surfaces;
  private readonly dynamic = new Map<string, Surfaces>();
  private readonly dynamicDocs = new Map<string, SurfaceDoc>();

  constructor(
    private readonly id: string,
    private readonly hooks: PartHooks,
  ) {
    const { changed, answered, compose } = hooks;
    this.wire = new Wire(() => changed());
    this.tools = new Surfaces(() => changed('tools'));
    this.asks = new Surfaces(() => changed());
    this.approval = new Approval(this.wire, () => {
      answered?.();
      changed();
    });
    this.pill = new BottomPill(this.wire, { changed: () => changed(), compose });
    this.draft = new Editable(new Surfaces(() => changed('draft')), this.wire, () => changed('draft'));
    [this.triage, this.choice, this.results] = this.fresh();
  }

  private fresh(): readonly [Triage, Choice, Results] {
    const { id, wire, hooks } = this;
    const pillStateOf = (status: string): 'pending' | 'approved' | 'deferred' =>
      status === 'deferred' || status === 'parked'
        ? 'deferred'
        : status === 'needs_decision' || status === 'open'
          ? 'pending'
          : 'approved';
    const syncPill = (triage: Triage): void => {
      this.pill.syncTriageApprovals(new Map(triage.findings.map((f) => [f.id, pillStateOf(f.status)])));
    };
    const triage = new Triage(id, wire, {
      changed: () => {
        syncPill(triage);
        hooks.changed('triage');
      },
      compose: hooks.compose,
      openPill: (findingIds) => {
        const items = findingIds
          .map((fid) => triage.findings.find((f) => f.id === fid))
          .filter((f): f is NonNullable<typeof f> => f !== undefined)
          .map((f) => ({
            id: f.id,
            title: f.title,
            ...(f.summary ? { summary: f.summary } : {}),
            state: pillStateOf(f.status),
            onApprove: () => {
              void triage.approve([f.id]).finally(() => syncPill(triage));
            },
            onDefer: () => {
              void triage.defer([f.id]).finally(() => syncPill(triage));
            },
          }));
        if (items.length > 0) {
          this.pill.openTriageApprovals(items, items.length === 1 ? items[0]!.id : undefined);
        } else {
          this.pill.panel = 'approvals';
          hooks.changed();
        }
      },
    });
    return [triage, new Choice(wire, () => hooks.changed('choice')), new Results(`${id}-results`, () => hooks.changed('results'))];
  }

  /** Every surface as it is when the thread opens. */
  reset(): void {
    this.stop();
    this.wire.clear();
    this.approval.state = 'pending';
    this.pill.reset();
    this.asks.reset('demo-approval');
    this.tools.reset('demo-tools');
    this.clearDynamicParts();
    this.draft.load('markdown_edit');
    [this.triage, this.choice, this.results] = this.fresh();
  }

  /** Registers a dynamic SurfaceDoc part from a loaded transcript fixture. */
  registerDynamicPart(id: string, doc: SurfaceDoc): void {
    this.dynamic.get(id)?.reset(doc.id);
    this.dynamic.set(id, new Surfaces(() => this.hooks.changed(id)));
    this.dynamicDocs.set(id, doc);
  }

  /** Removes all registered dynamic SurfaceDoc parts. */
  clearDynamicParts(): void {
    for (const [key, surfaces] of this.dynamic.entries()) {
      const doc = this.dynamicDocs.get(key);
      if (doc) surfaces.reset(doc.id);
    }
    this.dynamic.clear();
    this.dynamicDocs.clear();
  }

  /** Ends everything that still waits for a host. */
  stop(): void {
    this.triage.stop();
    this.choice.stop();
    this.draft.stop();
  }

  part(name: string): Part {
    const doc = this.dynamicDocs.get(name);
    const surfaces = this.dynamic.get(name);
    if (doc && surfaces) return breakout(() => surfaces.draw(doc));
    switch (name as PartName) {
      case 'triage':
        return breakout(() => this.triage.draw());
      case 'choice':
        return breakout(() => this.choice.draw());
      case 'draft':
        return breakout(() => this.draft.draw());
      case 'results':
        return { wide: true, draw: () => this.results.draw() };
      case 'picture':
        return { wide: true, draw: picture };
      case 'tools':
        return { draw: () => this.tools.draw(TOOLS_DOC) };
    }
  }

  /** The approval for the composer pill. */
  ask(): HTMLElement {
    return this.approval.draw(this.asks);
  }
}
