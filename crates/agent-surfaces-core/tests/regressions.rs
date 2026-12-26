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
    let fx = core::reduce(&mut state, core::Event::Local { ops: vec![core::Op::Add { path: "/x".into(), value: deep }] });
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

fn nest(depth: usize, mut leaf: serde_json::Value) -> serde_json::Value {
    for _ in 0..depth {
        leaf = json!({ "a": leaf });
    }
    leaf
}

#[test]
fn r2_h1_internal_pointers_at_depths_63_64_65_do_not_panic() {
    let opts = |templates| {
        json!({
            "registry": { "button": [1], "text": [1], "card": [1] },
            "actions": ["pay"],
            "limits": { "depth": 32, "nodes": 2000, "rows": 100, "work": 200000 },
            "templates": templates
        })
    };
    let doc = |node| {
        json!({
            "schema": "agent-surfaces.surface.v1",
            "id": "s",
            "root": "r",
            "sources": { "i": { "source": "i" } },
            "nodes": { "r": node }
        })
    };

    for depth in [63, 64, 65] {
        let r1 = surface::resolve(
            &doc(json!({ "type": "text", "props": nest(depth, json!({ "$bind": "/i/x" })) })),
            &json!({ "data": { "i": { "x": 1 } }, "pending": [{ "target": "i", "paths": ["/x"], "status": "queued" }] }),
            &opts(json!({})),
        );
        assert!(r1["complete"].is_boolean());

        let r2 = surface::resolve(
            &doc(json!({ "type": "card", "props": nest(depth, json!({ "$msg": "m" })) })),
            &json!({ "data": {} }),
            &opts(json!({ "card@1": { "roots": { "card": "b" }, "nodes": { "b": { "type": "text" } } } })),
        );
        assert!(r2["complete"].is_boolean());

        let r3 = surface::resolve(
            &doc(json!({ "type": "button", "on": { "press": { "type": "pay", "payload": nest(depth, json!({ "$event": "/value" })) } } })),
            &json!({ "data": {} }),
            &opts(json!({})),
        );
        let p3 = surface::press(
            r3["tree"]["on"]["press"].as_array().unwrap(),
            &json!({ "value": 1, "actionId": "a", "time": "" }),
            &json!("s"),
            &json!({}),
        );
        assert_eq!(p3["events"].as_array().unwrap().len(), 1);

        let r4 = surface::resolve(
            &doc(json!({ "type": "card", "on": { "go": { "type": "pay", "payload": nest(depth, json!({ "$event": "/value" })) } } })),
            &json!({ "data": {} }),
            &opts(
                json!({ "card@1": { "roots": { "card": "b" }, "nodes": { "b": { "type": "button", "on": { "press": { "emit": "go", "value": 1 } } } } } }),
            ),
        );
        assert!(r4["complete"].is_boolean());

        let r5 = surface::resolve(
            &doc(json!({ "type": "card" })),
            &json!({ "data": {} }),
            &opts(
                json!({ "card@1": { "roots": { "card": "b" }, "nodes": { "b": { "type": "button", "on": { "press": { "set": { format!("/state{}", "/a".repeat(depth - 1)): 1 } } } } } } }),
            ),
        );
        if let Some(on) = r5["tree"]["body"]["on"]["press"].as_array() {
            let p5 = surface::press(on, &json!({ "value": 1, "actionId": "a", "time": "" }), &json!("s"), &json!({ "local": {} }));
            assert_eq!(p5["events"].as_array().unwrap().len(), 1);
        }

        let r6 = surface::resolve(
            &doc(json!({ "type": "button", "on": { "press": { "type": "pay", "payload": { "a": { "$event": "/value" } } } } })),
            &json!({ "data": {} }),
            &opts(json!({})),
        );
        let p6 = surface::press(
            r6["tree"]["on"]["press"].as_array().unwrap(),
            &json!({ "value": nest(depth, json!(1)), "actionId": "a", "time": "" }),
            &json!("s"),
            &json!({}),
        );
        assert_eq!(p6["events"].as_array().unwrap().len(), 1);
    }
}

