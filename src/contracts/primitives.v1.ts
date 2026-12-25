// Draft contract of the 29 primitives for @ergondev/agent-surfaces. Every renderer implements these props and events.
// There is no CSS, no class name and no colour value. The name for a screen reader is on the node (`name` in surface.v1.ts).
// The comment "event" gives the name and the type of `/value`. "Quiet" events never send anything to the host.
// 68 draft templates used this contract. The fields with the mark (trial) come from the gaps that they found.
import type { ActorV1, AssetRefV1, PlaceV1, ShapeV1 } from './models.v1.js';

export type ToneV1 = 'neutral' | 'info' | 'progress' | 'success' | 'warning' | 'danger';
export type SpaceV1 = 'none' | 'small' | 'medium' | 'large';
/** The width of the surface, never of the browser. The skin sets the two limits. The defaults are 600 and 1100 px. */
export type WidthV1 = 'narrow' | 'medium' | 'wide';
/** (trial) A closed list. A renderer shows an unknown name as `circle` and reports it. */
export type IconV1 =
  | 'add' | 'archive' | 'arrow-down' | 'arrow-up' | 'attach' | 'branch' | 'check' | 'chevron-down' | 'chevron-right' | 'circle' | 'clock' | 'close'
  | 'code' | 'comment' | 'copy' | 'cost' | 'database' | 'diff' | 'document' | 'download' | 'edit' | 'error' | 'external' | 'eye' | 'file' | 'filter'
  | 'folder' | 'full-screen' | 'image' | 'inbox' | 'info' | 'key' | 'link' | 'lock' | 'merge' | 'microphone' | 'more' | 'move' | 'pause' | 'person'
  | 'agent' | 'pin' | 'play' | 'question' | 'quote' | 'refresh' | 'remove' | 'repeat' | 'search' | 'send' | 'settings' | 'shield' | 'snooze' | 'split'
  | 'star' | 'stop' | 'table' | 'terminal' | 'tool' | 'undo' | 'upload' | 'video' | 'warning' | 'working';

/** Allowed on every node. */
export interface PlacementV1 {
  /** Takes the free space of a row, and becomes shorter first. */
  readonly grow?: boolean;
  /** Shown from this width up, or up to this width. */
  readonly from?: WidthV1;
  readonly upTo?: WidthV1;
  /** (trial) Stays at this edge of the scroll area, for example a header or the activity dock. */
  readonly stick?: 'start' | 'end';
}
/** Why a control is locked. The person sees the reason, not a grey button without a word. */
export interface LockV1 {
  readonly locked?: boolean;
  readonly reason?: string;
}

export interface PrimitivesV1 {
  // ---- layout
  /** `auto` is a row that becomes a column when the surface is narrow. `scroll`: a row that scrolls to the side. */
  stack: { direction?: 'column' | 'row' | 'auto'; gap?: SpaceV1; align?: 'start' | 'center' | 'end' | 'stretch' | 'baseline'; wrap?: boolean; scroll?: boolean };
  grid: { columns?: number; minWidth?: 'small' | 'medium' | 'large'; gap?: SpaceV1 };
  /**
   * Arrow keys, Home, End and type-to-find come with the role. Tab goes into the controls of a row. An id in `selected`, `select` and `move` is the id of the row in `each`.
   * (trial) `dragGroup`: rows move between lists with the same group. The renderer asks for more rows, so a long list does not need a "more" button.
   * A `tree` inside a row of a `tree` is the same tree: the arrow keys go through all the open rows, and a screen reader says the level.
   * event select: string[]. event move: { id, before, to }. `to` is the id of the row that holds the target list, for example a lane. With no row around the list, it is the id of the list node. event cancel (quiet): null.
   */
  list: { role?: 'list' | 'tree' | 'feed' | 'menu' | 'options'; selection?: 'none' | 'one' | 'many'; selected?: readonly string[]; movable?: boolean; dragGroup?: string };
  /** One soft level for a real object. event press: null. */
  card: { selected?: boolean; tone?: ToneV1 };
  /**
   * A named part of the surface with an optional heading. An unknown component becomes a group.
   * (trial) `combobox`: the arrow keys in the field inside move through the list inside, and Enter presses the row. event cancel (quiet, the Escape key): null.
   */
  group: { label?: string; level?: 2 | 3 | 4; combobox?: boolean };
  /** One child for each item, in the same order. event change (quiet): string. */
  tabs: { items: readonly { id: string; label: string; count?: number }[]; active: string };
  /** The first child is always visible, the others only when open. event change (quiet): boolean. */
  disclosure: { open?: boolean; expandable?: boolean };
  /** The first child is the anchor. A phone shows a sheet. Focus goes in, and comes back at the end. It opens only from a state that a press changed. event close (quiet): null. */
  overlay: { kind: 'menu' | 'dialog' | 'popover' | 'hint'; open: boolean; size?: 'normal' | 'wide' | 'full' };
  divider: Record<string, never>;

