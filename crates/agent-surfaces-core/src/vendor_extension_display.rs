//! Rust parity contract for `agent-foundry.vendor-extension-display.v1` and
//! `agent-foundry.failure-envelope.v1`.
//! Mirrors `src/contracts/vendor-extension-display.v1.ts` against
//! `vectors/vendor-extension-display.json`.

use crate::json::unsafe_name;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1: &str =
    "agent-foundry.vendor-extension-display.v1";
pub const FAILURE_ENVELOPE_SCHEMA_VERSION_V1: &str = "agent-foundry.failure-envelope.v1";

pub const DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1: VendorExtensionDisplayModeV1 =
    VendorExtensionDisplayModeV1::CollapsedAfterDone;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VendorExtensionDisplayModeV1 {
    Hidden,
    CollapsedAfterDone,
    Expanded,
}

impl VendorExtensionDisplayModeV1 {
    pub fn from_str_lossy(value: Option<&str>) -> Self {
        match value {
            Some("hidden") => Self::Hidden,
            Some("collapsed_after_done") => Self::CollapsedAfterDone,
            Some("expanded") => Self::Expanded,
            _ => DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hidden => "hidden",
            Self::CollapsedAfterDone => "collapsed_after_done",
            Self::Expanded => "expanded",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VendorExtensionItemCategoryV1 {
    Keepalive,
    UnrecognisedVendorFrame,
    MalformedVendorFrame,
    SuccessfulRetry,
    SuppressedWarning,
    ToolProgress,
    Reasoning,
    RecoveryNote,
    DeliveredAnswerSystemRow,
    PendingQuestion,
    TerminalFailure,
    LimitWithReset,
    UnknownStartOutcome,
    ReassignedAnswer,
}

impl VendorExtensionItemCategoryV1 {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "keepalive" => Some(Self::Keepalive),
            "unrecognised_vendor_frame" => Some(Self::UnrecognisedVendorFrame),
            "malformed_vendor_frame" => Some(Self::MalformedVendorFrame),
            "successful_retry" => Some(Self::SuccessfulRetry),
            "suppressed_warning" => Some(Self::SuppressedWarning),
            "tool_progress" => Some(Self::ToolProgress),
            "reasoning" => Some(Self::Reasoning),
            "recovery_note" => Some(Self::RecoveryNote),
            "delivered_answer_system_row" => Some(Self::DeliveredAnswerSystemRow),
            "pending_question" => Some(Self::PendingQuestion),
            "terminal_failure" => Some(Self::TerminalFailure),
            "limit_with_reset" => Some(Self::LimitWithReset),
            "unknown_start_outcome" => Some(Self::UnknownStartOutcome),
            "reassigned_answer" => Some(Self::ReassignedAnswer),
            _ => None,
        }
    }

    pub fn is_non_negotiable(self) -> bool {
        matches!(
            self,
            Self::PendingQuestion
                | Self::TerminalFailure
                | Self::LimitWithReset
                | Self::UnknownStartOutcome
                | Self::ReassignedAnswer
        )
    }

    pub fn is_hidden_by_default(self) -> bool {
        matches!(
            self,
            Self::Keepalive
                | Self::UnrecognisedVendorFrame
                | Self::MalformedVendorFrame
                | Self::SuccessfulRetry
                | Self::SuppressedWarning
        )
    }

    pub fn is_collapsed_by_default(self) -> bool {
        matches!(
            self,
            Self::ToolProgress
                | Self::Reasoning
                | Self::RecoveryNote
                | Self::DeliveredAnswerSystemRow
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VendorExtensionPresentationV1 {
    Hidden,
    CompactActive,
    CollapsedChip,
    Full,
    Expanded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorExtensionDisplayResolutionV1 {
    pub mode: VendorExtensionDisplayModeV1,
    pub category: VendorExtensionItemCategoryV1,
    pub turn_active: bool,
    pub visible: bool,
    pub presentation: VendorExtensionPresentationV1,
    pub collapsed: bool,
    pub include_inspector: bool,
    pub forced_visible: bool,
    pub retain_in_telemetry: bool,
}

/// Resolves transcript item visibility for a display mode and turn phase.
///
/// Non-negotiable invariant: no display mode (including `Hidden` / Zen) may ever hide
/// a pending question, terminal failure, limit with reset time, unknown start outcome,
/// or reassigned answer. Every item is retained in structured telemetry.
pub fn resolve_vendor_extension_display_v1(
    mode_input: Option<&str>,
    category: VendorExtensionItemCategoryV1,
    turn_active: bool,
) -> VendorExtensionDisplayResolutionV1 {
    let mode = VendorExtensionDisplayModeV1::from_str_lossy(mode_input);

    if category.is_non_negotiable() {
        let expanded = mode == VendorExtensionDisplayModeV1::Expanded;
        return VendorExtensionDisplayResolutionV1 {
            mode,
            category,
            turn_active,
            visible: true,
            presentation: if expanded {
                VendorExtensionPresentationV1::Expanded
            } else {
                VendorExtensionPresentationV1::Full
            },
            collapsed: false,
            include_inspector: expanded,
            forced_visible: mode == VendorExtensionDisplayModeV1::Hidden,
            retain_in_telemetry: true,
        };
    }

    if mode == VendorExtensionDisplayModeV1::Expanded {
        return VendorExtensionDisplayResolutionV1 {
            mode,
            category,
            turn_active,
            visible: true,
            presentation: VendorExtensionPresentationV1::Expanded,
            collapsed: false,
            include_inspector: true,
            forced_visible: false,
            retain_in_telemetry: true,
        };
    }

    if category.is_hidden_by_default() {
        return VendorExtensionDisplayResolutionV1 {
            mode,
            category,
            turn_active,
            visible: false,
            presentation: VendorExtensionPresentationV1::Hidden,
            collapsed: false,
            include_inspector: false,
            forced_visible: false,
            retain_in_telemetry: true,
        };
    }

    if category.is_collapsed_by_default() {
        if mode == VendorExtensionDisplayModeV1::Hidden {
            return VendorExtensionDisplayResolutionV1 {
                mode,
                category,
                turn_active,
                visible: false,
                presentation: VendorExtensionPresentationV1::Hidden,
                collapsed: false,
                include_inspector: false,
                forced_visible: false,
                retain_in_telemetry: true,
            };
        }
        if turn_active {
            return VendorExtensionDisplayResolutionV1 {
                mode,
                category,
                turn_active,
                visible: true,
                presentation: VendorExtensionPresentationV1::CompactActive,
                collapsed: false,
                include_inspector: false,
                forced_visible: false,
                retain_in_telemetry: true,
            };
        }
        return VendorExtensionDisplayResolutionV1 {
            mode,
            category,
            turn_active,
            visible: true,
            presentation: VendorExtensionPresentationV1::CollapsedChip,
            collapsed: true,
            include_inspector: false,
            forced_visible: false,
            retain_in_telemetry: true,
        };
    }

    VendorExtensionDisplayResolutionV1 {
        mode,
        category,
        turn_active,
        visible: false,
        presentation: VendorExtensionPresentationV1::Hidden,
        collapsed: false,
        include_inspector: false,
        forced_visible: false,
        retain_in_telemetry: true,
    }
}

pub fn classify_vendor_extension_event_type_v1(
    event_type: &str,
) -> VendorExtensionItemCategoryV1 {
    match event_type {
        "session.keepalive" => VendorExtensionItemCategoryV1::Keepalive,
        "vendor.extension.unrecognised" => VendorExtensionItemCategoryV1::UnrecognisedVendorFrame,
        "vendor.extension.malformed" => VendorExtensionItemCategoryV1::MalformedVendorFrame,
        "retry.succeeded" => VendorExtensionItemCategoryV1::SuccessfulRetry,
        "warning.suppressed" => VendorExtensionItemCategoryV1::SuppressedWarning,
        "tool.progress" | "tool.trace" => VendorExtensionItemCategoryV1::ToolProgress,
        "reasoning" | "turn.progress" => VendorExtensionItemCategoryV1::Reasoning,
        "recovery.note" => VendorExtensionItemCategoryV1::RecoveryNote,
        "answer.delivered_system" => VendorExtensionItemCategoryV1::DeliveredAnswerSystemRow,
        "question.pending" => VendorExtensionItemCategoryV1::PendingQuestion,
        "turn.failed" | "failure.terminal" => VendorExtensionItemCategoryV1::TerminalFailure,
        "limit.reached" | "limit.quota_exhausted" | "limit.rate_limit" => {
            VendorExtensionItemCategoryV1::LimitWithReset
        }
        "start.outcome_unknown" | "turn.unknown_start_outcome" => {
            VendorExtensionItemCategoryV1::UnknownStartOutcome
        }
        "answer.reassigned" => VendorExtensionItemCategoryV1::ReassignedAnswer,
        _ => VendorExtensionItemCategoryV1::UnrecognisedVendorFrame,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureOriginV1 {
    Host,
    Runtime,
    Launcher,
    Transport,
    Protocol,
    Provider,
    Agent,
    Tool,
}

impl FailureOriginV1 {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "host" => Some(Self::Host),
            "runtime" => Some(Self::Runtime),
            "launcher" => Some(Self::Launcher),
            "transport" => Some(Self::Transport),
            "protocol" => Some(Self::Protocol),
            "provider" => Some(Self::Provider),
            "agent" => Some(Self::Agent),
            "tool" => Some(Self::Tool),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureStageV1 {
    PreStart,
    SessionResume,
    PromptDispatch,
    MidStream,
    PostOutput,
    Cleanup,
}

impl FailureStageV1 {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "pre_start" => Some(Self::PreStart),
            "session_resume" => Some(Self::SessionResume),
            "prompt_dispatch" => Some(Self::PromptDispatch),
            "mid_stream" => Some(Self::MidStream),
            "post_output" => Some(Self::PostOutput),
            "cleanup" => Some(Self::Cleanup),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureCategoryV1 {
    LaunchFailure,
    SqliteBusy,
    OomKill,
    RateLimit,
    QuotaExhausted,
    ProtocolError,
    UnknownStartOutcome,
    ProcessExit,
    ToolError,
}

impl FailureCategoryV1 {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "launch_failure" => Some(Self::LaunchFailure),
            "sqlite_busy" => Some(Self::SqliteBusy),
            "oom_kill" => Some(Self::OomKill),
            "rate_limit" => Some(Self::RateLimit),
            "quota_exhausted" => Some(Self::QuotaExhausted),
            "protocol_error" => Some(Self::ProtocolError),
            "unknown_start_outcome" => Some(Self::UnknownStartOutcome),
            "process_exit" => Some(Self::ProcessExit),
            "tool_error" => Some(Self::ToolError),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureOriginBadgeToneV1 {
    Danger,
    Warning,
    Info,
    Neutral,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FailureOriginBadgeV1 {
    pub origin: FailureOriginV1,
    pub label: &'static str,
    pub aria_label: &'static str,
    pub tone: FailureOriginBadgeToneV1,
    pub highlighted: bool,
}

pub fn resolve_failure_origin_badge_v1(origin: FailureOriginV1) -> FailureOriginBadgeV1 {
    match origin {
        FailureOriginV1::Host => FailureOriginBadgeV1 {
            origin,
            label: "Host",
            aria_label: "Failure origin: Host",
            tone: FailureOriginBadgeToneV1::Danger,
            highlighted: true,
        },
        FailureOriginV1::Runtime => FailureOriginBadgeV1 {
            origin,
            label: "Runtime",
            aria_label: "Failure origin: Runtime",
            tone: FailureOriginBadgeToneV1::Danger,
            highlighted: true,
        },
        FailureOriginV1::Launcher => FailureOriginBadgeV1 {
            origin,
            label: "Launcher",
            aria_label: "Failure origin: Launcher",
            tone: FailureOriginBadgeToneV1::Danger,
            highlighted: true,
        },
        FailureOriginV1::Transport => FailureOriginBadgeV1 {
            origin,
            label: "Transport",
            aria_label: "Failure origin: Transport",
            tone: FailureOriginBadgeToneV1::Warning,
            highlighted: false,
        },
        FailureOriginV1::Protocol => FailureOriginBadgeV1 {
            origin,
            label: "Protocol",
            aria_label: "Failure origin: Protocol",
            tone: FailureOriginBadgeToneV1::Warning,
            highlighted: false,
        },
        FailureOriginV1::Provider => FailureOriginBadgeV1 {
            origin,
            label: "Provider",
            aria_label: "Failure origin: Provider",
            tone: FailureOriginBadgeToneV1::Warning,
            highlighted: true,
        },
        FailureOriginV1::Agent => FailureOriginBadgeV1 {
            origin,
            label: "Agent",
            aria_label: "Failure origin: Agent",
            tone: FailureOriginBadgeToneV1::Info,
            highlighted: true,
        },
        FailureOriginV1::Tool => FailureOriginBadgeV1 {
            origin,
            label: "Tool",
            aria_label: "Failure origin: Tool",
            tone: FailureOriginBadgeToneV1::Neutral,
            highlighted: false,
        },
    }
}

const ALLOWED_ENVELOPE_KEYS: &[&str] = &[
    "origin",
    "stage",
    "category",
    "turnAccepted",
    "retryable",
    "exitCode",
    "signal",
    "httpStatus",
    "resetAt",
    "reason",
    "boundedStderr",
];

const MAX_SAFE_INTEGER_U64: u64 = 9_007_199_254_740_991;
const MAX_SAFE_INTEGER_I64: i64 = 9_007_199_254_740_991;

fn is_non_empty_str(v: &Value) -> bool {
    matches!(v, Value::String(s) if !s.trim().is_empty())
}

fn is_safe_integer(v: &Value) -> bool {
    if let Some(u) = v.as_u64() {
        return u <= MAX_SAFE_INTEGER_U64;
    }
    if let Some(i) = v.as_i64() {
        return (-MAX_SAFE_INTEGER_I64..=MAX_SAFE_INTEGER_I64).contains(&i);
    }
    false
}

pub fn validate_failure_envelope_value(value: &Value) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "failureEnvelope: expected an object".to_string())?;

    for key in obj.keys() {
        if unsafe_name(key) {
            return Err(format!("failureEnvelope: forbidden property \"{key}\""));
        }
        if !ALLOWED_ENVELOPE_KEYS.contains(&key.as_str()) {
            return Err(format!("failureEnvelope: unexpected property \"{key}\""));
        }
    }

    if !obj
        .get("origin")
        .and_then(Value::as_str)
        .and_then(FailureOriginV1::parse)
        .is_some()
    {
        return Err("failureEnvelope: invalid origin".to_string());
    }
    if !obj
        .get("stage")
        .and_then(Value::as_str)
        .and_then(FailureStageV1::parse)
        .is_some()
    {
        return Err("failureEnvelope: invalid stage".to_string());
    }
    if !obj
        .get("category")
        .and_then(Value::as_str)
        .and_then(FailureCategoryV1::parse)
        .is_some()
    {
        return Err("failureEnvelope: invalid category".to_string());
    }
    if !obj.get("turnAccepted").is_some_and(Value::is_boolean) {
        return Err("failureEnvelope: turnAccepted must be a boolean".to_string());
    }
    if !obj.get("retryable").is_some_and(Value::is_boolean) {
        return Err("failureEnvelope: retryable must be a boolean".to_string());
    }
    if !obj.get("reason").is_some_and(is_non_empty_str) {
        return Err("failureEnvelope: reason must be a non-empty string".to_string());
    }

    if let Some(exit_code) = obj.get("exitCode")
        && !exit_code.is_null()
        && !is_safe_integer(exit_code)
    {
        return Err("failureEnvelope: exitCode must be a safe integer or null".to_string());
    }
    if let Some(signal) = obj.get("signal")
        && !signal.is_null()
        && !is_non_empty_str(signal)
    {
        return Err("failureEnvelope: signal must be a non-empty string or null".to_string());
    }
    if let Some(http_status) = obj.get("httpStatus")
        && !http_status.is_null()
    {
        let valid = http_status
            .as_u64()
            .is_some_and(|status| (100..=599).contains(&status));
        if !valid {
            return Err(
                "failureEnvelope: httpStatus must be an integer between 100 and 599 or null"
                    .to_string(),
            );
        }
    }
    if let Some(reset_at) = obj.get("resetAt")
        && !reset_at.is_null()
        && !is_non_empty_str(reset_at)
    {
        return Err("failureEnvelope: resetAt must be a non-empty string or null".to_string());
    }
    if let Some(stderr) = obj.get("boundedStderr")
        && !stderr.is_null()
        && !stderr.is_string()
    {
        return Err("failureEnvelope: boundedStderr must be a string or null".to_string());
    }

    Ok(())
}
