# Agent Surfaces Design System & Architecture Specification

**Status:** Draft v2.1
**Package:** `@ergondev/agent-surfaces` (TypeScript + Rust `agent-surfaces-core`)
**Token Standard:** W3C Design Tokens Community Group (DTCG) 2025.10 (`tokens/agnostic.resolver.json`)
**Protocol Targets:** OpenUI, AG-UI, A2UI, MCP Status View, `DESIGN.md` Host Profiles

---

## 1. Purpose, Scope & Repository Boundary

`agent-surfaces` is the host-agnostic design system, DTCG token source, protocol adapter layer, and composable UI primitive library for dynamic agentic interfaces.

### 1.1 Hard Boundary Rules

1. **Product-agnostic core:** Zero product-specific branding, private host URLs, or host application chrome inside `agent-surfaces`. Hosts inject brand skins and layout shells exclusively through validated `--as-*` DTCG token overlays, `DESIGN.md` host profiles, and typed host callbacks.
2. **Single source of truth for agent UI:** Every token, primitive, motion invariant, protocol envelope, and composer-adjacent chrome sub-atom (including the Agent Pill) lives once in `agent-surfaces`. Downstream hosts consume the published tokens, CSS cascade layers, Web/React renderers, or native generated token outputs (`generated/tokens.rs`, `generated/AgentSurfacesTokens.kt`, `generated/AgentSurfacesTokens.swift`) without forking primitive markup or CSS selectors.
3. **Host layout stays in the host:** Workspace navigation, multi-pane splitters, project sidebars, and application routing belong to the host application. `agent-surfaces` owns the surfaces, transcript blocks, interactive controls, status views, media/document annotators, markdown/rich draft editors, approval/choice/triage flows, replay controls, and composer-adjacent chrome rendered inside those panes.
4. **Public repository hygiene:** No private infrastructure domains, secrets, owner names, internal issue tracker IDs, or proprietary host references appear in source files, docs, test vectors, or generated bundles. Hygiene is enforced automatically in `scripts/generate-tokens.mjs --check` and `test/dtcg-tokens.test.ts`.

---

## 2. Layered Architecture (Atoms Outwards)

All UI in `agent-surfaces` composes strictly from five layers. Lower layers never import from higher layers.

| Layer | Responsibility | Key Exports & Paths |
|---|---|---|
| **L0 · Token Core** | Single canonical DTCG 2025.10 token source, resolver axes, visual-direction presets, and `validateTokenOverlay` | `@ergondev/agent-surfaces/tokens`, `tokens/agnostic.resolver.json`, `tokens/roles.json`, `generated/tokens.css`, `generated/tokens.rs`, `generated/AgentSurfacesTokens.kt`, `generated/AgentSurfacesTokens.swift` |
| **L1 · Atoms** | Surfaces, hairlines/edges, status marks & badges, buttons, dynamic inputs, focus rings, icons, keyboard hints, BiDi isolation | `@ergondev/agent-surfaces/web/primitives.css`, `src/web/icons.ts`, `src/web/statuses.ts`, `src/web/bidi.ts`, `src/web/guard.ts` |
| **L2 · Chrome & Interactive Molecules** | Standardised 6-sub-atom Agent Pill (`src/contracts/agent-pill.v1.ts`, planned), Approval & Steer Toolbars, Choice UI, TriageList, Reply Tray, Reference Reply, Message Delivery | `@ergondev/agent-surfaces/choice`, `/triage`, `src/web/reply-tray.ts`, `src/contracts/reference-reply.v1.ts`, `src/contracts/message-delivery.v1.ts` |
| **L3 · Surface, Editor & Annotator Primitives** | 29 v1 primitives (`PRIMITIVE_NAMES_V1`), `StatusViewV1` (table, tree, progress, chart), Diff/Code blocks, Markdown/Draft editor (`src/web/drafts.ts`), `ImageAnnotator`, `VideoAnnotator`, `DocumentPreview`, Replay controls | `@ergondev/agent-surfaces/web`, `@ergondev/agent-surfaces/react` |
| **L4 · Protocol & Live Data Bindings** | Deterministic core reducer (TS + Rust parity), OpenUI / AG-UI / A2UI adapters, HTTP+SSE / Channel / Refetch pure transports | `@ergondev/agent-surfaces/core`, `/adapters/openui`, `/adapters/ag-ui`, `/adapters/a2ui`, `/bindings/http-sse`, `/bindings/channel`, `/bindings/refetch`, `crates/agent-surfaces-core` |

### 2.1 Single Canonical Token Stylesheet (Resolving Legacy Split-Brain)

L0 MUST ship **one** canonical DTCG-generated stylesheet (`generated/tokens.css`, exported as `@ergondev/agent-surfaces/tokens/agnostic.css` and aliased by `./tokens.css`):