  // ---- content
  /** `lines` cuts the text and keeps the full text available. A status colour is never a text colour. event select (quiet): { text, start, end } in code points. */
  text: { text: string; role?: 'body' | 'title' | 'heading' | 'caption' | 'number' | 'mono'; tone?: 'normal' | 'muted'; lines?: number };
  /** No raw HTML. Links and images follow the allow-lists of the host. event select (quiet): { text, start, end }. */
  markdown: { text: string; streaming?: boolean };
  /**
   * (trial) `copyable` adds a copy button. The shell copies, and the surface never sees the clipboard.
   * With the language `diff`, the renderer marks the added and the removed lines, and the changed words in them.
   */
  code: { text: string; language?: string; lines?: number; wrap?: boolean; ansi?: boolean; copyable?: boolean };
  /**
   * (trial) `region` shows a part of the picture. `marks` puts numbered pins or boxes on it, and one can be selected.
   * event press: null. event mark: string (the id of the mark).
   */
  image: { asset: AssetRefV1; alt: string; ratio?: number; fit?: 'cover' | 'contain'; region?: ShapeV1; marks?: readonly { id: string; label: string; place: PlaceV1; state?: 'normal' | 'dashed'; selected?: boolean }[] };
  icon: { icon: IconV1; tone?: ToneV1 };
  /** (trial) `range` plays a part, in milliseconds. */
  media: { kind: 'video' | 'audio'; asset: AssetRefV1; poster?: AssetRefV1; captions?: AssetRefV1; range?: { start: number; end: number } };
  badge: { value: string | number; tone?: ToneV1; max?: number };
  /**
   * A dot or a shape, and the word beside it in the normal text colour. Each kind has its closed list of words.
   * (trial) `text` and `tone` are for a state that no list has. An unknown value shows its own word with a neutral mark.
   */
  status: { kind?: 'activity' | 'attention' | 'link' | 'tool' | 'write' | 'delivery' | 'presence' | 'anchor'; value: string; attention?: string; label?: boolean; text?: string; tone?: ToneV1 };
  /** Square for an agent, round for a person. The shape comes from `actor.kind`, never from the name. */
  avatar: { actor: ActorV1; activity?: string };
  /** event open: null. The host checks the address. */
  link: { label: string; href: string };

  // ---- data
  /** Always counts, never a percentage alone. The text is the counts with `unit`. The renderer adds a word only for `failed`. (trial) `parts` shows what fills a whole. `limit` is a mark on the bar. */
  progress: { done: number; failed?: number; total?: number; unit?: string; limit?: number; parts?: readonly { id: string; label: string; value: number }[]; changedAt?: string };
  sparkline: { values: readonly number[]; unit?: string; tone?: ToneV1 };
  /**
   * (trial) Two ways to fill it. With `rows`: plain texts and numbers. With children: each child is a row, and each child of that is a cell with any primitive.
   * The headings stay visible, and the arrow keys move between cells. The first column names the row, also for a screen reader.
   * On a narrow surface the table scrolls to the side, and the first column stays. event sort: { column, direction }. event press: { row, column }.
   */
  table: { columns: readonly { id: string; label: string; align?: 'start' | 'end'; sortable?: boolean }[]; rows?: readonly { id: string; tone?: ToneV1; cells: Readonly<Record<string, unknown>> }[]; sort?: { column: string; direction: 'up' | 'down' } };
  /** A moment (`at`), a length (`ms`), a clock that runs (`since`), or (trial) a countdown (`until`). The platform formats it. */
  time: { at?: string; since?: string; until?: string; ms?: number; style?: 'clock' | 'relative' | 'both' };

