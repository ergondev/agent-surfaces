//! Verifies byte-for-byte canonical JSON parity against the shared test vectors.
use agent_surfaces_core::json::canonical;
use agent_surfaces_core::{core, surface};
use serde_json::{Value, json};
use std::path::PathBuf;

fn vectors_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../vectors")
}

fn run_case(c: &Value) -> Vec<(String, &'static str)> {
    let list = |k: &str| c[k].as_array().expect("array field").as_slice();
    let result = match c["kind"].as_str().expect("kind") {
        "reduce" => {
            let events: Vec<core::Event> =
                serde_json::from_value(c["events"].clone()).expect("events");
            let mut state = core::initial();
            let effects: Vec<core::Effect> = events
                .into_iter()
                .flat_map(|e| core::reduce(&mut state, e))
                .collect();
            return vec![
                (canonical(&core::view(&state)), "view"),
                (canonical(&json!(effects)), "effects"),
            ];
        }
        "resolve" => surface::resolve(&c["doc"], &c["view"], &c["options"]),
        "press" => surface::press(list("actions"), &c["event"], &c["surfaceId"], &c["page"]),
        "putback" => surface::put_back(&c["local"], list("back")),
        "sources" => surface::source_refs(&c["doc"], &c["local"], &c["limits"]),
        kind => panic!("unknown vector kind: {kind}"),
    };
    vec![(canonical(&result), "expect")]
}

fn assert_vector_file(name: &str) {
    let path = vectors_dir().join(name);
    let raw = std::fs::read_to_string(&path).expect("read vector file");
    let cases: Vec<Value> = serde_json::from_str(&raw).expect("parse vector json");
    assert!(!cases.is_empty(), "{name} should not be empty");

    let mut diffs = Vec::new();
    for c in &cases {
        let case_name = c["name"].as_str().unwrap_or("<unnamed>");
        for (got, field) in run_case(c) {
            let want = c[field].as_str().expect("expected canonical string");
            if got != want {
                diffs.push(format!("{case_name} ({field}):\n  got:  {got}\n  want: {want}"));
            }
        }
    }

    assert!(
        diffs.is_empty(),
        "{name}: {} diffs out of {} cases:\n{}",
        diffs.len(),
        cases.len(),
        diffs.join("\n")
    );
}

#[test]
fn core_vectors_match_canonical_output() {
    assert_vector_file("core.json");
}

#[test]
fn surface_vectors_match_canonical_output() {
    assert_vector_file("surface.json");
}
