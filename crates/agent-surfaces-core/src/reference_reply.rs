//! Canonical v1 contract and strict validator for universal references, excerpts,
//! media/document/external anchors, synced voice dictation segments, and single/batch
//! bidirectional reply envelopes (`agent-surfaces.reference-reply.v1`).
//!
//! Always parse untrusted inputs via [`validate_reply_batch_envelope_value`] rather than
//! raw `serde_json::from_value`, and enforce host-level request body size limits before parsing.

use crate::json::{is_safe_surface_url, unsafe_name};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

pub const REFERENCE_REPLY_SCHEMA_VERSION_V1: &str = "agent-surfaces.reference-reply.v1";

pub const MIN_POLYGON_POINTS_V1: usize = 3;
pub const MAX_POLYGON_POINTS_V1: usize = 512;
pub const MIN_FREEHAND_POINTS_V1: usize = 2;
pub const MAX_FREEHAND_POINTS_V1: usize = 2048;

const MAX_SAFE_INTEGER_F64: f64 = 9_007_199_254_740_991.0;

fn parse_safe_u64_from_value(v: &Value) -> Result<u64, String> {
    if let Some(u) = v.as_u64() {
        if (u as f64) <= MAX_SAFE_INTEGER_F64 {
            return Ok(u);
        }
        return Err("integer exceeds MAX_SAFE_INTEGER".to_string());
    }
    if let Some(f) = v.as_f64()
        && f.is_finite()
        && (0.0..=MAX_SAFE_INTEGER_F64).contains(&f)
        && f.fract() == 0.0
    {
        return Ok(f as u64);
    }
    Err("expected a safe non-negative integer".to_string())
}

fn deserialize_safe_u64<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Value::deserialize(deserializer)?;
    parse_safe_u64_from_value(&v).map_err(serde::de::Error::custom)
}