  // ---- input
  /**
   * `row` fills the line and holds children. Only a row can have children. `current`: this is the open item.
   * (trial) `pick` opens the file dialog, and also takes a drop and a paste on the surface. event press: null. event pick: { ref, name, mediaType, size }[], after the host stored the files.
   */
  button: LockV1 & { label: string; kind?: 'primary' | 'normal' | 'quiet' | 'danger' | 'row' | 'pill'; icon?: IconV1; iconOnly?: boolean; busy?: boolean; pressed?: boolean; current?: boolean; pick?: { accept?: readonly string[]; many?: boolean } };
  /**
   * There is no kind for a secret. The shell asks for a secret in its own private card, so no surface sees it.
   * (trial) `focus`: takes the focus when it appears. The kind `number` gives a number. `mentions`: a list of names opens after "@". `rich`: the value is Markdown, and the renderer gives the tools for the format.
   * event change (quiet, each key): string or number. event commit (leaves the field, or a pause): the same. event submit (Enter): the same. event cancel (quiet, Escape): null.
   */
  field: LockV1 & { value: string | number; kind?: 'text' | 'number' | 'date' | 'time' | 'search' | 'colour'; multiline?: boolean; rich?: boolean; placeholder?: string; error?: string; min?: number; max?: number; step?: number; focus?: boolean; mentions?: readonly ActorV1[] };
  /** (trial) `label` is a part of the press target. event change: boolean. */
  toggle: LockV1 & { on: boolean; label?: string; style?: 'switch' | 'check' };
  /** (trial) `label` and `icon` are for the closed menu. event change: string[]. */
  select: LockV1 & { options: readonly { id: string; label: string; description?: string; icon?: IconV1; asset?: AssetRefV1; locked?: boolean }[]; value?: readonly string[]; multiple?: boolean; view?: 'menu' | 'list' | 'segments' | 'cards'; label?: string; icon?: IconV1; iconOnly?: boolean };
  /** event change (quiet): number, while it moves. event commit: number, at the end. */
  slider: LockV1 & { value: number; min: number; max: number; step?: number; unit?: string };
  /**
   * Host-agnostic editable text and Markdown prompt editor. Covers both plain inline editing
   * (`format: 'plain'`) and Markdown drafting with a live XSS-safe preview toggle
   * (`format: 'markdown'`), so a single primitive serves both `editable_text` and `markdown_editor`
   * use cases.
   *
   * `value` is the initial/host draft text. `mode` controls whether the editor shows the edit
   * textarea (`'edit'`, default) or the rendered Markdown preview (`'preview'`, effective when
   * `format === 'markdown'`). `allowReset` shows a Reset action while the draft is dirty.
   *
   * event change (quiet, each edit): string.
   * event modeChange (quiet, edit/preview toggle): 'edit' | 'preview'.
   * event reset (quiet, Reset pressed): string (the initial draft value).
   * event submit (Submit pressed, or Cmd/Ctrl+Enter): string.
   * event cancel (quiet, Cancel pressed, or Escape): null.
   */
  editable_text: LockV1 & {
    value: string;
    format?: 'plain' | 'markdown';
    mode?: 'edit' | 'preview';
    allowReset?: boolean;
    submitLabel?: string;
    cancelLabel?: string;
    placeholder?: string;
    readOnly?: boolean;
    disabled?: boolean;
    maxLength?: number;
  };
}
export type PrimitiveNameV1 = keyof PrimitivesV1;
