//! Verifies 100% parity between Rust and TypeScript on `vectors/reference-reply.json`.
use agent_surfaces_core::reference_reply::{
    MAX_FREEHAND_POINTS_V1, MAX_POLYGON_POINTS_V1, validate_reply_batch_envelope_value, validate_spatial_shape_value,
};
use serde_json::{Value, json};
use std::path::PathBuf;

fn vectors_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/reference-reply.json")
}

#[test]
fn reference_reply_vectors_match_expected_validity() {
    let raw = std::fs::read_to_string(vectors_path()).expect("read vectors/reference-reply.json");
    let cases: Vec<Value> = serde_json::from_str(&raw).expect("parse vector json");
    assert!(!cases.is_empty(), "reference-reply.json should not be empty");

    let mut failures = Vec::new();
    for case in &cases {
        let name = case["name"].as_str().unwrap_or("<unnamed>");
        let expect_valid = case["valid"].as_bool().expect("valid bool");
        let res = validate_reply_batch_envelope_value(&case["input"]);
        if res.is_ok() != expect_valid {
            failures.push(format!("{name}: expected valid={expect_valid}, got {res:?}"));
        }
    }

    assert!(
        failures.is_empty(),
        "reference-reply.json: {} failures out of {} cases:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
}

#[test]
fn enforces_polygon_and_freehand_upper_bounds() {
    let make_pts = |n: usize| -> Value { Value::Array((0..n).map(|_| json!({ "x": 0.1, "y": 0.1 })).collect()) };

    assert!(validate_spatial_shape_value(&json!({ "kind": "polygon", "points": make_pts(MAX_POLYGON_POINTS_V1) }), "shape").is_ok());
    assert!(validate_spatial_shape_value(&json!({ "kind": "polygon", "points": make_pts(MAX_POLYGON_POINTS_V1 + 1) }), "shape").is_err());

    assert!(validate_spatial_shape_value(&json!({ "kind": "freehand", "points": make_pts(MAX_FREEHAND_POINTS_V1) }), "shape").is_ok());
    assert!(validate_spatial_shape_value(&json!({ "kind": "freehand", "points": make_pts(MAX_FREEHAND_POINTS_V1 + 1) }), "shape").is_err());
}

#[test]
fn rejects_proto_key_in_json() {
    let raw = r#"{"schemaVersion":"agent-surfaces.reference-reply.v1","replyId":"r1","dispatchMode":"direct","author":{"kind":"user","id":"u1"},"createdAt":"2026-12-26T10:00:00Z","items":[{"itemId":"i1","createdAt":"2026-12-26T10:00:00Z","anchor":{"kind":"message","messageId":"m1"}}],"__proto__":{"polluted":true}}"#;
    let parsed: Value = serde_json::from_str(raw).unwrap();
    let err = validate_reply_batch_envelope_value(&parsed).unwrap_err();
    assert!(err.contains("forbidden property \"__proto__\""), "unexpected err: {err}");
}
