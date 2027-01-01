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
            Self::Keepalive | Self::SuccessfulRetry | Self::SuppressedWarning
        )
    }

    pub fn is_collapsed_by_default(self) -> bool {
        matches!(
            self,
            Self::UnrecognisedVendorFrame
                | Self::MalformedVendorFrame
                | Self::ToolProgress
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
        "turn.summary" | "model.usage" | "turn.diagnostic" | "recovery.note" => {
            VendorExtensionItemCategoryV1::RecoveryNote
        }
        "answer.delivered_system" => VendorExtensionItemCategoryV1::DeliveredAnswerSystemRow,
        "question.pending" => VendorExtensionItemCategoryV1::PendingQuestion,
        "turn.failure" | "turn.failed" | "failure.terminal" => {
            VendorExtensionItemCategoryV1::TerminalFailure
        }
        "turn.limit" | "limit.reached" | "limit.quota_exhausted" | "limit.rate_limit" => {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionVisibilityStateV1 {
    Hidden,
    Collapsed,
    Expanded,
}

impl ExtensionVisibilityStateV1 {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "hidden" => Some(Self::Hidden),
            "collapsed" => Some(Self::Collapsed),
            "expanded" => Some(Self::Expanded),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VendorExtensionVisibilityRulesV1 {
    pub pending_question: String,
    pub terminal_failure: String,
    pub vendor_extensions_in_progress: ExtensionVisibilityStateV1,
    pub vendor_extensions_after_done: ExtensionVisibilityStateV1,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorExtensionDisplayPolicyV1 {
    pub schema_version: String,
    pub vendor_extension_display_mode: VendorExtensionDisplayModeV1,
    pub visibility_rules: VendorExtensionVisibilityRulesV1,
}

const ALLOWED_POLICY_KEYS: &[&str] = &[
    "schemaVersion",
    "vendorExtensionDisplayMode",
    "visibilityRules",
];

const ALLOWED_VISIBILITY_RULE_KEYS: &[&str] = &[
    "pending_question",
    "terminal_failure",
    "vendor_extensions_in_progress",
    "vendor_extensions_after_done",
];

/// Validates a `agent-foundry.vendor-extension-display.v1` policy document.
pub fn validate_vendor_extension_display_policy_value(value: &Value) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "vendorExtensionDisplay: expected an object".to_string())?;

    for key in obj.keys() {
        if unsafe_name(key) {
            return Err(format!(
                "vendorExtensionDisplay: forbidden property \"{key}\""
            ));
        }
        if !ALLOWED_POLICY_KEYS.contains(&key.as_str()) {
            return Err(format!(
                "vendorExtensionDisplay: unexpected property \"{key}\""
            ));
        }
    }

    if obj.get("schemaVersion").and_then(Value::as_str)
        != Some(VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1)
    {
        return Err(format!(
            "vendorExtensionDisplay: schemaVersion must equal '{VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1}'"
        ));
    }

    let mode = match obj
        .get("vendorExtensionDisplayMode")
        .and_then(Value::as_str)
    {
        Some("hidden") => VendorExtensionDisplayModeV1::Hidden,
        Some("collapsed_after_done") => VendorExtensionDisplayModeV1::CollapsedAfterDone,
        Some("expanded") => VendorExtensionDisplayModeV1::Expanded,
        _ => {
            return Err(
                "vendorExtensionDisplay: invalid vendorExtensionDisplayMode".to_string(),
            );
        }
    };

    let rules = obj
        .get("visibilityRules")
        .and_then(Value::as_object)
        .ok_or_else(|| "vendorExtensionDisplay: visibilityRules must be an object".to_string())?;

    for key in rules.keys() {
        if unsafe_name(key) {
            return Err(format!(
                "vendorExtensionDisplay.visibilityRules: forbidden property \"{key}\""
            ));
        }
        if !ALLOWED_VISIBILITY_RULE_KEYS.contains(&key.as_str()) {
            return Err(format!(
                "vendorExtensionDisplay.visibilityRules: unexpected property \"{key}\""
            ));
        }
    }

    if rules.get("pending_question").and_then(Value::as_str) != Some("always_visible") {
        return Err(
            "vendorExtensionDisplay: visibilityRules.pending_question must equal 'always_visible'"
                .to_string(),
        );
    }
    if rules.get("terminal_failure").and_then(Value::as_str) != Some("always_visible") {
        return Err(
            "vendorExtensionDisplay: visibilityRules.terminal_failure must equal 'always_visible'"
                .to_string(),
        );
    }

    let in_progress = rules
        .get("vendor_extensions_in_progress")
        .and_then(Value::as_str)
        .and_then(ExtensionVisibilityStateV1::parse)
        .ok_or_else(|| {
            "vendorExtensionDisplay: invalid visibilityRules.vendor_extensions_in_progress"
                .to_string()
        })?;
    let after_done = rules
        .get("vendor_extensions_after_done")
        .and_then(Value::as_str)
        .and_then(ExtensionVisibilityStateV1::parse)
        .ok_or_else(|| {
            "vendorExtensionDisplay: invalid visibilityRules.vendor_extensions_after_done"
                .to_string()
        })?;

    match mode {
        VendorExtensionDisplayModeV1::Hidden => {
            if in_progress != ExtensionVisibilityStateV1::Hidden
                || after_done != ExtensionVisibilityStateV1::Hidden
            {
                return Err(
                    "vendorExtensionDisplay: hidden mode requires vendor_extensions_in_progress and vendor_extensions_after_done to be 'hidden'"
                        .to_string(),
                );
            }
        }
        VendorExtensionDisplayModeV1::CollapsedAfterDone => {
            if after_done != ExtensionVisibilityStateV1::Collapsed {
                return Err(
                    "vendorExtensionDisplay: collapsed_after_done mode requires vendor_extensions_after_done to be 'collapsed'"
                        .to_string(),
                );
            }
        }
        VendorExtensionDisplayModeV1::Expanded => {
            if in_progress != ExtensionVisibilityStateV1::Expanded
                || after_done != ExtensionVisibilityStateV1::Expanded
            {
                return Err(
                    "vendorExtensionDisplay: expanded mode requires vendor_extensions_in_progress and vendor_extensions_after_done to be 'expanded'"
                        .to_string(),
                );
            }
        }
    }

    Ok(())
}

const ALLOWED_ENVELOPE_KEYS: &[&str] = &[
    "schemaVersion",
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

const MAX_BOUNDED_STDERR_CHARS: usize = 65_536;

fn is_int32(v: &Value) -> bool {
    v.as_i64()
        .is_some_and(|i| (i32::MIN as i64..=i32::MAX as i64).contains(&i))
}

fn is_leap_year(year: u32) -> bool {
    (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

fn is_valid_rfc3339(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() < 20 {
        return false;
    }
    let parse_digits = |start: usize, len: usize| -> Option<u32> {
        let slice = bytes.get(start..start + len)?;
        if !slice.iter().all(|b| b.is_ascii_digit()) {
            return None;
        }
        std::str::from_utf8(slice).ok()?.parse::<u32>().ok()
    };

    if bytes.get(4) != Some(&b'-')
        || bytes.get(7) != Some(&b'-')
        || bytes.get(10) != Some(&b'T')
        || bytes.get(13) != Some(&b':')
        || bytes.get(16) != Some(&b':')
    {
        return false;
    }

    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        parse_digits(0, 4),
        parse_digits(5, 2),
        parse_digits(8, 2),
        parse_digits(11, 2),
        parse_digits(14, 2),
        parse_digits(17, 2),
    ) else {
        return false;
    };

    if !(1..=12).contains(&month)
        || !(1..=days_in_month(year, month)).contains(&day)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return false;
    }

    let mut idx = 19;
    if bytes.get(idx) == Some(&b'.') {
        idx += 1;
        let frac_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx == frac_start {
            return false;
        }
    }

    match bytes.get(idx) {
        Some(b'Z') => idx + 1 == bytes.len(),
        Some(b'+' | b'-') => {
            if idx + 6 != bytes.len() || bytes.get(idx + 3) != Some(&b':') {
                return false;
            }
            let (Some(oh), Some(om)) = (parse_digits(idx + 1, 2), parse_digits(idx + 4, 2)) else {
                return false;
            };
            oh <= 23 && om <= 59
        }
        _ => false,
    }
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

    for required in ALLOWED_ENVELOPE_KEYS {
        if !obj.contains_key(*required) {
            return Err(format!(
                "failureEnvelope: missing required property \"{required}\""
            ));
        }
    }

    if obj.get("schemaVersion").and_then(Value::as_str) != Some(FAILURE_ENVELOPE_SCHEMA_VERSION_V1)
    {
        return Err(format!(
            "failureEnvelope: schemaVersion must equal '{FAILURE_ENVELOPE_SCHEMA_VERSION_V1}'"
        ));
    }
    let origin = obj
        .get("origin")
        .and_then(Value::as_str)
        .and_then(FailureOriginV1::parse)
        .ok_or_else(|| "failureEnvelope: invalid origin".to_string())?;
    let stage = obj
        .get("stage")
        .and_then(Value::as_str)
        .and_then(FailureStageV1::parse)
        .ok_or_else(|| "failureEnvelope: invalid stage".to_string())?;
    let category = obj
        .get("category")
        .and_then(Value::as_str)
        .and_then(FailureCategoryV1::parse)
        .ok_or_else(|| "failureEnvelope: invalid category".to_string())?;
    let turn_accepted = obj
        .get("turnAccepted")
        .and_then(Value::as_bool)
        .ok_or_else(|| "failureEnvelope: turnAccepted must be a boolean".to_string())?;
    let retryable = obj
        .get("retryable")
        .and_then(Value::as_bool)
        .ok_or_else(|| "failureEnvelope: retryable must be a boolean".to_string())?;
    let reason = obj
        .get("reason")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            "failureEnvelope: reason must be a non-empty non-whitespace string <= 8192 chars"
                .to_string()
        })?;
    if reason.trim().is_empty() || reason.chars().count() > 8192 {
        return Err(
            "failureEnvelope: reason must be a non-empty non-whitespace string <= 8192 chars"
                .to_string(),
        );
    }

    let exit_code_val = obj.get("exitCode").unwrap();
    let exit_code = if exit_code_val.is_null() {
        None
    } else if is_int32(exit_code_val) {
        exit_code_val.as_i64()
    } else {
        return Err("failureEnvelope: exitCode must be an int32 integer or null".to_string());
    };

    let signal = obj.get("signal").unwrap();
    if !signal.is_null() {
        let valid = signal
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 64);
        if !valid {
            return Err(
                "failureEnvelope: signal must be a non-empty string <= 64 chars or null"
                    .to_string(),
            );
        }
    }

    let http_status = obj.get("httpStatus").unwrap();
    if !http_status.is_null() {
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

    let reset_at = obj.get("resetAt").unwrap();
    if !reset_at.is_null() {
        let valid = reset_at.as_str().is_some_and(is_valid_rfc3339);
        if !valid {
            return Err(
                "failureEnvelope: resetAt must be a valid RFC 3339 date-time string or null"
                    .to_string(),
            );
        }
    }

    let stderr = obj.get("boundedStderr").unwrap();
    if !stderr.is_null() {
        let valid = stderr
            .as_str()
            .is_some_and(|s| s.chars().count() <= MAX_BOUNDED_STDERR_CHARS);
        if !valid {
            return Err(format!(
                "failureEnvelope: boundedStderr must be a string <= {MAX_BOUNDED_STDERR_CHARS} chars or null"
            ));
        }
    }

    // Cross-field invariants matching failure-envelope-v1.schema.json
    if category == FailureCategoryV1::LaunchFailure
        && stage == FailureStageV1::PreStart
        && exit_code == Some(64)
    {
        if origin != FailureOriginV1::Launcher {
            return Err(
                "failureEnvelope: launch_failure at pre_start with exitCode == 64 requires origin == 'launcher'"
                    .to_string(),
            );
        }
        if turn_accepted {
            return Err(
                "failureEnvelope: launch_failure at pre_start with exitCode == 64 requires turnAccepted == false"
                    .to_string(),
            );
        }
    }
    if category == FailureCategoryV1::UnknownStartOutcome && retryable {
        return Err(
            "failureEnvelope: unknown_start_outcome requires retryable == false".to_string(),
        );
    }

    Ok(())
}