#[test]
fn r2_m1_rejects_over_deep_snapshot_fatally_without_resubscribe_loop() {
    let mut state = core::initial();
    let ev = |v| serde_json::from_value::<core::Event>(v).unwrap();
    core::reduce(&mut state, ev(json!({ "kind": "open", "sources": { "i": { "source": "i" } } })));
    let fx = core::reduce(
        &mut state,
        ev(json!({
            "kind": "frame",
            "alias": "i",
            "sub": 1,
            "frame": { "type": "snapshot", "epoch": "e", "seq": 1, "value": { "n": 0, "d": nest(70, json!(1)) } }
        })),
    );
    assert!(fx.is_empty());
    let view = core::view(&state);
    assert_eq!(view["links"]["i"]["done"], true);
    assert_eq!(view["links"]["i"]["error"]["code"], "INVALID_FRAME");
}

#[test]
fn r2_m4_accepts_null_cancel_on_mutation() {
    let ev: core::Event = serde_json::from_value(json!({
        "kind": "mutate",
        "mutation": { "surfaceId": "s", "type": "t", "actionId": "a1", "target": "i", "cancel": null }
    }))
    .expect("cancel: null should deserialize as empty vec");
    let mut state = core::initial();
    core::reduce(&mut state, ev);
}

#[test]
fn r2_ld_rejects_msg_href_with_unsafe_scheme() {
    let doc = json!({
        "schema": "agent-surfaces.surface.v1",
        "id": "s",
        "root": "l",
        "nodes": { "l": { "type": "link", "props": { "href": { "$msg": "javascript:alert(1)" } } } }
    });
    let r = surface::resolve(
        &doc,
        &json!({ "data": {} }),
        &json!({ "registry": { "link": [1] }, "limits": { "depth": 8, "nodes": 100, "rows": 10, "work": 1000 } }),
    );
    assert!(r["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "unsafe_url"));
    assert!(r["tree"]["props"].get("href").is_none());
}

#[test]
fn pr12_sec_m1_charges_table_rows_times_columns_against_work_budget() {
    let make_doc = |n: usize| {
        json!({
            "schema": "agent-surfaces.surface.v1",
            "id": "s",
            "root": "t",
            "nodes": {
                "t": {
                    "type": "table",
                    "props": {
                        "columns": vec![json!({}); n],
                        "rows": vec![json!({}); n]
                    }
                }
            }
        })
    };
    let limits = json!({ "registry": { "table": [1] }, "limits": { "depth": 8, "nodes": 100, "rows": 1000, "work": 1000 } });

    let blocked = surface::resolve(&make_doc(40), &json!({ "data": {} }), &limits);
    assert_eq!(blocked["complete"], false);
    assert!(blocked["tree"].is_null());
    assert!(blocked["diagnostics"].as_array().unwrap().iter().any(|d| d["code"] == "limit"));

    let allowed = surface::resolve(&make_doc(5), &json!({ "data": {} }), &limits);
    assert_eq!(allowed["complete"], true);
    assert!(allowed["tree"].is_object());
}

#[test]
fn mo_yy5ux5_rejects_http_urls_without_authority_and_host() {
    for bad in [
        "https:/settings/delete",
        "https:/settings/delete?confirm=1",
        "https:settings",
        "https:settings/delete",
        "http:/x",
        "HTTPS:/x",
        "https:///path",
        "http://",
        "https://",
        "https://?q=1",
        "https://#frag",
        "https://   /path",
        "https://ex ample.com/ok",
        "https://user@",
        "https://:8080/path",
        "https:",
        "http:",
        "mailto:",
    ] {
        assert!(!is_safe_surface_url(bad), "expected false for {bad:?}");
    }
    for ok in [
        "https://example.com/ok",
        "http://example.com/ok",
        "https://example.com:8443/path?a=1#b",
        "https://[::1]/ok",
        "mailto:team@example.org",
    ] {
        assert!(is_safe_surface_url(ok), "expected true for {ok:?}");
    }
}

#[test]
fn mo_lwaicn_passes_url_safety_vectors() {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../vectors/url-safety.json");
    let raw = std::fs::read_to_string(path).expect("read vectors/url-safety.json");
    let vectors: Vec<serde_json::Value> = serde_json::from_str(&raw).expect("parse url-safety.json");
    assert!(!vectors.is_empty());
    for vec in vectors {
        let name = vec["name"].as_str().unwrap();
        let url = vec["url"].as_str().unwrap();
        let expected = vec["safe"].as_bool().unwrap();
        assert_eq!(
            is_safe_surface_url(url),
            expected,
            "vector {name} failed for {url:?}"
        );
    }
}