1. `src/core/tokens.ts` (`getBaseTokensCss()`, used by OpenUI inline renders) and `src/core/tokens.css` MUST derive directly from the DTCG build output (`scripts/generate-tokens.mjs`) rather than maintaining a hand-edited subset.
2. L0 (`generated/tokens.css`) defines **only CSS custom properties and modifier-axis selectors** inside `@layer as.tokens`. Element layout rules (such as `.as-surface` border/padding) MUST NOT live in `tokens.css`; they belong strictly in L1 (`src/web/primitives.css` inside `@layer as.primitives`), where `.as-surface` is a borderless, zero-padding container-query root.

### 2.2 Complete Ecosystem & Agent-Toolset Surface Coverage Matrix

`agent-surfaces` provides first-class, host-agnostic coverage across every interactive surface exposed by agent runtimes, toolsets, and libraries. All contracts below stay strictly product-agnostic; host applications map their domain payloads onto these neutral molecules and supply visual styling via validated `--as-*` token overlays.

| Capability Domain | Existing `agent-surfaces` Coverage | Planned Shared Molecule / Contract (`v1.x`) | Catalogue Surface Target |
|---|---|---|---|
| **Approvals & Permission Gates** | Generic actions, status marks, overlays, reply tray | `ApprovalCardV1` (risk/severity emphasis, allow-once/always, expiry, custom note) | `/shell/approval-card` |
| **Structured Questions & Choice UI** | `ChoiceSurface` controller, schema & renderer | `QuestionCardV1` hosting `ChoiceSurface` + multi-prompt/free-text flows | `/shell/question-card` |
| **Triage Lists** | `TriageList` controller, schema & renderer | Shell filter/list adapter + React `TriageList` wrapper | `/shell/triage-list` |
| **Image Editing & Annotation** | DOM + React `ImageAnnotator` (marks, regions, crop, safe image policy) | Shared image-annotation molecule + host media policy preservation | `/media/image-annotation` |
| **Video Annotation** | DOM + React `VideoAnnotator` (time ranges, captions, voice dictation, commit events) | Video annotation catalogue page + event adapter | `/media/video-annotation` |
| **Document Preview** | DOM + React `DocumentPreview` (PDF, DOCX, Markdown source, pins) | Document preview catalogue page (parser adapters stay host-owned) | `/media/document-preview` |
| **Markdown Editing & Rich Drafts** | Safe Markdown renderer, `editable_text` Markdown mode, `DraftStore` | Draft molecule with edit, live preview, reset, submit, and cancel controls | `/shell/markdown-draft` |
| **Diff & Code Review** | `code` (`language: "diff"`, changed-word highlight) + `src/web/diff.ts` | `DiffViewV1` review molecule over `code` (hunk fold, inline comment anchors) | `/shell/diff-review` |
| **Status Views & Telemetry** | `status-view.v1` contract (TS + Rust parity), Web/React/OpenUI/AG-UI/A2UI renderers | Canonical renderer for tables, trees, progress bars, and charts | `/shell/status-view` |
| **Replay & Timeline Controls** | `media.range`, `time`, `progress`, `sparkline`, deterministic `core::reduce` / `core::view` | Replay controller contract with idempotent scrub/step/pause actions | `/shell/replay-timeline` |
| **Agent Attention Pill & Queue** | Prototype only (`catalogue/src/bottom-pill.ts`) | `AgentAttentionPillV1` (6 composable sub-atoms, `src/contracts/agent-pill.v1.ts`) | `/shell/agent-pill` |
| **Voice Dock & Dictation** | Media primitives and bindings | `VoiceDockStateV1` (mic/mute, 5-bar reduced-motion-safe wave, reconnect state) | `/shell/voice-dock` |
| **Shell Chrome Molecules** | Keyed `list`, `tabs`, `status`, `field`, `editable_text`, `reply-tray` | `ThreadRowV1` / `ThreadListV1`, `ActivityItemV1` (event id + dedupe key), `TranscriptMessageV1`, `ComposerStateV1` | `/shell/thread-list`, `/shell/transcript` |
| **Message Delivery & Queue** | `message-delivery.v1.ts` + live bindings | Shared delivery-lane & pending-queue molecule adapter | `/protocol/delivery` |
| **Tool Calls, Sandboxed Execution & Budgets** | Tool & action primitives | Tool-call group, budget meter, result & sandbox-failure molecule | `/agent/tool-call` |
| **Context Compaction & Rehydration** | Snapshot & binding contracts | Compaction event status & skill-rehydration activity item | `/agent/compaction` |
| **Session Launch & Runtime Governance** | Action, slider, field, status, progress primitives | Session launch card, resource-raise approval projection, redacted policy/guard decision card | `/agent/session-launch`, `/agent/guard-decision`, `/agent/resource-raise` |
| **Routing, Repositories & Toolset Mounts** | `StatusViewV1`, table, progress, icon, link primitives | Routing/promotion telemetry, depot mirror/cache/worktree status, OCI layer/mount plan & validation views | `/agent/runtime-status` |

