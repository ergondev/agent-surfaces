use agent_surfaces_core::message_delivery::{
    DeliveryStateV1, MESSAGE_DELIVERY_CONTRACT_VERSION_V1, MESSAGE_DELIVERY_SCHEMA_VERSION_V1, is_allowed_delivery_transition_v1,
    validate_delivery_transition_event_v1, validate_message_delivery_envelope_v1,
};
use serde_json::Value;

#[test]
fn message_delivery_parity_vectors() {
    let raw = include_str!("../../../vectors/message-delivery.json");
    let doc: Value = serde_json::from_str(raw).expect("valid vectors json");
    assert_eq!(doc["schemaVersion"].as_str(), Some(MESSAGE_DELIVERY_SCHEMA_VERSION_V1));
    assert_eq!(doc["contractVersion"].as_str(), Some(MESSAGE_DELIVERY_CONTRACT_VERSION_V1));

    let envelopes = doc["envelopes"].as_array().expect("envelopes array");
    assert!(!envelopes.is_empty());
    for case in envelopes {
        let name = case["name"].as_str().expect("envelope case name");
        let expect_ok = case["expect_ok"].as_bool().expect("expect_ok bool");
        let res = validate_message_delivery_envelope_v1(&case["input"]);
        assert_eq!(res.is_ok(), expect_ok, "message-delivery envelope vector '{name}' mismatch: result={res:?}");
    }

    let events = doc["events"].as_array().expect("events array");
    assert!(!events.is_empty());
    for case in events {
        let name = case["name"].as_str().expect("event case name");
        let expect_ok = case["expect_ok"].as_bool().expect("expect_ok bool");
        let res = validate_delivery_transition_event_v1(&case["input"]);
        assert_eq!(res.is_ok(), expect_ok, "message-delivery event vector '{name}' mismatch: result={res:?}");
    }
}

#[test]
fn message_delivery_transition_matrix() {
    let all =
        [DeliveryStateV1::Sending, DeliveryStateV1::Queued, DeliveryStateV1::Steering, DeliveryStateV1::Committed, DeliveryStateV1::Failed];

    let mut from_list: Vec<Option<DeliveryStateV1>> = vec![None];
    from_list.extend(all.iter().copied().map(Some));

    for from in from_list {
        let expected: &[DeliveryStateV1] = match from {
            None => &[DeliveryStateV1::Sending],
            Some(DeliveryStateV1::Sending) => {
                &[DeliveryStateV1::Queued, DeliveryStateV1::Steering, DeliveryStateV1::Committed, DeliveryStateV1::Failed]
            }
            Some(DeliveryStateV1::Queued) => &[DeliveryStateV1::Steering, DeliveryStateV1::Committed, DeliveryStateV1::Failed],
            Some(DeliveryStateV1::Steering) => &[DeliveryStateV1::Committed, DeliveryStateV1::Queued],
            Some(DeliveryStateV1::Failed) => &[DeliveryStateV1::Sending],
            Some(DeliveryStateV1::Committed) => &[],
        };
        for to in all {
            assert_eq!(is_allowed_delivery_transition_v1(from, to), expected.contains(&to), "{from:?} -> {to:?}");
        }
    }
}
