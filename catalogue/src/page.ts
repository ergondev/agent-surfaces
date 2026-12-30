// What a page of the catalogue is. The studio draws the frame, the state row and the inspector from it, and the guide draws a section.
import type { ComponentManifestV1 } from '../../src/contracts/index.js';
import { h, type Child } from './dom.js';
import type { Skin, TokenMap } from './overlay.js';
import type { Control } from './specs.js';
import type { View } from './view.js';

export interface Ctx {
  /** In the guide, each section has its own path, state and props here. */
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

/** A text to copy. `json` is a surface document, and `ts` is code. */
export interface Snippet {
  readonly title: string;
  readonly language: 'json' | 'ts' | 'css';
  readonly text: string;
}

/** `live`: the agent UI and its surfaces. `transcript`: each rich transcript part alone. `reference`: the parts that they are made from. */
export type Area = 'live' | 'transcript' | 'foundations' | 'reference';

export interface Page {
  readonly path: string;
  readonly title: string;
  /** The part of the list of pages where it stands. */
  readonly area: Area;
  /** The chapter of the guide. */
  readonly group: string;
  readonly summary: string;
  readonly version: string;
  readonly label: ComponentManifestV1['label'];
  readonly changes: ComponentManifestV1['changes'];
  /** Short rules for the guide. */
  readonly rules?: readonly string[];
  /** Parts of the contract that this preview does not show yet. */
  readonly gaps?: string;
  /** The width in pixels that the surface needs for its complete layout. The side panes become narrow to give it. */
  readonly wants?: number;
  readonly states?: readonly { readonly id: string; readonly label: string }[];
  readonly controls?: Readonly<Record<string, Control>>;
  /** The value of a control when the address does not name it. */
  value?(name: string, view: View): unknown;
  /** Buttons above the frame. */
  tools?(ctx: Ctx): Child;
  /** More controls of this page. They stand in the inspector when it is open, and above the frame when it is not. */
  panel?(ctx: Ctx): Child;
  /** One line that says what the page measures now. A wide studio shows it beside the name, so the surface gets the height. Everywhere else it stands on the canvas, above the frame. */
  measured?(ctx: Ctx): Child;
  /** Inside the frame, on the neutral canvas. Each preview is an `item` or a surface with its own ground, and each word around it has the class `on-canvas`. */
  stage(ctx: Ctx): Child;
  /** Under the frame, with the tokens of the studio. */
  below?(ctx: Ctx): Child;
  snippets?(ctx: Ctx): readonly Snippet[];
  /** Runs after each drawing. An element with `data-own` belongs to the page. */
  after?(stage: HTMLElement, ctx: Ctx): void;
  close?(): void;
}

/** One preview. What is inside belongs to the component, and what is around it on the canvas belongs to the catalogue. */
export const item = (...children: Child[]): HTMLElement => h('div', { class: 'item as-root' }, children);

export const VERSIONS = { '0.5.0': '2026-12-28', '0.4.0': '2026-12-26', '0.3.0': '2026-12-25', '0.2.0': '2026-12-25', '0.1.0': '2026-12-25' } as const;
export type Version = keyof typeof VERSIONS;

/** What changed in each version of a page, the last one first. The version of a page is the one of its last change, so a page that did not change never claims a new one. */
export function history(changes: Partial<Readonly<Record<Version, string>>>): Pick<Page, 'version' | 'changes'> {
  const known = (Object.keys(VERSIONS) as Version[]).flatMap((version) => (changes[version] === undefined ? [] : [{ version, date: VERSIONS[version], text: changes[version] }]));
  return { version: known[0]?.version ?? '0.1.0', changes: known };
}
export const FIRST = 'First preview for review.';

/** One line under the title of each chapter of the guide. */
export const CHAPTERS: Readonly<Record<string, string>> = {
  'Agent UI': 'The complete workspace, as people use it during a working day. The conversation carries the work, and every surface stands in it.',
  Conversation: 'A person writes while the agent works. These rules say where each message and each surface stands, and why nothing jumps.',
  'Rich transcript': 'Individual rich transcript molecules, shown one at a time with dedicated controls and state variations.',
  'Surfaces in the thread': 'Surfaces that a person and an agent use together, inside the conversation. Each one talks to a small demo host in this page.',
  Foundations: 'Directions, colour, type and space. Every other page uses these values.',
  Primitives: 'The closed list. Every surface is made from these 29 parts.',
  Layout: 'Parts that put other parts in order.',
  'Text and content': 'Parts that a person reads.',
  Controls: 'Parts that a person presses, writes in or moves.',
  'Data and status': 'Parts that show a number, a state, a moment or a person.',
  'Overlays and navigation': 'Parts that open, close or change what is visible.',
  Media: 'Pictures, icons and recordings. Each one comes from an asset id, never from an address of an agent.',
};

export const LABELS: Readonly<Record<ComponentManifestV1['label'], string>> = { draft: 'Draft', review: 'In review', approved: 'Approved', deprecated: 'Deprecated' };