---

## 3. Visual Fidelity, Token Core & Multi-Harness Abstraction

### 3.1 DTCG 2025.10 Resolver & Exact DOM Attribute Contract

`tokens/agnostic.resolver.json` resolves tokens deterministically across four orthogonal modifier axes. Hosts configure these axes via exact `data-as-*` attributes on the root or container element:

| Resolver Modifier Key | DOM Attribute | Allowed Values | Default | Source File(s) |
|---|---|---|---|---|
| `mode` | `data-as-theme` | `"light"` \| `"dark"` \| `"auto"` | DTCG resolver default `"light"`; in CSS (`:root:not([data-as-theme="light"])`), omitting `data-as-theme` follows `@media (prefers-color-scheme: dark)` | `light.tokens.json`, `light.next.tokens.json`, `dark.tokens.json`, `dark.next.tokens.json` |
| `motion` | `data-as-motion` | `"normal"` \| `"reduced"` | `"normal"` (`prefers-reduced-motion: reduce`) | `still.tokens.json` |
| `transparency` | `data-as-transparency` | `"normal"` \| `"reduced"` | `"normal"` (`prefers-reduced-transparency: reduce`) | `reduced-transparency.tokens.json` |
| `device` | `data-as-device` | `"tv"` or omitted (`WebRendererOptions.device?: 'default' \| 'tv'`) | DTCG resolver default `"near"`; DOM attribute omitted unless `"tv"` | `tv.tokens.json` |

### 3.2 Semantic Token Inventory & Invariants (`tokens/roles.json`)

Every host skin and visual direction MUST preserve these non-negotiable legibility and geometry invariants:

- **Inner corner rule:** `innerRadius = max(0px, outerRadius - padding - borderWidth)`. Nested wells never clash with parent curves.
- **Canonical tone & status tokens (`ToneV1`):** `neutral | info | progress | success | warning | danger` (`--as-tone-*`), alongside workflow `--as-status-*` and `--as-severity-*`.
- **Status text & mark rule (`tokens/roles.json`):** Status and tone colours apply strictly to **marks** (6px `.as-badge-mark` dots, icons, borders, left accent rails). Accompanying label/body text ALWAYS uses `--as-text-primary` or `--as-text-secondary` on `--as-bg-subtle` (never solid status-coloured pill backgrounds for default `.as-badge` chips).
- **Zero unlabelled status dots:** Every status indicator pairs its visual mark with explicit text (for example `Running · P1`, `Waiting`, `Blocked`), never a bare coloured dot.
- **Accent vs Action rule:** `--as-accent` is reserved for active marks, selection borders, and focus rings (`--as-border-focus`), never for body or link text. Interactive links and primary buttons use `--as-action`.
- **Tabular numerals:** Every counter, timer, ETA, metric value, badge count, and table numeric cell sets `font-variant-numeric: tabular-nums`.
- **Two-tier contrast floor:**
  - **Built-in agnostic skin AAA enforcement (`>= 7.0:1`):** Enforced by `test/dtcg-tokens.test.ts` across `text.primary`, `text.secondary`, `text.muted`, and `action` on stepped surfaces (`--as-bg-surface`, `--as-bg-elevated`, `--as-bg-subtle`), excluding `mutedTextExclusions: ["glass-panel", "selected-choice-card"]` in `tokens/roles.json`.
  - **Third-party host overlay AA floor (`>= 4.5:1` muted/tint ink, `>= 3.0:1` graphical marks, borders, and focus rings):** Minimum enforced for validated third-party host overlays across both Light and Dark modes without weakening the built-in agnostic AAA test gate.
- **Global anti-overflow:** Every flex/grid container inside a surface enforces `min-width: 0` and clips horizontal overflow (`overflow-x: clip`) at the root, while wide tables and code blocks opt into explicit scoped horizontal scroll wrappers.

### 3.3 Current Tokens vs Planned Token Additions (Visual Directions & Multi-Harness Overlays)

Existing DTCG tokens in `tokens/base.tokens.json`, `tokens/extra.tokens.json`, `tokens/light*.tokens.json`, and `tokens/dark*.tokens.json` define:
- **Backgrounds:** `--as-bg-surface`, `--as-bg-elevated`, `--as-bg-subtle`
- **Borders:** `--as-border-hairline`, `--as-border-strong`, `--as-border-focus`
- **Radii:** `--as-radius-xs` (`4px`), `--as-radius-sm` (`6px`), `--as-radius-md` (`10px`), `--as-radius-lg` (`14px`), `--as-radius-pill` (`9999px`)
- **Structural density (`DensityV1`):** Per-node/template contract `'line' | 'card' | 'full'` in `src/contracts/surface.v1.ts` (distinct from CSS spacing scale).