fn deserialize_opt_safe_u64<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    let opt = Option::<Value>::deserialize(deserializer)?;
    match opt {
        None | Some(Value::Null) => Ok(None),
        Some(v) => parse_safe_u64_from_value(&v)
            .map(Some)
            .map_err(serde::de::Error::custom),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticipantKindV1 {
    User,
    Agent,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DispatchModeV1 {
    Direct,
    Batch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DocumentKindV1 {
    Markdown,
    Pdf,
    Docx,
    Code,
    Text,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExternalSourceKindV1 {
    Website,
    DesktopApp,
    Game,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplyAuthorV1 {
    pub kind: ParticipantKindV1,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NormalizedPointV1 {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SpatialShapeV1 {
    Rect { x: f64, y: f64, width: f64, height: f64 },
    Pin { x: f64, y: f64 },
    Polygon { points: Vec<NormalizedPointV1> },
    Freehand { points: Vec<NormalizedPointV1> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VoiceNoteSegmentV1 {
    pub start_ms: f64,
    pub end_ms: f64,
    pub transcript: String,
    /// Optional safe surface URL or opaque asset lookup key.
    /// Opaque IDs are host lookup keys and must never be used as raw filesystem paths or `src` URLs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_ref: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextSpanV1 {
    #[serde(deserialize_with = "deserialize_safe_u64")]
    pub start_offset: u64,
    #[serde(deserialize_with = "deserialize_safe_u64")]
    pub end_offset: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClipSpanMsV1 {
    pub start_ms: f64,
    pub end_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum DocumentLocationV1 {
    #[serde(rename_all = "camelCase")]
    Markdown {
        #[serde(skip_serializing_if = "Option::is_none")]
        heading_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        block_index: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        start_line: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        end_line: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Pdf {
        #[serde(deserialize_with = "deserialize_safe_u64")]
        page_number: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        shape: Option<SpatialShapeV1>,
        #[serde(skip_serializing_if = "Option::is_none")]
        text_span: Option<TextSpanV1>,
    },
    #[serde(rename_all = "camelCase")]
    Docx {
        #[serde(skip_serializing_if = "Option::is_none")]
        section_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        paragraph_index: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        start_offset: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        end_offset: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    LineRange {
        #[serde(deserialize_with = "deserialize_safe_u64")]
        start_line: u64,
        #[serde(deserialize_with = "deserialize_safe_u64")]
        end_line: u64,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        start_column: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        end_column: Option<u64>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReferenceAnchorV1 {
    #[serde(rename_all = "camelCase")]
    Message {
        message_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        thread_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        part_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        author_kind: Option<ParticipantKindV1>,
        #[serde(skip_serializing_if = "Option::is_none")]
        quote: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TextExcerpt {
        source_id: String,
        quote: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        prefix: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        suffix: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        start_offset: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        end_offset: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        start_line: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "deserialize_opt_safe_u64")]
        end_line: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    ImageRegion {
        media_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        uri: Option<String>,
        shape: SpatialShapeV1,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    VideoAnnotation {
        media_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        uri: Option<String>,
        timestamp_ms: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        end_ms: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        shape: Option<SpatialShapeV1>,
        #[serde(skip_serializing_if = "Option::is_none")]
        persist_shape_across_span: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        voice_segments: Option<Vec<VoiceNoteSegmentV1>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    DocumentAnchor {
        document_kind: DocumentKindV1,
        uri: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        quote: Option<String>,
        location: DocumentLocationV1,
    },
    #[serde(rename_all = "camelCase")]
    ExternalAnchor {
        source_kind: ExternalSourceKindV1,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        selector: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        app_name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        window_title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        shape: Option<SpatialShapeV1>,
        #[serde(skip_serializing_if = "Option::is_none")]
        clip_span_ms: Option<ClipSpanMsV1>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplyItemV1 {
    pub item_id: String,
    pub anchor: ReferenceAnchorV1,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_segments: Option<Vec<VoiceNoteSegmentV1>>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplyBatchEnvelopeV1 {
    pub schema_version: String,
    pub reply_id: String,
    pub dispatch_mode: DispatchModeV1,
    pub author: ReplyAuthorV1,
    pub items: Vec<ReplyItemV1>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary_text: Option<String>,
    pub created_at: String,
}

fn is_non_empty_str(v: &Value) -> bool {
    matches!(v, Value::String(s) if !s.is_empty() && s.chars().any(|c| !c.is_whitespace()))
}

fn is_leap_year(year: u32) -> bool {
    (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
}

fn is_rfc3339_datetime(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() < 20 {
        return false;
    }
    let is_digits = |slice: &[u8]| slice.iter().all(|c| c.is_ascii_digit());
    if !is_digits(&b[0..4]) || b[4] != b'-' || !is_digits(&b[5..7]) || b[7] != b'-' || !is_digits(&b[8..10]) {
        return false;
    }
    if b[10] != b'T' && b[10] != b't' {
        return false;
    }
    if !is_digits(&b[11..13]) || b[13] != b':' || !is_digits(&b[14..16]) || b[16] != b':' || !is_digits(&b[17..19]) {
        return false;
    }
    let year: u32 = s[0..4].parse().unwrap_or(0);
    let month: usize = s[5..7].parse().unwrap_or(0);
    let day: u32 = s[8..10].parse().unwrap_or(0);
    let hour: u32 = s[11..13].parse().unwrap_or(99);
    let minute: u32 = s[14..16].parse().unwrap_or(99);
    let second: u32 = s[17..19].parse().unwrap_or(99);
    if !(1..=12).contains(&month) || hour > 23 || minute > 59 || second > 59 {
        return false;
    }
    const DAYS_IN_MONTH: [u32; 13] = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let max_day = if month == 2 && is_leap_year(year) { 29 } else { DAYS_IN_MONTH[month] };
    if !(1..=max_day).contains(&day) {
        return false;
    }
    let mut idx = 19;
    if idx < b.len() && b[idx] == b'.' {
        idx += 1;
        let frac_start = idx;
        while idx < b.len() && b[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx == frac_start {
            return false;
        }
    }
    let tz = &b[idx..];
    match tz {
        [b'Z'] | [b'z'] => true,
        [b'+' | b'-', h1, h2, b':', m1, m2] => {
            if !h1.is_ascii_digit() || !h2.is_ascii_digit() || !m1.is_ascii_digit() || !m2.is_ascii_digit() {
                return false;
            }
            let tz_h = (h1 - b'0') * 10 + (h2 - b'0');
            let tz_m = (m1 - b'0') * 10 + (m2 - b'0');
            tz_h <= 23 && tz_m <= 59
        }
        _ => false,
    }
}

fn is_safe_non_negative_int(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n.is_finite() && (0.0..=MAX_SAFE_INTEGER_F64).contains(&n) && n.fract() == 0.0)
}

fn is_safe_positive_int(v: &Value) -> bool {
    is_safe_non_negative_int(v) && v.as_f64().is_some_and(|n| n >= 1.0)
}

fn is_finite_non_negative(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n.is_finite() && n >= 0.0)
}

fn is_normalized_coord(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n.is_finite() && (0.0..=1.0).contains(&n))
}

fn format_unexpected(v: &Value) -> String {
    match v {
        Value::String(s) => format!("\"{s}\""),
        Value::Null => "null".to_string(),
        Value::Bool(_) => "<boolean>".to_string(),
        Value::Number(_) => "<number>".to_string(),
        Value::Array(_) => "<object>".to_string(),
        Value::Object(_) => "<object>".to_string(),
    }
}

fn check_allowed_keys(obj: &Map<String, Value>, required: &[&str], optional: &[&str], label: &str) -> Result<(), String> {
    for &key in required {
        if !obj.contains_key(key) {
            return Err(format!("{label}: missing required property \"{key}\""));
        }
    }
    for key in obj.keys() {
        if unsafe_name(key) {
            return Err(format!("{label}: forbidden property \"{key}\""));
        }
        if !required.contains(&key.as_str()) && !optional.contains(&key.as_str()) {
            return Err(format!("{label}: unexpected property \"{key}\""));
        }
    }
    Ok(())
}

fn check_optional_non_empty_str(obj: &Map<String, Value>, key: &str, label: &str) -> Result<(), String> {
    if let Some(v) = obj.get(key)
        && !is_non_empty_str(v)
    {
        return Err(format!("{label}: {key} must be a non-empty string"));
    }
    Ok(())
}

fn is_participant_kind(v: &Value) -> bool {
    matches!(v.as_str(), Some("user" | "agent" | "system"))
}

fn validate_point(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    check_allowed_keys(obj, &["x", "y"], &[], label)?;
    if !is_normalized_coord(&obj["x"]) {
        return Err(format!("{label}: x must be a finite number in [0, 1]"));
    }
    if !is_normalized_coord(&obj["y"]) {
        return Err(format!("{label}: y must be a finite number in [0, 1]"));
    }
    Ok(())
}

pub fn validate_spatial_shape_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    let kind_val = obj.get("kind").ok_or_else(|| format!("{label}: missing required property \"kind\""))?;
    let kind = match kind_val.as_str() {
        Some(k @ ("rect" | "pin" | "polygon" | "freehand")) => k,
        _ => return Err(format!("{label}: unknown kind {}", format_unexpected(kind_val))),
    };
    match kind {
        "rect" => {
            check_allowed_keys(obj, &["kind", "x", "y", "width", "height"], &[], label)?;
            if !is_normalized_coord(&obj["x"]) || !is_normalized_coord(&obj["y"]) {
                return Err(format!("{label}: x and y must be finite numbers in [0, 1]"));
            }
            let w = obj["width"].as_f64().unwrap_or(f64::NAN);
            if !w.is_finite() || w <= 0.0 || w > 1.0 {
                return Err(format!("{label}: width must be a finite number in (0, 1]"));
            }
            let h = obj["height"].as_f64().unwrap_or(f64::NAN);
            if !h.is_finite() || h <= 0.0 || h > 1.0 {
                return Err(format!("{label}: height must be a finite number in (0, 1]"));
            }
            let x = obj["x"].as_f64().unwrap();
            let y = obj["y"].as_f64().unwrap();
            if x + w > 1.0 {
                return Err(format!("{label}: x + width must be <= 1"));
            }
            if y + h > 1.0 {
                return Err(format!("{label}: y + height must be <= 1"));
            }
        }
        "pin" => {
            check_allowed_keys(obj, &["kind", "x", "y"], &[], label)?;
            if !is_normalized_coord(&obj["x"]) || !is_normalized_coord(&obj["y"]) {
                return Err(format!("{label}: x and y must be finite numbers in [0, 1]"));
            }
        }
        "polygon" | "freehand" => {
            check_allowed_keys(obj, &["kind", "points"], &[], label)?;
            let pts = obj["points"].as_array().ok_or_else(|| format!("{label}: points must be an array"))?;
            let (min_pts, max_pts) = if kind == "polygon" {
                (MIN_POLYGON_POINTS_V1, MAX_POLYGON_POINTS_V1)
            } else {
                (MIN_FREEHAND_POINTS_V1, MAX_FREEHAND_POINTS_V1)
            };
            if pts.len() < min_pts || pts.len() > max_pts {
                return Err(format!("{label}: {kind} requires between {min_pts} and {max_pts} points"));
            }
            for (i, pt) in pts.iter().enumerate() {
                validate_point(pt, &format!("{label}.points[{i}]"))?;
            }
        }
        _ => unreachable!(),
    }
    Ok(())
}

fn has_uri_scheme(s: &str) -> bool {
    let Some(colon) = s.find(':') else {
        return false;
    };
    if colon == 0 {
        return false;
    }
    let bytes = s.as_bytes();
    if !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    bytes[1..colon]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

/// Validates `audioRef` as either a safe surface URL (when it has a URI scheme)
/// or an opaque asset lookup key free of ASCII control characters, U+0085/U+FEFF,
/// backslashes, or path-traversal segments (`..`).
///
/// Opaque IDs are host lookup keys and must never be used as raw filesystem paths or `src` URLs.
fn is_safe_audio_ref(v: &Value) -> bool {
    let Some(s) = v.as_str() else {
        return false;
    };
    if !is_non_empty_str(v) {
        return false;
    }
    if s.chars().any(|c| c.is_ascii_control() || matches!(c, '\u{0085}' | '\u{FEFF}'))
        || s.contains('\\')
    {
        return false;
    }
    let trimmed = s.trim();
    if has_uri_scheme(trimmed) {
        return is_safe_surface_url(trimmed);
    }
    !trimmed.split('/').any(|seg| seg == "..")
}

pub fn validate_voice_segment_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    check_allowed_keys(obj, &["startMs", "endMs", "transcript"], &["audioRef"], label)?;
    if !is_finite_non_negative(&obj["startMs"]) {
        return Err(format!("{label}: startMs must be a finite number >= 0"));
    }
    if !is_finite_non_negative(&obj["endMs"]) {
        return Err(format!("{label}: endMs must be a finite number >= 0"));
    }
    if obj["endMs"].as_f64().unwrap() < obj["startMs"].as_f64().unwrap() {
        return Err(format!("{label}: endMs must be >= startMs"));
    }
    if !is_non_empty_str(&obj["transcript"]) {
        return Err(format!("{label}: transcript must be a non-empty string"));
    }
    if let Some(audio_ref) = obj.get("audioRef")
        && !is_safe_audio_ref(audio_ref)
    {
        return Err(format!(
            "{label}: audioRef must be a safe opaque identifier or safe surface URL"
        ));
    }
    Ok(())
}

fn validate_voice_segments_value(v: &Value, label: &str) -> Result<(), String> {
    let arr = v.as_array().ok_or_else(|| format!("{label}: must be an array"))?;
    for (i, seg) in arr.iter().enumerate() {
        validate_voice_segment_value(seg, &format!("{label}[{i}]"))?;
    }
    Ok(())
}

fn validate_text_span_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    check_allowed_keys(obj, &["startOffset", "endOffset"], &[], label)?;
    if !is_safe_non_negative_int(&obj["startOffset"]) {
        return Err(format!("{label}: startOffset must be a safe integer >= 0"));
    }
    if !is_safe_non_negative_int(&obj["endOffset"]) {
        return Err(format!("{label}: endOffset must be a safe integer >= 0"));
    }
    if obj["endOffset"].as_f64().unwrap() < obj["startOffset"].as_f64().unwrap() {
        return Err(format!("{label}: endOffset must be >= startOffset"));
    }
    Ok(())
}

fn validate_clip_span_ms_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    check_allowed_keys(obj, &["startMs", "endMs"], &[], label)?;
    if !is_finite_non_negative(&obj["startMs"]) {
        return Err(format!("{label}: startMs must be a finite number >= 0"));
    }
    if !is_finite_non_negative(&obj["endMs"]) {
        return Err(format!("{label}: endMs must be a finite number >= 0"));
    }
    if obj["endMs"].as_f64().unwrap() < obj["startMs"].as_f64().unwrap() {
        return Err(format!("{label}: endMs must be >= startMs"));
    }
    Ok(())
}

pub fn validate_document_location_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    let kind_val = obj.get("kind").ok_or_else(|| format!("{label}: missing required property \"kind\""))?;
    let kind = match kind_val.as_str() {
        Some(k @ ("markdown" | "pdf" | "docx" | "line_range")) => k,
        _ => return Err(format!("{label}: unknown kind {}", format_unexpected(kind_val))),
    };
    match kind {
        "markdown" => {
            check_allowed_keys(obj, &["kind"], &["headingId", "blockIndex", "startLine", "endLine"], label)?;
            let has_heading = obj.contains_key("headingId");
            let has_block = obj.contains_key("blockIndex");
            let has_start = obj.contains_key("startLine");
            let has_end = obj.contains_key("endLine");
            if !has_heading && !has_block && !has_start && !has_end {
                return Err(format!("{label}: markdown location requires at least one locator field"));
            }
            check_optional_non_empty_str(obj, "headingId", label)?;
            if has_block && !is_safe_non_negative_int(&obj["blockIndex"]) {
                return Err(format!("{label}: blockIndex must be a safe integer >= 0"));
            }
            if has_start && !is_safe_positive_int(&obj["startLine"]) {
                return Err(format!("{label}: startLine must be a safe integer >= 1"));
            }
            if has_end && !is_safe_positive_int(&obj["endLine"]) {
                return Err(format!("{label}: endLine must be a safe integer >= 1"));
            }
            if has_start && has_end && obj["endLine"].as_f64().unwrap() < obj["startLine"].as_f64().unwrap() {
                return Err(format!("{label}: endLine must be >= startLine"));
            }
        }
        "pdf" => {
            check_allowed_keys(obj, &["kind", "pageNumber"], &["shape", "textSpan"], label)?;
            if !is_safe_positive_int(&obj["pageNumber"]) {
                return Err(format!("{label}: pageNumber must be a safe integer >= 1"));
            }
            if let Some(shape) = obj.get("shape") {
                validate_spatial_shape_value(shape, &format!("{label}.shape"))?;
            }
            if let Some(span) = obj.get("textSpan") {
                validate_text_span_value(span, &format!("{label}.textSpan"))?;
            }
        }
        "docx" => {
            check_allowed_keys(obj, &["kind"], &["sectionId", "paragraphIndex", "startOffset", "endOffset"], label)?;
            let has_section = obj.contains_key("sectionId");
            let has_para = obj.contains_key("paragraphIndex");
            if !has_section && !has_para {
                return Err(format!("{label}: docx location requires sectionId or paragraphIndex"));
            }
            check_optional_non_empty_str(obj, "sectionId", label)?;
            if has_para && !is_safe_non_negative_int(&obj["paragraphIndex"]) {
                return Err(format!("{label}: paragraphIndex must be a safe integer >= 0"));
            }
            let has_start = obj.contains_key("startOffset");
            let has_end = obj.contains_key("endOffset");
            if has_start && !is_safe_non_negative_int(&obj["startOffset"]) {
                return Err(format!("{label}: startOffset must be a safe integer >= 0"));
            }
            if has_end && !is_safe_non_negative_int(&obj["endOffset"]) {
                return Err(format!("{label}: endOffset must be a safe integer >= 0"));
            }
            if has_start && has_end && obj["endOffset"].as_f64().unwrap() < obj["startOffset"].as_f64().unwrap() {
                return Err(format!("{label}: endOffset must be >= startOffset"));
            }
        }
        "line_range" => {
            check_allowed_keys(obj, &["kind", "startLine", "endLine"], &["startColumn", "endColumn"], label)?;
            if !is_safe_positive_int(&obj["startLine"]) {
                return Err(format!("{label}: startLine must be a safe integer >= 1"));
            }
            if !is_safe_positive_int(&obj["endLine"]) {
                return Err(format!("{label}: endLine must be a safe integer >= 1"));
            }
            let start_line = obj["startLine"].as_f64().unwrap();
            let end_line = obj["endLine"].as_f64().unwrap();
            if end_line < start_line {
                return Err(format!("{label}: endLine must be >= startLine"));
            }
            let has_sc = obj.contains_key("startColumn");
            let has_ec = obj.contains_key("endColumn");
            if has_sc && !is_safe_positive_int(&obj["startColumn"]) {
                return Err(format!("{label}: startColumn must be a safe integer >= 1"));
            }
            if has_ec && !is_safe_positive_int(&obj["endColumn"]) {
                return Err(format!("{label}: endColumn must be a safe integer >= 1"));
            }
            if start_line == end_line && has_sc && has_ec && obj["endColumn"].as_f64().unwrap() < obj["startColumn"].as_f64().unwrap() {
                return Err(format!("{label}: endColumn must be >= startColumn on the same line"));
            }
        }
        _ => unreachable!(),
    }
    Ok(())
}

pub fn validate_reference_anchor_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    let kind_val = obj.get("kind").ok_or_else(|| format!("{label}: missing required property \"kind\""))?;
    let kind = match kind_val.as_str() {
        Some(k @ ("message" | "text_excerpt" | "image_region" | "video_annotation" | "document_anchor" | "external_anchor")) => k,
        _ => return Err(format!("{label}: unknown kind {}", format_unexpected(kind_val))),
    };
    match kind {
        "message" => {
            check_allowed_keys(obj, &["kind", "messageId"], &["threadId", "partId", "authorKind", "quote"], label)?;
            if !is_non_empty_str(&obj["messageId"]) {
                return Err(format!("{label}: messageId must be a non-empty string"));
            }
            for opt in ["threadId", "partId", "quote"] {
                check_optional_non_empty_str(obj, opt, label)?;
            }
            if let Some(ak) = obj.get("authorKind")
                && !is_participant_kind(ak)
            {
                return Err(format!("{label}: unknown authorKind {}", format_unexpected(ak)));
            }
        }
        "text_excerpt" => {
            check_allowed_keys(
                obj,
                &["kind", "sourceId", "quote"],
                &["prefix", "suffix", "startOffset", "endOffset", "startLine", "endLine"],
                label,
            )?;
            if !is_non_empty_str(&obj["sourceId"]) {
                return Err(format!("{label}: sourceId must be a non-empty string"));
            }
            if !is_non_empty_str(&obj["quote"]) {
                return Err(format!("{label}: quote must be a non-empty string"));
            }
            if let Some(prefix) = obj.get("prefix")
                && !prefix.is_string()
            {
                return Err(format!("{label}: prefix must be a string"));
            }
            if let Some(suffix) = obj.get("suffix")
                && !suffix.is_string()
            {
                return Err(format!("{label}: suffix must be a string"));
            }
            let has_so = obj.contains_key("startOffset");
            let has_eo = obj.contains_key("endOffset");
            if has_so && !is_safe_non_negative_int(&obj["startOffset"]) {
                return Err(format!("{label}: startOffset must be a safe integer >= 0"));
            }
            if has_eo && !is_safe_non_negative_int(&obj["endOffset"]) {
                return Err(format!("{label}: endOffset must be a safe integer >= 0"));
            }
            if has_so && has_eo && obj["endOffset"].as_f64().unwrap() < obj["startOffset"].as_f64().unwrap() {
                return Err(format!("{label}: endOffset must be >= startOffset"));
            }
            let has_sl = obj.contains_key("startLine");
            let has_el = obj.contains_key("endLine");
            if has_sl && !is_safe_positive_int(&obj["startLine"]) {
                return Err(format!("{label}: startLine must be a safe integer >= 1"));
            }
            if has_el && !is_safe_positive_int(&obj["endLine"]) {
                return Err(format!("{label}: endLine must be a safe integer >= 1"));
            }
            if has_sl && has_el && obj["endLine"].as_f64().unwrap() < obj["startLine"].as_f64().unwrap() {
                return Err(format!("{label}: endLine must be >= startLine"));
            }
        }
        "image_region" => {
            check_allowed_keys(obj, &["kind", "mediaId", "shape"], &["uri", "label"], label)?;
            if !is_non_empty_str(&obj["mediaId"]) {
                return Err(format!("{label}: mediaId must be a non-empty string"));
            }
            if let Some(uri) = obj.get("uri")
                && !uri.as_str().is_some_and(|s| !s.trim().is_empty() && is_safe_surface_url(s))
            {
                return Err(format!("{label}: uri must be a safe surface URL"));
            }
            check_optional_non_empty_str(obj, "label", label)?;
            validate_spatial_shape_value(&obj["shape"], &format!("{label}.shape"))?;
        }
        "video_annotation" => {
            check_allowed_keys(
                obj,
                &["kind", "mediaId", "timestampMs"],
                &["uri", "endMs", "shape", "persistShapeAcrossSpan", "voiceSegments", "label"],
                label,
            )?;
            if !is_non_empty_str(&obj["mediaId"]) {
                return Err(format!("{label}: mediaId must be a non-empty string"));
            }
            if !is_finite_non_negative(&obj["timestampMs"]) {
                return Err(format!("{label}: timestampMs must be a finite number >= 0"));
            }
            let ts = obj["timestampMs"].as_f64().unwrap();
            if let Some(uri) = obj.get("uri")
                && !uri.as_str().is_some_and(|s| !s.trim().is_empty() && is_safe_surface_url(s))
            {
                return Err(format!("{label}: uri must be a safe surface URL"));
            }
            let has_end = obj.contains_key("endMs");
            if let Some(end_val) = obj.get("endMs") {
                if !is_finite_non_negative(end_val) {
                    return Err(format!("{label}: endMs must be a finite number >= 0"));
                }
                if end_val.as_f64().unwrap() < ts {
                    return Err(format!("{label}: endMs must be >= timestampMs"));
                }
            }
            let has_shape = obj.contains_key("shape");
            if let Some(shape) = obj.get("shape") {
                validate_spatial_shape_value(shape, &format!("{label}.shape"))?;
            }
            if let Some(persist_val) = obj.get("persistShapeAcrossSpan") {
                let persist = persist_val.as_bool().ok_or_else(|| format!("{label}: persistShapeAcrossSpan must be a boolean"))?;
                if persist && (!has_shape || !has_end) {
                    return Err(format!("{label}: persistShapeAcrossSpan requires both shape and endMs"));
                }
            }
            if let Some(segs) = obj.get("voiceSegments") {
                validate_voice_segments_value(segs, &format!("{label}.voiceSegments"))?;
            }
            check_optional_non_empty_str(obj, "label", label)?;
        }
        "document_anchor" => {
            check_allowed_keys(obj, &["kind", "documentKind", "uri", "location"], &["title", "quote"], label)?;
            let dk = &obj["documentKind"];
            if !matches!(dk.as_str(), Some("markdown" | "pdf" | "docx" | "code" | "text")) {
                return Err(format!("{label}: unknown documentKind {}", format_unexpected(dk)));
            }
            if !obj["uri"].as_str().is_some_and(|s| !s.trim().is_empty() && is_safe_surface_url(s)) {
                return Err(format!("{label}: uri must be a safe surface URL"));
            }
            check_optional_non_empty_str(obj, "title", label)?;
            check_optional_non_empty_str(obj, "quote", label)?;
            validate_document_location_value(&obj["location"], &format!("{label}.location"))?;
        }
        "external_anchor" => {
            check_allowed_keys(
                obj,
                &["kind", "sourceKind"],
                &["title", "url", "selector", "appName", "windowTitle", "shape", "clipSpanMs"],
                label,
            )?;
            let sk = &obj["sourceKind"];
            let source_kind = match sk.as_str() {
                Some(s @ ("website" | "desktop_app" | "game")) => s,
                _ => return Err(format!("{label}: unknown sourceKind {}", format_unexpected(sk))),
            };
            let url_opt = obj.get("url");
            if source_kind == "website" && url_opt.is_none() {
                return Err(format!("{label}: website sourceKind requires url"));
            }
            if let Some(url) = url_opt
                && !url.as_str().is_some_and(|s| !s.trim().is_empty() && is_safe_surface_url(s))
            {
                return Err(format!("{label}: url must be a safe surface URL"));
            }
            for opt in ["title", "selector", "appName", "windowTitle"] {
                check_optional_non_empty_str(obj, opt, label)?;
            }
            if let Some(shape) = obj.get("shape") {
                validate_spatial_shape_value(shape, &format!("{label}.shape"))?;
            }
            if let Some(clip) = obj.get("clipSpanMs") {
                validate_clip_span_ms_value(clip, &format!("{label}.clipSpanMs"))?;
            }
        }
        _ => unreachable!(),
    }
    Ok(())
}

pub fn validate_reply_author_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    check_allowed_keys(obj, &["kind", "id"], &["label"], label)?;
    if !is_participant_kind(&obj["kind"]) {
        return Err(format!("{label}: unknown kind {}", format_unexpected(&obj["kind"])));
    }
    if !is_non_empty_str(&obj["id"]) {
        return Err(format!("{label}: id must be a non-empty string"));
    }
    check_optional_non_empty_str(obj, "label", label)?;
    Ok(())
}

pub fn validate_reply_item_value(v: &Value, label: &str) -> Result<(), String> {
    let obj = v.as_object().ok_or_else(|| format!("{label}: expected an object"))?;
    check_allowed_keys(obj, &["itemId", "anchor", "createdAt"], &["noteText", "voiceSegments"], label)?;
    if !is_non_empty_str(&obj["itemId"]) {
        return Err(format!("{label}: itemId must be a non-empty string"));
    }
    if !obj["createdAt"].as_str().is_some_and(is_rfc3339_datetime) {
        return Err(format!("{label}: createdAt must be an RFC 3339 date-time string"));
    }
    check_optional_non_empty_str(obj, "noteText", label)?;
    if let Some(segs) = obj.get("voiceSegments") {
        validate_voice_segments_value(segs, &format!("{label}.voiceSegments"))?;
    }
    validate_reference_anchor_value(&obj["anchor"], &format!("{label}.anchor"))?;
    Ok(())
}

pub fn validate_reply_batch_envelope_value(v: &Value) -> Result<ReplyBatchEnvelopeV1, String> {
    let obj = v.as_object().ok_or_else(|| "envelope: expected an object".to_string())?;
    check_allowed_keys(obj, &["schemaVersion", "replyId", "dispatchMode", "author", "items", "createdAt"], &["summaryText"], "envelope")?;
    if obj["schemaVersion"].as_str() != Some(REFERENCE_REPLY_SCHEMA_VERSION_V1) {
        return Err(format!("envelope: schemaVersion must be \"{REFERENCE_REPLY_SCHEMA_VERSION_V1}\""));
    }
    if !is_non_empty_str(&obj["replyId"]) {
        return Err("envelope: replyId must be a non-empty string".to_string());
    }
    let dispatch_mode = match obj["dispatchMode"].as_str() {
        Some(m @ ("direct" | "batch")) => m,
        _ => return Err(format!("envelope: unknown dispatchMode {}", format_unexpected(&obj["dispatchMode"]))),
    };
    if !obj["createdAt"].as_str().is_some_and(is_rfc3339_datetime) {
        return Err("envelope: createdAt must be an RFC 3339 date-time string".to_string());
    }
    check_optional_non_empty_str(obj, "summaryText", "envelope")?;
    validate_reply_author_value(&obj["author"], "envelope.author")?;
    let items = obj["items"].as_array().ok_or_else(|| "envelope: items must be an array".to_string())?;
    if items.is_empty() {
        return Err("envelope: items must be non-empty".to_string());
    }
    if dispatch_mode == "direct" && items.len() != 1 {
        return Err("envelope: direct dispatchMode requires exactly 1 item".to_string());
    }
    let mut seen_ids = HashSet::new();
    for (i, item) in items.iter().enumerate() {
        validate_reply_item_value(item, &format!("envelope.items[{i}]"))?;
        let item_id = item["itemId"].as_str().unwrap();
        if !seen_ids.insert(item_id) {
            return Err(format!("envelope: duplicate itemId \"{item_id}\""));
        }
    }
    serde_json::from_value(v.clone()).map_err(|e| format!("envelope: {e}"))
}
