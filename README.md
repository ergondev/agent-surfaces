<p align="center">
  <img src="./favicon.svg" alt="agent-surfaces icon" width="96" height="96" />
</p>

# agent-surfaces

Host-agnostic, Ergon-agnostic dynamic agentic UI surface kit.

It targets interoperable agent UI protocols and reusable interaction surfaces:

- A2UI
- AG-UI
- OpenUI
- Choice UI
- `TriageList`

## Entry Points

### TypeScript (`@ergondev/agent-surfaces`)

- `@ergondev/agent-surfaces` — core contracts, deterministic reducer (`reduce`, `view`), surface resolver (`resolve`, `sourceRefs`, `press`, `putBack`), and surface modules.
- `@ergondev/agent-surfaces/core` — shared contracts, URL/image policy helpers, and state store primitives.
- `@ergondev/agent-surfaces/bindings/http-sse` — zero-dependency HTTP + Server-Sent Events binding (`createHttpSseBinding`, `createHttpBinding`, `parseSseStream`).
- `@ergondev/agent-surfaces/bindings/channel` — zero-dependency `MessageChannel` / `postMessage` / WebSocket binding (`createChannelBinding`, `fromMessagePort`).
- `@ergondev/agent-surfaces/bindings/refetch` — zero-dependency one-shot refetch binding (`createRefetchBinding`).
- `@ergondev/agent-surfaces/testing` — conformance kit (`runBindingConformance`), shared vector runner (`runVectors`), and deterministic fault simulator (`runFaultSimulation`).
- `@ergondev/agent-surfaces/web` — zero-dependency keyed DOM renderer (`createSurfaceRenderer`, `mountSurface`, `PRIMITIVE_NAMES_V1`, `PRIMITIVE_REGISTRY_V1`) for all 29 primitives.
- `@ergondev/agent-surfaces/web/primitives.css` — quiet-surface stylesheet built strictly on `--as-*` DTCG tokens with container queries and anti-overflow rules.
- `@ergondev/agent-surfaces/react` — thin React adapter (`SurfaceRenderer`) wrapping the DOM renderer (`react` is an optional peer dependency).
- `@ergondev/agent-surfaces/adapters/a2ui`, `/adapters/ag-ui`, `/adapters/openui` — protocol adapters.
- `@ergondev/agent-surfaces/choice`, `/triage` — built-in interaction surfaces.

### Rust (`crates/agent-surfaces-core`)

- `agent-surfaces-core` — Rust implementation of the deterministic core reducer (`core::reduce`, `core::view`), surface resolver (`surface::resolve`, `surface::source_refs`, `surface::press`, `surface::put_back`), and canonical JSON helpers (`json`), verified against the shared `vectors/core.json` and `vectors/surface.json` suites.

## Security Defaults

- **External images are blocked by default** across HTML renderers and A2UI/AG-UI adapters. Pass `allowedImageOrigins` or `resolveImageUrl` (`SurfaceImagePolicyOptions`) to opt in to trusted image origins or proxy transforms.
- **AG-UI `TOOL_CALL_RESULT` dispatch is disabled by default** and requires host-supplied single-use `allowedToolCallIds` (optionally bound to a `surfaceId` via `Map<string, string>`).
- **Surface resolver fails closed on host actions and unsafe URLs**: omit or empty `options.actions` refuses host actions with `action_not_allowed`, and unsafe `href` values (such as `javascript:`, `data:`, `blob:`, `file:`) are stripped with `unsafe_url`.
- **HTTP+SSE binding blocks redirects by default** (`redirect: 'error'`), caps SSE event buffers (1 MiB default), clamps `Retry-After` (5 minutes max), and times out mutations (including `headers()`) after 30 seconds by default.
- **`fromMessagePort` rejects `Window`-like targets** unless both `allowedOrigin` and `expectedSource` are explicitly provided and verified on every incoming message event.

## Tokens

This package ships the neutral `agnostic` DTCG 2025.10 token source in `tokens/` and deterministic generated outputs in `generated/`:

- TypeScript / JS: `import { AGNOSTIC_TOKENS, AGNOSTIC_TOKENS_CSS } from '@ergondev/agent-surfaces/tokens'`
- Full CSS stylesheet (light, dark, reduced-motion, reduced-transparency, TV): `@ergondev/agent-surfaces/tokens/agnostic.css`
- Legacy core CSS stylesheet: `@ergondev/agent-surfaces/tokens.css`
- Native Rust, Kotlin (Jetpack Compose, package `org.ergondev.agentsurfaces.tokens`), Swift (SwiftUI), and resolved JSON: included in the published package under `generated/` (`generated/tokens.rs`, `generated/AgentSurfacesTokens.kt`, `generated/AgentSurfacesTokens.swift`, `generated/agnostic.tokens.json`).

Run `pnpm tokens:generate` after editing `tokens/` and `pnpm tokens:check` to verify generated outputs are in sync.

## Catalogue

`catalogue/` is a static page that opens with a complete agent UI at its real size: the threads, a live conversation with its composer, and a page that several people share. Findings to triage, a choice, an editable draft and the numbers of a test stand inside the conversation, and an approval stands in the composer. A person can use each of them there, while the agent goes on. After that come the foundations and a reference of all 29 primitives.

The primitives, the approval and the draft are surface documents that run on the core of this package. The triage list and the choice run on its controllers.

```bash
pnpm catalogue:dev      # work on it
pnpm catalogue:build    # write the static site to catalogue/dist
pnpm catalogue:preview  # look at the built site
```

There are two layouts. **Studio** shows one page with the list of pages, a live canvas, and the tokens and props that you can change. The list starts with the live surfaces. The primitives are one closed line at its end, and the search finds them too. **Docs** is a guide with short rules, the same live examples, and code to copy.

Five visual directions change every example. **Tonal Steps** is the default and has no borders. The other four are **Flat Typographic + Left Rail**, **Soft Luminous Inset**, **Borderless Chrome + Faint Row Dividers** and **Quiet Hairline**. A direction changes grounds, edges and lines, and never a word, a target or a focus ring.

The address holds the page and every choice, so a link shows the same view again: `/surfaces/approval?layout=docs&direction=rail&mode=light`.

Each preview stands on a neutral canvas. What is inside its edge belongs to the component, and everything around it belongs to the catalogue.

The built page carries its own content policy and loads nothing from another origin. The build knows no host and no product. A host sets these values from outside:

- `CATALOGUE_BASE`: the path of the site, for example `/design/`. The default is `/`. The host must answer unknown paths below it with `index.html`.
- `CATALOGUE_OVERLAY`: a JSON file with more skins (`--as-*` values only) and an optional link back to the host. A file with an unknown token, or with a CSS function in a value, stops the build.
- `CATALOGUE_SHA`: the commit to show, when the build has no Git checkout.

## License

MIT License. See [LICENSE](LICENSE).