**Planned Token Additions (Promoting Visual Directions out of `catalogue/src/looks.ts`):**
Today, the five visual directions (`tonal`, `rail`, `inset`, `dividers`, `hairline`) live inside `catalogue/src/looks.ts` using ~40 unregistered `--look-*` variables while `src/web/primitives.css` hardcodes `border: 1px solid var(--as-border-hairline)` on `.as-card`, `.as-code`, and `.as-table-wrap`. To allow hosts to switch directions without forking `.as-*` CSS:

1. Promote direction surface/edge tokens into first-class DTCG tokens in `tokens/` and consume them in `src/web/primitives.css`:
   - Surface stepping & wells: `--as-bg-canvas`, `--as-bg-inset`
   - Structural edge & rail tokens: `--as-surface-border-width`, `--as-surface-border-color`, `--as-surface-rail-width`, `--as-surface-rail-color`, `--as-divider-color`
   - Elevation & shadow tokens (`shadow` DTCG `$type` extension in `scripts/generate-tokens.mjs` across CSS, TS, Rust, Kotlin, Swift): `--as-shadow-sm`, `--as-shadow-md`, `--as-shadow-popover`
   - Optional spacing scale multiplier (`data-as-density-scale="compact" | "default" | "spacious"`), kept strictly separate from structural `DensityV1`.
2. Export validated visual-direction presets and `validateTokenOverlay(overlay)` directly from `@ergondev/agent-surfaces/tokens` (promoting the validator out of `catalogue/src/overlay.ts`).
3. Replace blanket `()` rejection in `validateTokenOverlay` with a strict CSS value allowlist: permit safe colour/shadow/curve functions (`rgb()`, `rgba()`, `hsl()`, `oklch()`, `color-mix()`, `cubic-bezier()`) while still rejecting `url()`, `var()` injection to unregistered names, `@import`, `;`, `{`, `}`, `<`, `>`, and `expression()`.

### 3.4 Deterministic CSS Cascade Layer Order

`generated/tokens.css` and `src/web/primitives.css` MUST declare an explicit CSS cascade layer order so host overlays and reduced-motion rules win cleanly without `!important` or specificity battles:

```css
@layer as.tokens, as.direction, as.host-overlay, as.primitives, as.motion-override;
```

- `as.tokens`: Base DTCG tokens (`generated/tokens.css`).
- `as.direction`: Built-in visual direction preset (`tonal`, `hairline`, `rail`, `inset`, `dividers`, or adaptive presets).
- `as.host-overlay`: Validated host `--as-*` skin overrides (`DESIGN.md` / JSON overlay).
- `as.primitives`: L1–L3 component rules (`src/web/primitives.css`).
- `as.motion-override`: `@media (prefers-reduced-motion: reduce)` and `[data-as-motion="reduced"]` halts, guaranteed to outrank every base animation rule.

### 3.5 Accessibility, Responsive Container (`360px`+) & Internationalisation Invariants

1. **CSS logical properties, token hygiene & RTL:** All margins, padding, borders, positioning, and alignment in `src/web/primitives.css` MUST use CSS logical properties (`inline-start`, `inline-end`, `block-start`, `block-end`, `justify-self: start`; physical overrides such as `justify-self: left` in `.as-overlay-panel` and unregistered `var(--as-border-default)` references in annotator/document/reply-tray rules are defects to replace with logical properties and `var(--as-border-hairline)` / `--as-surface-border-color`). Directional icons (chevrons, back/forward arrows, expand carets) mirror automatically under `[dir="rtl"]`.
2. **Container-query breakpoints (`WidthV1`):** Surfaces adapt via `@container` to `narrow` (`< 600px`), `medium` (`600px..1099px`), and `wide` (`>= 1100px`) per `src/contracts/primitives.v1.ts` and `src/web/primitives.css`, with an explicit **`360px` mobile floor**:
   - At `<= 480px` / `360px`, multi-column metric grids and approval toolbars stack cleanly without horizontal scroll; tree indentation caps visually so labels retain readable width; the Agent Pill collapses verbose live-summary text first while preserving the status beacon, active count, and primary interrupt action.
3. **Minimum hit targets:** `tokens/extra.tokens.json` splits visual control height (`--as-size-control: 36px`, unchanged in `tokens/tv.tokens.json`) from minimum interactive hit area (`--as-size-target: 44px` unconditionally in `generated/tokens.css` per WCAG 2.5.8, scaling to `64px` in `tokens/tv.tokens.json` under `[data-as-device="tv"]`). Interactive controls MUST maintain at least `max(var(--as-size-target), var(--as-size-control))` (`44px × 44px` near / `64px × 64px` TV) hit area.
4. **High-contrast & forced colours:** Under `@media (forced-colors: active)` and `@media (prefers-contrast: more)`, borderless tonal surfaces (`tonal`, `inset`) MUST restore a visible `1px solid CanvasText` (or `var(--as-border-strong)`) boundary and preserve focus outlines (`2px solid Highlight` / `var(--as-border-focus)`).

