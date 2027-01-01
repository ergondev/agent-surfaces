//! Verifies Rust/TypeScript parity against `vectors/vendor-extension-display.json`.

use agent_surfaces_core::vendor_extension_display::{
    DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1, VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1,
    VendorExtensionDisplayModeV1, VendorExtensionItemCategoryV1,
    classify_vendor_extension_event_type_v1, resolve_failure_origin_badge_v1,
    resolve_vendor_extension_display_v1, validate_failure_envelope_value,
    validate_vendor_extension_display_policy_value, FailureOriginV1,
};
use serde_json::{Value, json};
use std::path::PathBuf;

fn vectors_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors/vendor-extension-display.json")
}

#[test]
fn vendor_extension_display_vectors_match_rust() {
    let raw = std::fs::read_to_string(vectors_path())
        .expect("read vectors/vendor-extension-display.json");
    let doc: Value = serde_json::from_str(&raw).expect("parse vector json");

    assert_eq!(
        doc["schemaVersion"].as_str().unwrap(),
        VENDOR_EXTENSION_DISPLAY_SCHEMA_VERSION_V1
    );
    assert_eq!(
        DEFAULT_VENDOR_EXTENSION_DISPLAY_MODE_V1,
        VendorExtensionDisplayModeV1::CollapsedAfterDone
    );

    for case in doc["resolutionCases"].as_array().expect("resolutionCases") {
        let name = case["name"].as_str().unwrap_or("<unnamed>");
        let mode = case["mode"].as_str();
        let category_str = case["category"].as_str().expect("category");
        let category = VendorExtensionItemCategoryV1::parse(category_str)
            .unwrap_or_else(|| panic!("unknown category: {category_str}"));
        let turn_active = case["turnActive"].as_bool().expect("turnActive");

        let got = resolve_vendor_extension_display_v1(mode, category, turn_active);
        let got_json = serde_json::to_value(&got).expect("serialize resolution");
        let projected = json!({
            "visible": got_json["visible"],
            "presentation": got_json["presentation"],
            "collapsed": got_json["collapsed"],
            "includeInspector": got_json["includeInspector"],
            "forcedVisible": got_json["forcedVisible"],
            "retainInTelemetry": got_json["retainInTelemetry"],
        });
        assert_eq!(projected, case["expect"], "resolution case failed: {name}");
    }

    for case in doc["eventClassificationCases"]
        .as_array()
        .expect("eventClassificationCases")
    {
        let event_type = case["eventType"].as_str().expect("eventType");
        let expect = case["expect"].as_str().expect("expect");
        let got = serde_json::to_value(classify_vendor_extension_event_type_v1(event_type))
            .expect("serialize category");
        assert_eq!(got.as_str().unwrap(), expect, "eventType: {event_type}");
    }

    for case in doc["failureOriginBadgeCases"]
        .as_array()
        .expect("failureOriginBadgeCases")
    {
        let origin_str = case["origin"].as_str().expect("origin");
        let origin = FailureOriginV1::parse(origin_str)
            .unwrap_or_else(|| panic!("unknown origin: {origin_str}"));
        let badge = resolve_failure_origin_badge_v1(origin);
        let got = serde_json::to_value(&badge).expect("serialize badge");
        let projected = json!({
            "label": got["label"],
            "ariaLabel": got["ariaLabel"],
            "tone": got["tone"],
            "highlighted": got["highlighted"],
        });
        assert_eq!(projected, case["expect"], "origin: {origin_str}");
    }

    for case in doc["failureEnvelopeCases"]
        .as_array()
        .expect("failureEnvelopeCases")
    {
        let name = case["name"].as_str().unwrap_or("<unnamed>");
        let expect_valid = case["valid"].as_bool().expect("valid");
        let res = validate_failure_envelope_value(&case["input"]);
        assert_eq!(
            res.is_ok(),
            expect_valid,
            "failure envelope case {name}: expected valid={expect_valid}, got {res:?}"
        );
    }

    for case in doc["displayPolicyCases"]
        .as_array()
        .expect("displayPolicyCases")
    {
        let name = case["name"].as_str().unwrap_or("<unnamed>");
        let expect_valid = case["valid"].as_bool().expect("valid");
        let res = validate_vendor_extension_display_policy_value(&case["input"]);
        assert_eq!(
            res.is_ok(),
            expect_valid,
            "display policy case {name}: expected valid={expect_valid}, got {res:?}"
        );
    }
}

#[test]
fn turn_failure_and_turn_limit_visible_in_all_modes() {
    let modes = ["hidden", "collapsed_after_done", "expanded"];
    for event_type in ["turn.failure", "turn.limit"] {
        let category = classify_vendor_extension_event_type_v1(event_type);
        for mode in modes {
            let res = resolve_vendor_extension_display_v1(Some(mode), category, false);
            assert!(res.visible, "{event_type} / {mode} must be visible");
        }
    }
}

#[test]
fn non_negotiable_categories_never_hidden_in_any_mode() {
    let modes = ["hidden", "collapsed_after_done", "expanded"];
    let non_negotiable = [
        VendorExtensionItemCategoryV1::PendingQuestion,
        VendorExtensionItemCategoryV1::TerminalFailure,
        VendorExtensionItemCategoryV1::LimitWithReset,
        VendorExtensionItemCategoryV1::UnknownStartOutcome,
        VendorExtensionItemCategoryV1::ReassignedAnswer,
    ];
    for mode in modes {
        for category in non_negotiable {
            let res = resolve_vendor_extension_display_v1(Some(mode), category, false);
            assert!(res.visible, "{mode} / {category:?} must be visible");
            assert!(res.retain_in_telemetry, "{mode} / {category:?} must retain telemetry");
        }
    }
}

#[test]
fn rejects_proto_key_in_failure_envelope() {
    let raw = r#"{"schemaVersion":"agent-foundry.failure-envelope.v1","origin":"runtime","stage":"pre_start","category":"sqlite_busy","turnAccepted":false,"retryable":true,"exitCode":null,"signal":null,"httpStatus":null,"resetAt":null,"reason":"locked","boundedStderr":null,"__proto__":{"bad":true}}"#;
    let parsed: Value = serde_json::from_str(raw).unwrap();
    let err = validate_failure_envelope_value(&parsed).unwrap_err();
    assert!(
        err.contains("forbidden property \"__proto__\""),
        "unexpected err: {err}"
    );
}
