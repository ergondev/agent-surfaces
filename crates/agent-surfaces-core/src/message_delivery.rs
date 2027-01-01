//! Canonical v1 contract (spec 1.1.0) and strict validator for user-message delivery
//! states, transition events, and race-free transcript ordering
//! (`agent-foundry.message-delivery.v1`).
//!
//! Mirrors `src/contracts/message-delivery.v1.ts` against `vectors/message-delivery.json`.

use serde_json::{Map, Value};
use std::fmt;

pub const MESSAGE_DELIVERY_SCHEMA_VERSION_V1: &str = "agent-foundry.message-delivery.v1";
pub const MESSAGE_DELIVERY_CONTRACT_VERSION_V1: &str = "1.1.0";

pub const DELIVERY_STATES_V1: [&str; 5] = ["sending", "queued", "steering", "committed", "failed"];

const ENVELOPE_REQUIRED_KEYS: [&str; 9] = [
    "schemaVersion",
    "clientMessageId",
    "messageId",
    "deliveryState",
    "boundRunId",
    "sequenceOrdinal",
    "queuePosition",
    "failureReason",
    "updatedAt",
];

const ENVELOPE_OPTIONAL_KEYS: [&str; 1] = ["consumedByModelStep"];

const EVENT_REQUIRED_KEYS: [&str; 8] =
    ["schemaVersion", "eventId", "clientMessageId", "messageId", "fromState", "toState", "occurredAt", "envelope"];

const MAX_SAFE_INTEGER_U64: u64 = 9_007_199_254_740_991;
const DAYS_IN_MONTH: [u32; 13] = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DeliveryStateV1 {
    Sending,
    Queued,
    Steering,
    Committed,
    Failed,
}

impl DeliveryStateV1 {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sending => "sending",
            Self::Queued => "queued",
            Self::Steering => "steering",
            Self::Committed => "committed",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "sending" => Some(Self::Sending),
            "queued" => Some(Self::Queued),
            "steering" => Some(Self::Steering),
            "committed" => Some(Self::Committed),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }

    pub const fn is_bound(self) -> bool {
        matches!(self, Self::Steering | Self::Committed)
    }
}

