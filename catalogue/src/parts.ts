// The surfaces of one thread: what stands in its feed, and the approval in its composer. Each page has its own set. So a person
// meets every surface where the work happens, in the middle of a conversation, and never as a box on an empty page.
import { Approval } from './approval.js';
import { Choice, Results, TOOLS_DOC, picture } from './composites.js';
import { h } from './dom.js';
import { Editable } from './editable.js';
import { Surfaces } from './preview/live.js';
import type { Part } from './thread.js';
import { Triage } from './triage.js';
import { Wire } from './wire.js';

export type PartName = 'tools' | 'choice' | 'results' | 'draft' | 'picture' | 'triage';

export interface PartHooks {
  /** With no name, the approval or the list of traffic changed. */
  readonly changed: (part?: PartName) => void;
  /** Puts a text into the composer of the thread. */
  readonly compose: (text: string) => void;
  /** The approval in the composer has another state. */
  readonly answered?: (() => void) | undefined;
}

/** A surface that a person uses stands on a ground of its own, and it can be wider than the text. */
const object = (draw: () => HTMLElement): Part => ({ wide: true, draw: () => h('div', { class: 'object' }, draw()) });

export class ThreadSurfaces {
  readonly wire: Wire;
  readonly approval: Approval;
  readonly draft: Editable;
  triage: Triage;
  choice: Choice;
  private results: Results;
  private readonly tools: Surfaces;
  private readonly asks: Surfaces;

  constructor(
    private readonly id: string,
    private readonly hooks: PartHooks,
  ) {
    const { changed, answered } = hooks;
    this.wire = new Wire(() => changed());
    this.tools = new Surfaces(() => changed('tools'));
    this.asks = new Surfaces(() => changed());
    this.approval = new Approval(this.wire, () => {
      answered?.();
      changed();
    });
    this.draft = new Editable(new Surfaces(() => changed('draft')), this.wire, () => changed('draft'));
    [this.triage, this.choice, this.results] = this.fresh();
  }

  private fresh(): readonly [Triage, Choice, Results] {
    const { id, wire, hooks } = this;
    return [new Triage(id, wire, { changed: () => hooks.changed('triage'), compose: hooks.compose }), new Choice(wire, () => hooks.changed('choice')), new Results(`${id}-results`, () => hooks.changed('results'))];
  }

  /** Every surface as it is when the thread opens. */
  reset(): void {
    this.stop();
    this.wire.clear();
    this.approval.state = 'pending';
    this.asks.reset('demo-approval');
    this.tools.reset('demo-tools');
    this.draft.load('normal');
    [this.triage, this.choice, this.results] = this.fresh();
  }

  /** Ends everything that still waits for a host. */
  stop(): void {
    this.triage.stop();
    this.choice.stop();
    this.draft.stop();
  }

  part(name: string): Part {
    switch (name as PartName) {
      case 'triage':
        return object(() => this.triage.draw());
      case 'choice':
        return object(() => this.choice.draw());
      case 'draft':
        return object(() => this.draft.draw());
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
