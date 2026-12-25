# agent-surfaces

Host-agnostic, Ergon-agnostic dynamic agentic UI surface kit.

It targets interoperable agent UI protocols and reusable interaction surfaces:

- A2UI
- AG-UI
- OpenUI
- Choice UI
- `TriageList`

## Security Defaults

- **External images are blocked by default** across HTML renderers and A2UI/AG-UI adapters. Pass `allowedImageOrigins` or `resolveImageUrl` (`SurfaceImagePolicyOptions`) to opt in to trusted image origins or proxy transforms.
- **AG-UI `TOOL_CALL_RESULT` dispatch is disabled by default** and requires host-supplied single-use `allowedToolCallIds` (optionally bound to a `surfaceId` via `Map<string, string>`).

## Tokens

This package ships the neutral `agnostic` DTCG 2025.10 token source in `tokens/` and deterministic generated outputs in `generated/`:

- TypeScript / JS: `import { AGNOSTIC_TOKENS, AGNOSTIC_TOKENS_CSS } from '@ergondev/agent-surfaces/tokens'`
- Full CSS stylesheet (light, dark, reduced-motion, reduced-transparency, TV): `@ergondev/agent-surfaces/tokens/agnostic.css`
- Legacy core CSS stylesheet: `@ergondev/agent-surfaces/tokens.css`
- Native Rust, Kotlin (Jetpack Compose, package `org.ergondev.agentsurfaces.tokens`), Swift (SwiftUI), and resolved JSON: included in the published package under `generated/` (`generated/tokens.rs`, `generated/AgentSurfacesTokens.kt`, `generated/AgentSurfacesTokens.swift`, `generated/agnostic.tokens.json`).

Run `pnpm tokens:generate` after editing `tokens/` and `pnpm tokens:check` to verify generated outputs are in sync.

## License

MIT License. See [LICENSE](LICENSE).