impl fmt::Display for DeliveryStateV1 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageDeliveryEnvelopeV1 {
    pub schema_version: String,
    pub client_message_id: String,
    pub message_id: Option<String>,
    pub delivery_state: DeliveryStateV1,
    pub bound_run_id: Option<String>,
    pub sequence_ordinal: Option<u64>,
    pub queue_position: Option<u64>,
    pub failure_reason: Option<String>,
    pub updated_at: String,
    pub consumed_by_model_step: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryTransitionEventV1 {
    pub schema_version: String,
    pub event_id: String,
    pub client_message_id: String,
    pub message_id: Option<String>,
    pub from_state: Option<DeliveryStateV1>,
    pub to_state: DeliveryStateV1,
    pub occurred_at: String,
    pub envelope: MessageDeliveryEnvelopeV1,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryValidationError {
    pub message: String,
}

impl DeliveryValidationError {
    fn new(message: impl Into<String>) -> Self {
        Self { message: message.into() }
    }
}

impl fmt::Display for DeliveryValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for DeliveryValidationError {}

pub const fn is_allowed_delivery_transition_v1(from_state: Option<DeliveryStateV1>, to_state: DeliveryStateV1) -> bool {
    matches!(
        (from_state, to_state),
        (None, DeliveryStateV1::Sending)
            | (
                Some(DeliveryStateV1::Sending),
                DeliveryStateV1::Queued | DeliveryStateV1::Steering | DeliveryStateV1::Committed | DeliveryStateV1::Failed,
            )
            | (Some(DeliveryStateV1::Queued), DeliveryStateV1::Steering | DeliveryStateV1::Committed | DeliveryStateV1::Failed,)
            | (Some(DeliveryStateV1::Steering), DeliveryStateV1::Committed | DeliveryStateV1::Queued,)
            | (Some(DeliveryStateV1::Failed), DeliveryStateV1::Sending)
    )
}

fn is_non_empty_string(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| s.chars().any(|c| c == '\u{0085}' || !(c.is_whitespace() || c == '\u{FEFF}')))
}

fn is_safe_non_negative_int(value: &Value) -> Option<u64> {
    if let Some(n) = value.as_u64() {
        return (n <= MAX_SAFE_INTEGER_U64).then_some(n);
    }
    value.as_f64().filter(|f| (0.0..=MAX_SAFE_INTEGER_U64 as f64).contains(f) && f.fract() == 0.0).map(|f| f as u64)
}

fn is_queue_position(value: &Value) -> Option<u64> {
    is_safe_non_negative_int(value).filter(|&n| n >= 1)
}

fn is_leap_year(year: u32) -> bool {
    (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
}

fn parse_ascii_digits(bytes: &[u8]) -> Option<u32> {
    if bytes.is_empty() {
        return None;
    }
    let mut acc: u32 = 0;
    for &b in bytes {
        if !b.is_ascii_digit() {
            return None;
        }
        acc = acc * 10 + u32::from(b - b'0');
    }
    Some(acc)
}

fn is_rfc3339_date_time(value: &Value) -> Option<&str> {
    let s = value.as_str()?;
    let bytes = s.as_bytes();
    // Minimum length: YYYY-MM-DDTHH:MM:SSZ (20 bytes)
    if bytes.len() < 20 {
        return None;
    }
    let year = parse_ascii_digits(&bytes[0..4])?;
    if bytes[4] != b'-' {
        return None;
    }
    let month = parse_ascii_digits(&bytes[5..7])?;
    if !(1..=12).contains(&month) || bytes[7] != b'-' {
        return None;
    }
    let day = parse_ascii_digits(&bytes[8..10])?;
    if !matches!(bytes[10], b'T' | b't') {
        return None;
    }
    let hour = parse_ascii_digits(&bytes[11..13])?;
    if hour > 23 || bytes[13] != b':' {
        return None;
    }
    let minute = parse_ascii_digits(&bytes[14..16])?;
    if minute > 59 || bytes[16] != b':' {
        return None;
    }
    let second = parse_ascii_digits(&bytes[17..19])?;
    if second > 59 {
        return None;
    }

    let mut idx = 19;
    if bytes[idx] == b'.' {
        idx += 1;
        let frac_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx == frac_start {
            return None;
        }
    }

    match bytes.get(idx)? {
        b'Z' | b'z' => {
            if idx + 1 != bytes.len() {
                return None;
            }
        }
        b'+' | b'-' => {
            if bytes.len() != idx + 6 || bytes[idx + 3] != b':' {
                return None;
            }
            let tz_h = parse_ascii_digits(&bytes[idx + 1..idx + 3])?;
            let tz_m = parse_ascii_digits(&bytes[idx + 4..idx + 6])?;
            if tz_h > 23 || tz_m > 59 {
                return None;
            }
        }
        _ => return None,
    }

    let max_day = if month == 2 && is_leap_year(year) { 29 } else { DAYS_IN_MONTH[month as usize] };
    if (1..=max_day).contains(&day) { Some(s) } else { None }
}

fn check_exact_keys(map: &Map<String, Value>, required: &[&str], optional: &[&str], label: &str) -> Result<(), DeliveryValidationError> {
    for &key in required {
        if !map.contains_key(key) {
            return Err(DeliveryValidationError::new(format!("{label}: missing required property \"{key}\"")));
        }
    }
    for key in map.keys() {
        let key_str = key.as_str();
        if !required.contains(&key_str) && !optional.contains(&key_str) {
            return Err(DeliveryValidationError::new(format!("{label}: unexpected property \"{key}\"")));
        }
    }
    Ok(())
}

pub fn validate_message_delivery_envelope_v1(value: &Value) -> Result<MessageDeliveryEnvelopeV1, DeliveryValidationError> {
    let map = value.as_object().ok_or_else(|| DeliveryValidationError::new("envelope: expected an object"))?;

    check_exact_keys(map, &ENVELOPE_REQUIRED_KEYS, &ENVELOPE_OPTIONAL_KEYS, "envelope")?;

    let schema_version = map["schemaVersion"].as_str().unwrap_or_default();
    if schema_version != MESSAGE_DELIVERY_SCHEMA_VERSION_V1 {
        return Err(DeliveryValidationError::new(format!("envelope: schemaVersion must be \"{MESSAGE_DELIVERY_SCHEMA_VERSION_V1}\"")));
    }

    let client_message_id = is_non_empty_string(&map["clientMessageId"])
        .ok_or_else(|| DeliveryValidationError::new("envelope: clientMessageId must be a non-empty string"))?;

    let updated_at = is_rfc3339_date_time(&map["updatedAt"])
        .ok_or_else(|| DeliveryValidationError::new("envelope: updatedAt must be an RFC 3339 date-time string"))?;

    let delivery_state = map["deliveryState"]
        .as_str()
        .and_then(DeliveryStateV1::parse)
        .ok_or_else(|| DeliveryValidationError::new("envelope: unknown deliveryState"))?;

    let message_id_val = &map["messageId"];
    let bound_run_id_val = &map["boundRunId"];
    let sequence_ordinal_val = &map["sequenceOrdinal"];
    let queue_position_val = &map["queuePosition"];
    let failure_reason_val = &map["failureReason"];
    let consumed_val = map.get("consumedByModelStep");

    let message_id: Option<String>;
    let bound_run_id: Option<String>;
    let sequence_ordinal: Option<u64>;
    let queue_position: Option<u64>;
    let failure_reason: Option<String>;
    let consumed_by_model_step: Option<String>;

    match delivery_state {
        DeliveryStateV1::Sending => {
            if !message_id_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: sending requires messageId to be null"));
            }
            if !bound_run_id_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: sending requires boundRunId to be null"));
            }
            if !sequence_ordinal_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: sending requires sequenceOrdinal to be null"));
            }
            if !queue_position_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: sending requires queuePosition to be null"));
            }
            if !failure_reason_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: sending requires failureReason to be null"));
            }
            if consumed_val.is_some_and(|v| !v.is_null()) {
                return Err(DeliveryValidationError::new("envelope: sending requires consumedByModelStep to be null or omitted"));
            }
            message_id = None;
            bound_run_id = None;
            sequence_ordinal = None;
            queue_position = None;
            failure_reason = None;
            consumed_by_model_step = None;
        }
        DeliveryStateV1::Queued => {
            message_id = Some(
                is_non_empty_string(message_id_val)
                    .ok_or_else(|| DeliveryValidationError::new("envelope: queued requires non-empty string messageId"))?
                    .to_string(),
            );
            if !bound_run_id_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: queued requires boundRunId to be null"));
            }
            if !sequence_ordinal_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: queued requires sequenceOrdinal to be null"));
            }
            queue_position = Some(
                is_queue_position(queue_position_val)
                    .ok_or_else(|| DeliveryValidationError::new("envelope: queued requires safe integer queuePosition >= 1"))?,
            );
            if !failure_reason_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: queued requires failureReason to be null"));
            }
            if consumed_val.is_some_and(|v| !v.is_null()) {
                return Err(DeliveryValidationError::new("envelope: queued requires consumedByModelStep to be null or omitted"));
            }
            bound_run_id = None;
            sequence_ordinal = None;
            failure_reason = None;
            consumed_by_model_step = None;
        }
        DeliveryStateV1::Steering | DeliveryStateV1::Committed => {
            let state_name = delivery_state.as_str();
            message_id = Some(
                is_non_empty_string(message_id_val)
                    .ok_or_else(|| DeliveryValidationError::new(format!("envelope: {state_name} requires non-empty string messageId")))?
                    .to_string(),
            );
            bound_run_id = Some(
                is_non_empty_string(bound_run_id_val)
                    .ok_or_else(|| DeliveryValidationError::new(format!("envelope: {state_name} requires non-empty string boundRunId")))?
                    .to_string(),
            );
            sequence_ordinal = Some(is_safe_non_negative_int(sequence_ordinal_val).ok_or_else(|| {
                DeliveryValidationError::new(format!("envelope: {state_name} requires safe integer sequenceOrdinal >= 0"))
            })?);
            if !queue_position_val.is_null() {
                return Err(DeliveryValidationError::new(format!("envelope: {state_name} requires queuePosition to be null")));
            }
            if !failure_reason_val.is_null() {
                return Err(DeliveryValidationError::new(format!("envelope: {state_name} requires failureReason to be null")));
            }
            consumed_by_model_step = match consumed_val {
                None | Some(Value::Null) => None,
                Some(v) => Some(
                    is_non_empty_string(v)
                        .ok_or_else(|| {
                            DeliveryValidationError::new(format!(
                                "envelope: {state_name} requires consumedByModelStep to be null or a non-empty string"
                            ))
                        })?
                        .to_string(),
                ),
            };
            queue_position = None;
            failure_reason = None;
        }
        DeliveryStateV1::Failed => {
            message_id = if message_id_val.is_null() {
                None
            } else {
                Some(
                    is_non_empty_string(message_id_val)
                        .ok_or_else(|| {
                            DeliveryValidationError::new("envelope: failed requires messageId to be null or a non-empty string")
                        })?
                        .to_string(),
                )
            };
            if !bound_run_id_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: failed requires boundRunId to be null"));
            }
            if !sequence_ordinal_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: failed requires sequenceOrdinal to be null"));
            }
            if !queue_position_val.is_null() {
                return Err(DeliveryValidationError::new("envelope: failed requires queuePosition to be null"));
            }
            failure_reason = Some(
                is_non_empty_string(failure_reason_val)
                    .ok_or_else(|| DeliveryValidationError::new("envelope: failed requires non-empty string failureReason"))?
                    .to_string(),
            );
            if consumed_val.is_some_and(|v| !v.is_null()) {
                return Err(DeliveryValidationError::new("envelope: failed requires consumedByModelStep to be null or omitted"));
            }
            bound_run_id = None;
            sequence_ordinal = None;
            queue_position = None;
            consumed_by_model_step = None;
        }
    }

    Ok(MessageDeliveryEnvelopeV1 {
        schema_version: schema_version.to_string(),
        client_message_id: client_message_id.to_string(),
        message_id,
        delivery_state,
        bound_run_id,
        sequence_ordinal,
        queue_position,
        failure_reason,
        updated_at: updated_at.to_string(),
        consumed_by_model_step,
    })
}

