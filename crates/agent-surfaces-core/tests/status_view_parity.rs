use agent_surfaces_core::status_view::validate_status_view_spec_v1;
use serde_json::Value;

#[test]
fn status_view_parity_vectors() {
    let raw = include_str!("../../../vectors/status-view.json");
    let doc: Value = serde_json::from_str(raw).expect("valid vectors json");
    let cases = doc["cases"].as_array().expect("cases array");
    assert!(!cases.is_empty());

    for case in cases {
        let name = case["name"].as_str().expect("case name");
        let expect_ok = case["expect_ok"].as_bool().expect("expect_ok bool");
        let res = validate_status_view_spec_v1(&case["input"]);
        assert_eq!(
            res.is_ok(),
            expect_ok,
            "status-view vector '{name}' mismatch: result={res:?}"
        );
    }
}
