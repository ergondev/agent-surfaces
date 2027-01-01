//! Core state machine and deterministic surface resolver for `@ergondev/agent-surfaces`.
//! Shared test vectors under `vectors/` verify byte-for-byte parity with the TypeScript core.
pub mod core;
pub mod json;
pub mod message_delivery;
pub mod reference_reply;
pub mod status_view;
pub mod surface;
pub mod vendor_extension_display;