pub fn validate_delivery_transition_event_v1(value: &Value) -> Result<DeliveryTransitionEventV1, DeliveryValidationError> {
    let map = value.as_object().ok_or_else(|| DeliveryValidationError::new("event: expected an object"))?;

    check_exact_keys(map, &EVENT_REQUIRED_KEYS, &[], "event")?;

    let schema_version = map["schemaVersion"].as_str().unwrap_or_default();
    if schema_version != MESSAGE_DELIVERY_SCHEMA_VERSION_V1 {
        return Err(DeliveryValidationError::new(format!("event: schemaVersion must be \"{MESSAGE_DELIVERY_SCHEMA_VERSION_V1}\"")));
    }

    let event_id =
        is_non_empty_string(&map["eventId"]).ok_or_else(|| DeliveryValidationError::new("event: eventId must be a non-empty string"))?;

    let client_message_id = is_non_empty_string(&map["clientMessageId"])
        .ok_or_else(|| DeliveryValidationError::new("event: clientMessageId must be a non-empty string"))?;

    let message_id_val = &map["messageId"];
    let message_id = if message_id_val.is_null() {
        None
    } else {
        Some(
            is_non_empty_string(message_id_val)
                .ok_or_else(|| DeliveryValidationError::new("event: messageId must be null or a non-empty string"))?
                .to_string(),
        )
    };

    let from_state_val = &map["fromState"];
    let from_state = if from_state_val.is_null() {
        None
    } else {
        Some(
            from_state_val
                .as_str()
                .and_then(DeliveryStateV1::parse)
                .ok_or_else(|| DeliveryValidationError::new("event: unknown fromState"))?,
        )
    };

    let to_state =
        map["toState"].as_str().and_then(DeliveryStateV1::parse).ok_or_else(|| DeliveryValidationError::new("event: unknown toState"))?;

    let occurred_at = is_rfc3339_date_time(&map["occurredAt"])
        .ok_or_else(|| DeliveryValidationError::new("event: occurredAt must be an RFC 3339 date-time string"))?;

    if !is_allowed_delivery_transition_v1(from_state, to_state) {
        return Err(DeliveryValidationError::new(format!(
            "event: forbidden transition {} -> {to_state}",
            from_state.map_or("null", DeliveryStateV1::as_str)
        )));
    }

    let envelope = validate_message_delivery_envelope_v1(&map["envelope"])
        .map_err(|err| DeliveryValidationError::new(format!("event: invalid {}", err.message)))?;

    if envelope.delivery_state != to_state {
        return Err(DeliveryValidationError::new(format!(
            "event: envelope.deliveryState \"{}\" does not match toState \"{to_state}\"",
            envelope.delivery_state
        )));
    }

    if envelope.client_message_id != client_message_id {
        return Err(DeliveryValidationError::new("event: envelope.clientMessageId does not match clientMessageId"));
    }

    if envelope.message_id != message_id {
        return Err(DeliveryValidationError::new("event: envelope.messageId does not match messageId"));
    }

    // Zero-dropped-steer invariant (1.1.0): steering -> committed requires a
    // non-empty consumedByModelStep watermark.
    if from_state == Some(DeliveryStateV1::Steering) && to_state == DeliveryStateV1::Committed && envelope.consumed_by_model_step.is_none()
    {
        return Err(DeliveryValidationError::new("event: steering -> committed requires non-empty envelope.consumedByModelStep"));
    }

    Ok(DeliveryTransitionEventV1 {
        schema_version: schema_version.to_string(),
        event_id: event_id.to_string(),
        client_message_id: client_message_id.to_string(),
        message_id,
        from_state,
        to_state,
        occurred_at: occurred_at.to_string(),
        envelope,
    })
}
