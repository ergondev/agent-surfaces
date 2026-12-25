// What a page of the catalogue is. The studio draws the frame, the state row and the inspector from it.
import type { ComponentManifestV1 } from '../../src/contracts/index.js';
import { h, type Child } from './dom.js';
import type { Skin, TokenMap } from './overlay.js';
import type { Control } from './specs.js';
import type { View } from './view.js';

export interface Ctx {
  readonly view: View;
  /** All token values of the stage, with the skin and the tweaks. */
  readonly tokens: TokenMap;
  readonly skin: Skin;
  /** Changes the address and draws again. A new path makes a new entry in the history. */
  go(change: Partial<View>): void;
  href(path: string): string;
  redraw(): void;
  copy(text: string, what: string): void;
}

export interface Page {
  readonly path: string;
  readonly title: string;
  readonly group: string;
  readonly summary: string;
  readonly version: string;
  readonly label: ComponentManifestV1['label'];
  readonly changes: ComponentManifestV1['changes'];
  /** Parts of the contract that this preview does not show yet. */
  readonly gaps?: string;
  readonly states?: readonly { readonly id: string; readonly label: string }[];
  readonly controls?: Readonly<Record<string, Control>>;
  /** The value of a control when the address does not name it. */
  value?(name: string, view: View): unknown;
  /** Buttons above the frame. */
  tools?(ctx: Ctx): Child;
  /** Inside the frame, on the neutral canvas. Each preview is an `item`, and each word around it has the class `on-canvas`. */
  stage(ctx: Ctx): Child;
  /** Under the frame, with the tokens of the studio. */
  below?(ctx: Ctx): Child;
  /** Runs after each drawing. An element with `data-own` belongs to the page. */
  after?(stage: HTMLElement, ctx: Ctx): void;
  close?(): void;
}

/** One preview. What is inside belongs to the component, and what is around it on the canvas belongs to the catalogue. */
export const item = (...children: Child[]): HTMLElement => h('div', { class: 'item as-root' }, children);

export const VERSION = '0.1.0';
export const FIRST: ComponentManifestV1['changes'] = [{ version: VERSION, date: '2026-12-25', text: 'First preview for review.' }];

export const LABELS: Readonly<Record<ComponentManifestV1['label'], string>> = { draft: 'Draft', review: 'In review', approved: 'Approved', deprecated: 'Deprecated' };