---

## 4. Motion, Animation & Transition System

Motion in `agent-surfaces` is structural and communicative, never decorative.

### 4.1 Tokenised Durations & Curves

| Token | Status | Default | Reduced Motion (`still.tokens.json`) | Usage |
|---|---|---|---|---|
| `--as-motion-fast` | Existing (`extra.tokens.json`) | `120ms` | `0ms` | Hover states, focus rings, chip selection, chevron rotation |
| `--as-motion-normal` | Existing (`extra.tokens.json`) | `200ms` | `0ms` | Popover open/close, tab indicator slide, drawer height morph |
| `--as-motion-slow` | Existing (`extra.tokens.json`) | `320ms` | `0ms` | Full surface expansion, replay scrubber step transitions |
| `--as-motion-skeleton-delay` | Existing (`extra.tokens.json`) | `150ms` | `0ms` | Skeleton shimmer delay before appearing |
| `--as-motion-tool-group-fold` | Existing (`extra.tokens.json`) | `450ms` | `0ms` | Collapsible tool-group fold/unfold |
| `--as-motion-stagger-delay` | Existing (`extra.tokens.json`) | `20ms` | `0ms` | List/card entrance stagger interval |
| `--as-motion-stagger-offset` | Existing (`extra.tokens.json`) | `6px` | `0px` | Stagger translation offset |
| `--as-ease-standard` | Existing (`extra.tokens.json`) | `cubic-bezier(0.2, 0, 0, 1)` | Unchanged (durations are `0ms`) | Default enter/exit and layout morph |
| `--as-ease-out-expo` | Existing (`extra.tokens.json`) | `cubic-bezier(0.22, 1, 0.36, 1)` | Unchanged (durations are `0ms`) | Disclosure folds, label roll and checkmark draw |
| `--as-ease-decel` | Planned (`cubicBezier` DTCG ext.) | `cubic-bezier(0, 0, 0.2, 1)` | `linear` | Popovers and drawers entering |
| `--as-ease-accel` | Planned (`cubicBezier` DTCG ext.) | `cubic-bezier(0.4, 0, 1, 1)` | `linear` | Dismissals and collapsing panels |

### 4.2 Hard Motion Invariants

1. **Scale-safe layout measurement:** When animating size morphs (such as the Agent Pill collapsing/expanding or switching tabs inside a scaled canvas), NEVER write `getBoundingClientRect()` (which includes ancestor CSS transforms) directly as unscaled CSS `width`/`height`. Always measure unscaled layout geometry (`offsetWidth`/`offsetHeight`) or divide `getBoundingClientRect()` by the active ancestor scale factor.
2. **Stream-safe animation continuity:** High-frequency streaming redraws (~60–100ms intervals) MUST NOT reset active CSS transition inline dimensions or restart keyframe animations. Keyed DOM reconciliation updates text/data nodes in place while preserving transition state.
3. **Reduced-motion cascade safety:** `@media (prefers-reduced-motion: reduce)` and `[data-as-motion="reduced"]` rules live in `@layer as.motion-override` (after all base rules) so animated voice waves, spinners, and morphs truly halt (`animation: none; transition: none;`).
4. **No layout thrash:** Animations only transition `transform`, `opacity`, or explicitly measured FLIP/drawer dimensions on isolated layers.

---

## 5. Standardised Agent Pill & Chrome Primitive Breakdown (Planned L2 Promotion)

Currently, a prototype `BottomPill` lives only inside `catalogue/src/bottom-pill.ts` with demo fixtures. Promoting it to a production `agent-surfaces` primitive requires a typed contract (`src/contracts/agent-pill.v1.ts`), a Web controller (`createAgentPill` exported from `@ergondev/agent-surfaces/web`), and a React wrapper (`AgentPill` exported from `@ergondev/agent-surfaces/react`).

### 5.1 Six Composable Sub-Atoms

