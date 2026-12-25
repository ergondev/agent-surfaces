//! Regression tests for PR #10 security, parity, and hygiene fixes in agent-surfaces-core.
use agent_surfaces_core::json::{MAX_POINTER_DEPTH, MAX_VALUE_DEPTH, is_safe_surface_url, parse};
use agent_surfaces_core::{core, surface};
use serde_json::json;

#[test]
fn h5_m1_caps_pointer_and_value_depth() {
    assert!(parse(&"/a".repeat(MAX_POINTER_DEPTH)).is_some());
    assert!(parse(&"/a".repeat(MAX_POINTER_DEPTH + 1)).is_none());

    let mut deep = json!(1);
    for _ in 0..(MAX_VALUE_DEPTH + 4) {
        deep = json!({ "a": deep });
    }
    let mut state = core::initial();
    let fx = core::reduce(
        &mut state,
        core::Event::Local {
            ops: vec![core::Op::Add { path: "/x".into(), value: deep }],
        },
    );
    assert!(fx.is_empty());

    let doc = json!({
        "schema": "agent-surfaces.surface.v1",
        "id": "s-deep",
        "root": "b",
        "nodes": {
            "b": {
                "type": "button",
                "props": { "label": "OK" },
                "on": { "press": { "set": { format!("/local{}", "/a".repeat(1000)): 1 } } }
            }
        }
    });
    let r = surface::resolve(
        &doc,
        &json!({ "data": { "local": {} } }),
        &json!({ "registry": { "button": [1] }, "limits": { "depth": 32, "nodes": 100, "rows": 50, "work": 1000 } }),
    );
    assert!(r["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "unsafe_set_path"));
}

#[test]
fn m6_normalises_null_optional_fields_in_core_events() {
    let ev: core::Event = serde_json::from_value(json!({
        "kind": "frame",
        "alias": "items",
        "sub": 1,
        "frame": { "type": "error", "error": { "code": "E", "message": "x" }, "fatal": false, "clear": null }
    }))
    .expect("null clear should deserialize to false");

    let mut state = core::initial();
    core::reduce(
        &mut state,
        core::Event::Open {
            sources: [(String::from("items"), core::SourceRef { source: "items".into(), params: None })].into(),
            local: None,
            limits: None,
        },
    );
    let fx = core::reduce(&mut state, ev);
    assert!(fx.is_empty());
}

#[test]
fn m8_fails_closed_on_actions_and_filters_unsafe_href() {
    assert!(is_safe_surface_url("https://example.org/docs"));
    assert!(is_safe_surface_url("mailto:team@example.org"));
    assert!(!is_safe_surface_url("javascript:alert(1)"));
    assert!(!is_safe_surface_url("data:text/html,<script>alert(1)</script>"));
    assert!(!is_safe_surface_url("blob:https://example.org/id"));
    assert!(!is_safe_surface_url("file:///etc/passwd"));

    let doc = json!({
        "schema": "agent-surfaces.surface.v1",
        "id": "s-policy",
        "root": "r",
        "nodes": {
            "r": { "type": "stack", "children": ["l", "b"] },
            "l": { "type": "link", "props": { "label": "x", "href": "javascript:alert(1)" } },
            "b": { "type": "button", "props": { "label": "pay" }, "on": { "press": { "type": "billing.pay" } } }
        }
    });
    let r = surface::resolve(
        &doc,
        &json!({ "data": {} }),
        &json!({ "registry": { "stack": [1], "link": [1], "button": [1] }, "limits": { "depth": 8, "nodes": 100, "rows": 10, "work": 1000 } }),
    );
    assert!(r["tree"]["children"][0]["props"].get("href").is_none());
    assert!(r["tree"]["children"][1]["on"].get("press").is_none());
    let diags = r["diagnostics"].as_array().unwrap();
    assert!(diags.iter().any(|d| d["code"] == "unsafe_url"));
    assert!(diags.iter().any(|d| d["code"] == "action_not_allowed"));
}

#[test]
fn l6_resolve_handles_missing_data_and_limits_without_panicking() {
    let doc = json!({
        "schema": "agent-surfaces.surface.v1",
        "id": "s-malformed",
        "root": "r",
        "nodes": { "r": { "type": "stack" } }
    });
    let r = surface::resolve(&doc, &json!({}), &json!({ "registry": { "stack": [1] } }));
    assert!(r.is_object());
}
