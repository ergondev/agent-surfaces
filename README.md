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

## License

MIT License. See [LICENSE](LICENSE).