| # | Sub-Atom | Role | Accessibility & Behaviour Contract |
|---|---|---|---|
| 01 | `PillStatusBeacon` | Active state dot + explicit semantic label (`Running`, `Waiting`, `Voice`, `Blocked`) | `aria-live="polite"` on state transitions; never a bare dot without label text |
| 02 | `PillContextTabs` | Tab strip for `active`, `approvals` (merges tool approvals + structured `ask_user` prompts), `queue` (pending), and optional `voice` | WAI-ARIA `tablist` with roving `tabindex`; `ArrowLeft`/`ArrowRight`/`Home`/`End`/`Escape` keyboard support; `aria-controls` always references one existing panel ID |
| 03 | `PillLiveSummary` | Single-line live action + step counter + tabular elapsed/ETA telemetry | Single-line truncation (`min-width: 0; text-overflow: ellipsis`) with full title tooltip; hides gracefully at `360px` before truncating beacon or approval action |
| 04 | `PillVoiceDock` | 5-bar waveform, mic mute toggle, live dictation preview | Waveform halts completely under reduced motion (`@layer as.motion-override`) |
| 05 | `PillQuickActions` | Inline `Approve`, `Reject`, `Stop`, `Dismiss`, and expand chevron with hotkey hints | Hotkeys (e.g. `Ctrl+Backspace` reject) MUST check `isEditableTarget(event.target)` and never intercept typing inside inputs, textareas, or custom-answer boxes |
| 06 | `PillPopoverDrawer` | Unscaled layout-measured morph container above or docked to the composer | Clears all timers in `reset()`/`destroy()`; restores focus deterministically on close |

### 5.2 Deterministic State Machine, Focus Return & Host Dock Modes

- **State machine:** `mode: 'collapsed' | 'active' | 'approvals' | 'queue' | 'voice'`.
- **Focus-return contract:**
  - Closing via `Escape` or `Close` from a tab panel returns focus to the corresponding tab button in `PillContextTabs`.
  - Closing `voice` via `Dismiss` or `Escape` returns focus to the element that opened it (`invokerElement`: either the external composer mic button if triggered externally, or the `Voice` tab if enabled in-strip; falls back to the `Active` tab if the invoker was unmounted).
- **Docking & geometry attribute (not a string CSS variable):** Because standard CSS cannot branch multi-element layout structure on string custom properties without `@container style(...)`, hosts select structural dock geometry via a DOM attribute:
  - `data-as-pill-dock="floating" | "flush-top" | "split-satellite" | "rail"`
  - Corner radius, borders, and glow are styled purely via `--as-*` tokens (`--as-radius-pill` vs `--as-radius-sm`, `--as-shadow-popover`, `--as-border-hairline`).
- **Lifecycle guarantees (matching `SurfaceWebRenderer` in `src/web/renderer.ts`):**
  - `update(nextState, nextOptions)` and `setOptions(nextOptions)` atomically reset stale expansion state when `surfaceId` changes, clear pending timers, and apply updated `imagePolicy` and `onOpenLink` callbacks before patching the DOM.
  - After `destroy()`, retained DOM references or timers never invoke host callbacks (`onAction`, `onOpenLink`, `resolveImageUrl`).

---

## 6. Dynamic Inputs, Live Data Bindings & Interactive Surfaces

### 6.1 Dynamic Inputs, `DraftStore` & Optimistic Rollback

Interactive surfaces (Approvals, Choice UI, TriageList, Editable Drafts, Filter Bars) separate **live typing protection** from **rejected-mutation rollback**:

1. **Streaming typing protection (`DraftStore` in `src/web/drafts.ts`):** Preserves in-progress user typing across high-frequency agent stream redraws using a blur grace window (`LATE_MS = 1000ms`) and unmounted field retention (`FORGET_MS = 30000ms`) so incoming snapshots never clobber an active cursor.
2. **Host-rejected mutation rollback (`press` / `putBack` in `src/runtime/surface.ts`):** Applies optimistic `/local` `SetAction` state changes on `press`, and rolls back via `putBack` only if the host rejects the write.
3. **Tokenised references:** `field` currently supports `mentions?: readonly ActorV1[]` (`@` mentions in `src/contracts/primitives.v1.ts`). Planned `v1.x` extension adds structured `#ref` and `/command` token schemas with non-editable inline pills, keyboard backspace removal, and ARIA labels.
4. **No secret inputs:** Agent surfaces MUST NEVER render password or secret input fields (`src/contracts/primitives.v1.ts`).

### 6.2 Live Data Bindings (`src/bindings/*`)

`agent-surfaces` decouples rendering from transport via three zero-dependency binding primitives verified by `runBindingConformance`. **Bindings are pure transports that never auto-reconnect internally**: on disconnect they emit `{ type: 'lost', retryAfterMs }` so the deterministic reducer (`core::reduce`) schedules `subscribe` effects with cursor/snapshot recovery (`R3`, `R13`, `R14`).

1. **`http-sse` (`@ergondev/agent-surfaces/bindings/http-sse`):**
   - Server-Sent Events stream for live state patches and snapshots.
   - Security defaults: `redirect: 'error'`, 1 MiB SSE event buffer cap, `Retry-After` clamped to 5 minutes max, 30 s mutation/header timeout.
2. **`channel` (`@ergondev/agent-surfaces/bindings/channel`):**
   - `MessageChannel`, `postMessage`, and WebSocket transport for iframe/webview/extension hosts.
   - Security defaults: rejects `Window`-like targets unless both `allowedOrigin` and `expectedSource` are explicitly configured and verified on every incoming message.
3. **`refetch` (`@ergondev/agent-surfaces/bindings/refetch`):**
   - Deterministic one-shot or version-gated polling fallback for stateless hosts.

### 6.3 Transcript Blocks, Replay Controls & Web/React Parity

- **Transcript blocks:** Tool calls, diffs, status views, approvals, triage lists, choices, and media/document annotators render inline inside the conversation stream via `createSurfaceRenderer` and `primitives.css` container queries.
- **Replay controls:** Deterministic reducer snapshots (`core::reduce` / `core::view` in both TypeScript and Rust) scrub backwards and forwards through any session's surface states with zero network calls and identical DOM output.
- **Web + React export parity:** `@ergondev/agent-surfaces/react` currently exports `SurfaceRenderer`, `StatusView`, `ReplyTray`, `ImageAnnotator`, `VideoAnnotator`, and `DocumentPreview`. Planned `v1.x` work adds thin React wrappers for `ChoiceSurface`, `TriageList`, and `AgentPill` so every L2/L3 Web controller has a 1:1 React export.

---

## 7. Standardised Protocol Contract (OpenUI · AG-UI · A2UI · MCP · `DESIGN.md`)

### 7.1 Protocol Mapping Matrix

| Protocol | Envelope / Event | `agent-surfaces` Contract | Deterministic Interception & Current vs Target Coverage |
|---|---|---|---|
| **OpenUI** | Structured HTML / component tree | `src/adapters/openui/*` | Pure token-bound HTML using DTCG `getBaseTokensCss()`. Currently exports `OPENUI_SURFACE_COMPONENTS`, `OPENUI_SUPPORTED_SCHEMA_IDS`, and `OpenUiComponentName` (`'TriageList' \| 'ChoiceSurface'`) in `catalog.ts`, plus `renderOpenUiSurfaceDocument` (`render.ts`, delegating `STATUS_VIEW_SCHEMA_ID` to `renderStatusViewHtml`). **Target (`v1.x`):** register `StatusView` and generic `SurfaceDocumentV1` (`agent-surfaces.surface.v1`) in the catalog with deterministic row/section pagination so static preview renders stay within bounded height budgets (`<= 2000px`). |
| **AG-UI** | `STATE_SNAPSHOT`, `STATE_DELTA`, `CUSTOM` (`agent-surfaces.render`), `TOOL_CALL_RESULT` | `src/adapters/ag-ui/*` | `TOOL_CALL_RESULT` disabled by default; requires single-use `allowedToolCallIds` bound to `surfaceId`. Currently maps `TriageList`, `ChoiceSurface`, `StatusView`. **Target (`v1.x`):** map generic `SurfaceDocumentV1` snapshots, deltas, and action dispatches. |
| **A2UI** | `catalogId: "agent-surfaces.v1"`, `surfaceUpdate`, `dataModelUpdate`, `beginRendering`, `userAction` | `src/adapters/a2ui/*` | Strict schema validation + shared URL/image policy; inbound actions routed via `userAction` (`src/adapters/a2ui/actions.ts`). **Target (`v1.x`):** map generic `SurfaceDocumentV1` trees alongside `TriageList`, `ChoiceSurface`, and `StatusView`. |
| **MCP Status View** | `{ schema: "agent-surfaces.status-view.v1", surface_id, spec, a2ui, agui, fallback }` | `src/contracts/status-view.v1.ts` + `crates/agent-surfaces-core/src/status_view.rs` | Dual-content MCP result (`structuredContent` + mirrored JSON text) with strict `schema` and `surface_id` parity checks across all present envelopes. |
| **`DESIGN.md` Host Profile** *(Planned `v1.x`)* | Markdown doc with a single fenced `json design-tokens` (or YAML frontmatter) block declaring `direction`, `theme`, and `--as-*` overrides | `validateDesignProfile()` in `@ergondev/agent-surfaces/tokens` + `pnpm tokens:check` | Compiles deterministically to a validated `--as-*` CSS overlay. Fails closed on unknown tokens, disallowed CSS functions, or contrast violations below the AA floor. |

### 7.2 Shared Security, Runtime & TS/Rust Parity Invariants

Every shared contract is verified against six cross-language vector suites (`vectors/core.json`, `vectors/surface.json`, `vectors/status-view.json`, `vectors/reference-reply.json`, `vectors/url-safety.json`, `vectors/message-delivery.json`):

1. **Field-scoped fail-closed URL validation:**
   - `StatusView` `href` and `icon_url`: strictly `http:` or `https:` with strict authority parsing (rejecting Unicode and ASCII whitespace, control chars, malformed IPv4/IPv6/ports, `javascript:`, `data:`, `blob:`, `file:`).
   - Core surface `link`, `ChoiceSurface`, `TriageList`, and OpenUI (`isSafeSurfaceUrl` in `src/core/contracts.ts`): `http:`, `https:`, and `mailto:` (without `//`).
   - AG-UI relative asset/route helpers (`isSafeAgUiUrlValue` in `src/adapters/ag-ui/security.ts`): additionally permits normalised relative paths (`/`, `./`, `../`) where safe.
   - Host-specific custom navigation schemes (such as `thread_link`) stay in separate, explicitly validated optional fields and never weaken `href`.
2. **External images blocked by default:** Renderers strip external image URLs unless the host opts in via `allowedImageOrigins` or `resolveImageUrl` (`SurfaceImagePolicyOptions`). Calling `update()` or `setOptions()` atomically replaces/clears previous policies.
3. **Stream-swap clickjacking guard (`src/web/guard.ts`):** Enforces `actionSwapCooldownMs = 250` and pointer/key-down action-identity locking so streaming updates cannot swap a button label/action underneath an in-flight click.
4. **Unicode BiDi isolation & Trojan-Source revelation (`src/web/bidi.ts`):** Wraps user/agent text in `U+2068`/`U+2069` isolates and renders visible `[U+XXXX]` badges for bidi/control characters inside code, paths, links, and IDs.
5. **Incomplete-surface mutation kill-switch (`src/runtime/surface.ts`):** Whenever `SurfaceLimitsV1` (`depth`, `nodes`, `work`; while `rows` caps unwindowed list length) trips `complete: false`, the resolver strips all host actions and renders `.as-incomplete-banner`.
6. **Reserved keys, integer bounds & hard cardinality caps:** Parsers reject `__proto__`, `constructor`, and `prototype` keys and enforce JS `MAX_SAFE_INTEGER` parity with Rust `u64`/`i64`. `STATUS_VIEW_LIMITS` (`src/contracts/status-view.v1.ts` and `crates/agent-surfaces-core/src/status_view.rs`) enforces exact parity constants: `maxSections: 32`, `maxMetrics: 16`, `maxTableColumns: 32`, `maxTableRows: 2000`, `maxTreeDepth: 16`, `maxTreeNodes: 2000`, `maxProgressItems: 500`, `maxProgressParts: 16`, `maxChartSeries: 16`, `maxChartPoints: 256`, `maxBadgesPerNode: 16`, `maxQueryListItems: 256`, with explicit `truncated` and `total_matching` metadata.
7. **Navigation safety:** When a host omits `onOpenLink`, ordinary safe links preserve default browser navigation instead of calling `preventDefault()`.

---

## 8. Downstream Host Migration & Rollback Contract

Any downstream host application adopts `agent-surfaces` incrementally with zero breaking layout shifts:

1. **Token convergence:** Map host theme variables onto `--as-*` aliases inside `@layer as.host-overlay` (or a validated `DESIGN.md` profile) instead of duplicating palette definitions.
2. **Incremental primitive adoption:** Import `@ergondev/agent-surfaces/tokens/agnostic.css` and `@ergondev/agent-surfaces/web/primitives.css` once at the host root. Replace bespoke host status views, approvals, triage lists, media annotators, and bottom pills one surface at a time.
3. **Versioned presets & instant rollback:** Built-in visual directions and component contracts are version-pinned (`@v1`, `type@v`). Hosts can switch directions or roll back a visual preset by changing a single root attribute (`data-as-direction` / overlay import) without modifying DOM structure or business logic.
4. **Strict separation of concerns:** Host layout shells, workspace routing, and persistence stay in the host repository; `agent-surfaces` publishes pure, stateless-by-default UI surfaces and deterministic reducers.

---

## 9. Verification & Acceptance Gates

Before any design-system or token PR merges to `main`:

- `pnpm tokens:check` (`scripts/generate-tokens.mjs --check`) — verifies DTCG token resolution, contrast/hygiene guards, and generated CSS/TS/Rust/Kotlin/Swift parity.
- `pnpm typecheck` and `pnpm build` — zero TypeScript or bundle errors.
- `pnpm test` and `cargo test --workspace` — 100% pass across all 5 TS/Rust parity vector suites and unit/DOM tests.
- `pnpm catalogue:build` — static Living Catalogue builds cleanly with zero external origins and valid CSP.
- Automated real-browser visual and behavioural verification across `360px` mobile and `1440px` desktop viewports in Light, Dark, `prefers-reduced-motion: reduce`, `forced-colors: active`, and `dir="rtl"` modes.
- Independent architecture and security review before merge.
