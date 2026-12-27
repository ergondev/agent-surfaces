//! Rust contract validator for `agent-surfaces.status-view.v1`.
//! Mirrors `src/contracts/status-view.v1.ts` byte-for-byte against `vectors/status-view.json`.

use serde_json::Value;

use crate::json::{is_safe_surface_url, unsafe_name};

pub const STATUS_VIEW_SCHEMA_ID: &str = "agent-surfaces.status-view.v1";

pub const MAX_SECTIONS: usize = 32;
pub const MAX_METRICS: usize = 16;
pub const MAX_TABLE_COLUMNS: usize = 32;
pub const MAX_TABLE_ROWS: usize = 2000;
pub const MAX_TREE_DEPTH: usize = 16;
pub const MAX_TREE_NODES: usize = 2000;
pub const MAX_PROGRESS_ITEMS: usize = 500;
pub const MAX_PROGRESS_PARTS: usize = 16;
pub const MAX_CHART_SERIES: usize = 16;
pub const MAX_CHART_POINTS: usize = 256;
pub const MAX_BADGES_PER_NODE: usize = 16;
pub const MAX_QUERY_LIST_ITEMS: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusViewValidationError {
    pub path: String,
    pub code: String,
    pub message: String,
}

fn push_error(
    errors: &mut Vec<StatusViewValidationError>,
    path: impl Into<String>,
    code: &'static str,
    message: impl Into<String>,
) {
    errors.push(StatusViewValidationError {
        path: path.into(),
        code: code.to_string(),
        message: message.into(),
    });
}

const MAX_SAFE_INTEGER_U64: u64 = 9_007_199_254_740_991;
const MAX_SAFE_INTEGER_F64: f64 = 9_007_199_254_740_991.0;

fn is_parity_whitespace(c: char) -> bool {
    c.is_whitespace() || matches!(c, '\u{0085}' | '\u{FEFF}')
}

fn trim_parity_whitespace(s: &str) -> &str {
    s.trim_matches(is_parity_whitespace)
}

fn is_non_empty_str(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !trim_parity_whitespace(s).is_empty())
}

fn is_valid_tone(s: &str) -> bool {
    matches!(s, "neutral" | "info" | "progress" | "success" | "warning" | "danger")
}

fn is_valid_chart_type(s: &str) -> bool {
    matches!(s, "bar" | "stacked_bar" | "donut" | "line" | "sparkline")
}

fn is_finite_non_negative(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n.is_finite() && n >= 0.0)
}

fn is_finite_non_negative_int(v: &Value) -> bool {
    if let Some(u) = v.as_u64() {
        return u <= MAX_SAFE_INTEGER_U64;
    }
    if let Some(i) = v.as_i64() {
        return i >= 0 && (i as u64) <= MAX_SAFE_INTEGER_U64;
    }
    if let Some(f) = v.as_f64() {
        return f.is_finite() && f >= 0.0 && f <= MAX_SAFE_INTEGER_F64 && f.fract() == 0.0;
    }
    false
}

/// Validates that `url` is strictly `http:` or `https:` using the shared parity rules.
pub fn is_safe_status_view_http_url(url: &str) -> bool {
    if !is_safe_surface_url(url) {
        return false;
    }
    let lower = url.trim_start().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn validate_id(v: Option<&Value>, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    let Some(s) = v.and_then(is_non_empty_str) else {
        push_error(errors, path, "invalid_id", "Expected a non-empty string id");
        return;
    };
    if unsafe_name(trim_parity_whitespace(s)) {
        push_error(errors, path, "unsafe_key", format!("Unsafe key \"{s}\" is not allowed"));
    }
}

fn validate_tone(v: Option<&Value>, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    if let Some(val) = v {
        if !val.as_str().is_some_and(is_valid_tone) {
            push_error(errors, path, "invalid_tone", "Invalid tone");
        }
    }
}

fn validate_optional_str(v: Option<&Value>, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    if let Some(val) = v {
        if !val.is_string() {
            push_error(errors, path, "invalid_type", "Expected a string");
        }
    }
}

fn validate_optional_http_url(
    v: Option<&Value>,
    path: &str,
    errors: &mut Vec<StatusViewValidationError>,
) {
    if let Some(val) = v {
        if !val.as_str().is_some_and(is_safe_status_view_http_url) {
            push_error(errors, path, "invalid_url", "URL must be a valid http: or https: URL");
        }
    }
}

fn validate_progress(v: Option<&Value>, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    let Some(obj) = v.and_then(Value::as_object) else {
        push_error(errors, path, "invalid_type", "Expected a progress object");
        return;
    };
    if !obj.get("done").is_some_and(is_finite_non_negative) {
        push_error(errors, format!("{path}.done"), "invalid_number", "Expected a finite non-negative number");
    }
    if !obj.get("total").is_some_and(is_finite_non_negative) {
        push_error(errors, format!("{path}.total"), "invalid_number", "Expected a finite non-negative number");
    }
    if let Some(failed) = obj.get("failed") {
        if !is_finite_non_negative(failed) {
            push_error(errors, format!("{path}.failed"), "invalid_number", "Expected a finite non-negative number");
        }
    }
    validate_optional_str(obj.get("unit"), &format!("{path}.unit"), errors);
    if let Some(parts) = obj.get("parts") {
        let Some(arr) = parts.as_array() else {
            push_error(errors, format!("{path}.parts"), "invalid_type", "Expected an array of progress parts");
            return;
        };
        if arr.len() > MAX_PROGRESS_PARTS {
            push_error(
                errors,
                format!("{path}.parts"),
                "limit_exceeded",
                format!("Progress parts exceed limit of {MAX_PROGRESS_PARTS}"),
            );
        }
        for (idx, part) in arr.iter().enumerate() {
            let p_path = format!("{path}.parts[{idx}]");
            let Some(p_obj) = part.as_object() else {
                push_error(errors, p_path, "invalid_type", "Expected a progress part object");
                continue;
            };
            validate_id(p_obj.get("id"), &format!("{p_path}.id"), errors);
            if p_obj.get("label").and_then(is_non_empty_str).is_none() {
                push_error(errors, format!("{p_path}.label"), "invalid_string", "Expected a non-empty label");
            }
            if !p_obj.get("value").is_some_and(is_finite_non_negative) {
                push_error(errors, format!("{p_path}.value"), "invalid_number", "Expected a finite non-negative number");
            }
            validate_tone(p_obj.get("tone"), &format!("{p_path}.tone"), errors);
        }
    }
}

fn validate_badge(v: &Value, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    let Some(obj) = v.as_object() else {
        push_error(errors, path, "invalid_type", "Expected a badge object");
        return;
    };
    if obj.get("label").and_then(is_non_empty_str).is_none() {
        push_error(errors, format!("{path}.label"), "invalid_string", "Expected a non-empty badge label");
    }
    validate_tone(obj.get("tone"), &format!("{path}.tone"), errors);
}

fn validate_status(v: &Value, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    let Some(obj) = v.as_object() else {
        push_error(errors, path, "invalid_type", "Expected a status object");
        return;
    };
    if obj.get("value").and_then(is_non_empty_str).is_none() {
        push_error(errors, format!("{path}.value"), "invalid_string", "Expected a non-empty status value");
    }
    validate_optional_str(obj.get("label"), &format!("{path}.label"), errors);
    validate_tone(obj.get("tone"), &format!("{path}.tone"), errors);
}

fn validate_cell(v: &Value, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    match v {
        Value::Null | Value::Bool(_) | Value::String(_) => {}
        Value::Number(n) => {
            if !n.as_f64().is_some_and(f64::is_finite) {
                push_error(errors, path, "invalid_number", "Expected a finite number");
            }
        }
        Value::Object(obj) => match obj.get("kind").and_then(Value::as_str) {
            Some("badge") => {
                if obj.get("label").and_then(is_non_empty_str).is_none() {
                    push_error(errors, format!("{path}.label"), "invalid_string", "Expected a non-empty badge label");
                }
                validate_tone(obj.get("tone"), &format!("{path}.tone"), errors);
            }
            Some("status") => {
                if obj.get("value").and_then(is_non_empty_str).is_none() {
                    push_error(errors, format!("{path}.value"), "invalid_string", "Expected a non-empty status value");
                }
                validate_optional_str(obj.get("label"), &format!("{path}.label"), errors);
                validate_tone(obj.get("tone"), &format!("{path}.tone"), errors);
            }
            Some("progress") => {
                validate_progress(obj.get("progress"), &format!("{path}.progress"), errors);
            }
            Some("link") => {
                if obj.get("label").and_then(is_non_empty_str).is_none() {
                    push_error(errors, format!("{path}.label"), "invalid_string", "Expected a non-empty link label");
                }
                if !obj.get("href").and_then(Value::as_str).is_some_and(is_safe_status_view_http_url) {
                    push_error(errors, format!("{path}.href"), "invalid_url", "Link href must be a valid http: or https: URL");
                }
            }
            Some("time") => {
                if obj.get("at").and_then(is_non_empty_str).is_none() {
                    push_error(errors, format!("{path}.at"), "invalid_string", "Expected a non-empty ISO timestamp");
                }
                validate_optional_str(obj.get("label"), &format!("{path}.label"), errors);
            }
            _ => {
                push_error(errors, format!("{path}.kind"), "invalid_cell_kind", "Unsupported cell kind");
            }
        },
        _ => push_error(errors, path, "invalid_cell", "Unsupported cell value type"),
    }
}

fn validate_query(v: &Value, path: &str, errors: &mut Vec<StatusViewValidationError>) {
    let Some(obj) = v.as_object() else {
        push_error(errors, path, "invalid_type", "Expected a query object");
        return;
    };
    for field in ["projects", "issue_ids", "labels", "statuses"] {
        if let Some(list) = obj.get(field) {
            let Some(arr) = list.as_array() else {
                push_error(errors, format!("{path}.{field}"), "invalid_type", format!("Expected an array for {field}"));
                continue;
            };
            if arr.len() > MAX_QUERY_LIST_ITEMS {
                push_error(
                    errors,
                    format!("{path}.{field}"),
                    "limit_exceeded",
                    format!("{field} exceeds limit of {MAX_QUERY_LIST_ITEMS}"),
                );
            }
            for (idx, item) in arr.iter().enumerate() {
                if is_non_empty_str(item).is_none() {
                    push_error(errors, format!("{path}.{field}[{idx}]"), "invalid_string", "Expected a non-empty string");
                }
            }
        }
    }
    validate_optional_str(obj.get("text"), &format!("{path}.text"), errors);
    validate_optional_str(obj.get("generated_at"), &format!("{path}.generated_at"), errors);
    if let Some(inc) = obj.get("include_children") {
        if !inc.is_boolean() {
            push_error(errors, format!("{path}.include_children"), "invalid_type", "Expected a boolean");
        }
    }
    if let Some(tr) = obj.get("truncated") {
        if !tr.is_boolean() {
            push_error(errors, format!("{path}.truncated"), "invalid_type", "Expected a boolean");
        }
    }
    if let Some(tm) = obj.get("total_matching") {
        if !is_finite_non_negative_int(tm) {
            push_error(errors, format!("{path}.total_matching"), "invalid_number", "Expected a finite non-negative integer");
        }
    }
}

fn validate_table_section(
    obj: &serde_json::Map<String, Value>,
    path: &str,
    errors: &mut Vec<StatusViewValidationError>,
) {
    match obj.get("columns").and_then(Value::as_array) {
        None => push_error(errors, format!("{path}.columns"), "invalid_type", "Expected an array of columns"),
        Some(cols) => {
            if cols.len() > MAX_TABLE_COLUMNS {
                push_error(errors, format!("{path}.columns"), "limit_exceeded", "Table columns exceed limit");
            }
            for (idx, col) in cols.iter().enumerate() {
                let c_path = format!("{path}.columns[{idx}]");
                let Some(c_obj) = col.as_object() else {
                    push_error(errors, c_path, "invalid_type", "Expected a column object");
                    continue;
                };
                validate_id(c_obj.get("id"), &format!("{c_path}.id"), errors);
                if c_obj.get("label").and_then(is_non_empty_str).is_none() {
                    push_error(errors, format!("{c_path}.label"), "invalid_string", "Expected a non-empty column label");
                }
                if let Some(align) = c_obj.get("align") {
                    if !align.as_str().is_some_and(|a| matches!(a, "start" | "end")) {
                        push_error(errors, format!("{c_path}.align"), "invalid_align", "Column align must be start or end");
                    }
                }
                if let Some(s) = c_obj.get("sortable") {
                    if !s.is_boolean() {
                        push_error(errors, format!("{c_path}.sortable"), "invalid_type", "Expected a boolean");
                    }
                }
            }
        }
    }

    match obj.get("rows").and_then(Value::as_array) {
        None => push_error(errors, format!("{path}.rows"), "invalid_type", "Expected an array of rows"),
        Some(rows) => {
            if rows.len() > MAX_TABLE_ROWS {
                push_error(errors, format!("{path}.rows"), "limit_exceeded", "Table rows exceed limit");
            }
            for (idx, row) in rows.iter().enumerate() {
                let r_path = format!("{path}.rows[{idx}]");
                let Some(r_obj) = row.as_object() else {
                    push_error(errors, r_path, "invalid_type", "Expected a row object");
                    continue;
                };
                validate_id(r_obj.get("id"), &format!("{r_path}.id"), errors);
                validate_optional_http_url(r_obj.get("href"), &format!("{r_path}.href"), errors);
                validate_optional_str(r_obj.get("thread_link"), &format!("{r_path}.thread_link"), errors);
                validate_optional_str(r_obj.get("action_ref"), &format!("{r_path}.action_ref"), errors);
                validate_optional_http_url(r_obj.get("icon_url"), &format!("{r_path}.icon_url"), errors);
                validate_tone(r_obj.get("tone"), &format!("{r_path}.tone"), errors);
                match r_obj.get("cells").and_then(Value::as_object) {
                    None => push_error(errors, format!("{r_path}.cells"), "invalid_type", "Expected a cells record"),
                    Some(cells) => {
                        for (k, cell_val) in cells {
                            if unsafe_name(k) {
                                push_error(errors, format!("{r_path}.cells.{k}"), "unsafe_key", "Unsafe cell key");
                                continue;
                            }
                            validate_cell(cell_val, &format!("{r_path}.cells.{k}"), errors);
                        }
                    }
                }
            }
        }
    }

    if let Some(sort) = obj.get("sort") {
        let Some(s_obj) = sort.as_object() else {
            push_error(errors, format!("{path}.sort"), "invalid_type", "Expected a sort object");
            return;
        };
        validate_id(s_obj.get("column"), &format!("{path}.sort.column"), errors);
        if !s_obj.get("direction").and_then(Value::as_str).is_some_and(|d| matches!(d, "asc" | "desc")) {
            push_error(errors, format!("{path}.sort.direction"), "invalid_direction", "Sort direction must be asc or desc");
        }
    }
    validate_optional_str(obj.get("empty_label"), &format!("{path}.empty_label"), errors);
}

fn validate_tree_nodes(
    v: Option<&Value>,
    path: &str,
    depth: usize,
    count: &mut usize,
    errors: &mut Vec<StatusViewValidationError>,
) {
    let Some(arr) = v.and_then(Value::as_array) else {
        push_error(errors, path, "invalid_type", "Expected an array of tree nodes");
        return;
    };
    if depth > MAX_TREE_DEPTH {
        push_error(errors, path, "limit_exceeded", "Tree depth exceeds limit");
        return;
    }
    for (idx, node) in arr.iter().enumerate() {
        *count += 1;
        if *count > MAX_TREE_NODES {
            push_error(errors, format!("{path}[{idx}]"), "limit_exceeded", "Tree nodes exceed limit");
            return;
        }
        let n_path = format!("{path}[{idx}]");
        let Some(n_obj) = node.as_object() else {
            push_error(errors, n_path, "invalid_type", "Expected a tree node object");
            continue;
        };
        validate_id(n_obj.get("id"), &format!("{n_path}.id"), errors);
        if n_obj.get("label").and_then(is_non_empty_str).is_none() {
            push_error(errors, format!("{n_path}.label"), "invalid_string", "Expected a non-empty node label");
        }
        validate_optional_str(n_obj.get("ref"), &format!("{n_path}.ref"), errors);
        validate_optional_str(n_obj.get("subtitle"), &format!("{n_path}.subtitle"), errors);
        validate_optional_http_url(n_obj.get("href"), &format!("{n_path}.href"), errors);
        validate_optional_str(n_obj.get("thread_link"), &format!("{n_path}.thread_link"), errors);
        validate_optional_str(n_obj.get("action_ref"), &format!("{n_path}.action_ref"), errors);
        validate_optional_http_url(n_obj.get("icon_url"), &format!("{n_path}.icon_url"), errors);
        if let Some(status) = n_obj.get("status") {
            validate_status(status, &format!("{n_path}.status"), errors);
        }
        if let Some(prio) = n_obj.get("priority") {
            match prio {
                Value::String(_) => {}
                Value::Number(n) if n.as_f64().is_some_and(f64::is_finite) => {}
                _ => push_error(errors, format!("{n_path}.priority"), "invalid_type", "Expected a string or finite number"),
            }
        }
        if let Some(badges) = n_obj.get("badges") {
            match badges.as_array() {
                None => push_error(errors, format!("{n_path}.badges"), "invalid_type", "Expected an array of badges"),
                Some(b_arr) => {
                    if b_arr.len() > MAX_BADGES_PER_NODE {
                        push_error(errors, format!("{n_path}.badges"), "limit_exceeded", "Node badges exceed limit");
                    }
                    for (b_idx, b) in b_arr.iter().enumerate() {
                        validate_badge(b, &format!("{n_path}.badges[{b_idx}]"), errors);
                    }
                }
            }
        }
        if let Some(prog) = n_obj.get("progress") {
            validate_progress(Some(prog), &format!("{n_path}.progress"), errors);
        }
        validate_optional_str(n_obj.get("meta"), &format!("{n_path}.meta"), errors);
        if let Some(exp) = n_obj.get("expanded") {
            if !exp.is_boolean() {
                push_error(errors, format!("{n_path}.expanded"), "invalid_type", "Expected a boolean");
            }
        }
        if let Some(children) = n_obj.get("children") {
            validate_tree_nodes(Some(children), &format!("{n_path}.children"), depth + 1, count, errors);
        }
    }
}

fn validate_progress_section(
    obj: &serde_json::Map<String, Value>,
    path: &str,
    errors: &mut Vec<StatusViewValidationError>,
) {
    match obj.get("items").and_then(Value::as_array) {
        None => push_error(errors, format!("{path}.items"), "invalid_type", "Expected an array of progress items"),
        Some(items) => {
            if items.len() > MAX_PROGRESS_ITEMS {
                push_error(errors, format!("{path}.items"), "limit_exceeded", "Progress items exceed limit");
            }
            for (idx, item) in items.iter().enumerate() {
                let i_path = format!("{path}.items[{idx}]");
                let Some(i_obj) = item.as_object() else {
                    push_error(errors, i_path, "invalid_type", "Expected a progress item object");
                    continue;
                };
                validate_id(i_obj.get("id"), &format!("{i_path}.id"), errors);
                if i_obj.get("label").and_then(is_non_empty_str).is_none() {
                    push_error(errors, format!("{i_path}.label"), "invalid_string", "Expected a non-empty label");
                }
                validate_optional_str(i_obj.get("subtitle"), &format!("{i_path}.subtitle"), errors);
                validate_optional_http_url(i_obj.get("href"), &format!("{i_path}.href"), errors);
                validate_optional_str(i_obj.get("action_ref"), &format!("{i_path}.action_ref"), errors);
                validate_tone(i_obj.get("tone"), &format!("{i_path}.tone"), errors);
                validate_progress(i_obj.get("progress"), &format!("{i_path}.progress"), errors);
            }
        }
    }
    validate_optional_str(obj.get("empty_label"), &format!("{path}.empty_label"), errors);
}

fn validate_chart_section(
    obj: &serde_json::Map<String, Value>,
    path: &str,
    errors: &mut Vec<StatusViewValidationError>,
) {
    if !obj.get("chart_type").and_then(Value::as_str).is_some_and(is_valid_chart_type) {
        push_error(errors, format!("{path}.chart_type"), "invalid_chart_type", "Invalid chart_type");
    }
    validate_optional_str(obj.get("unit"), &format!("{path}.unit"), errors);
    match obj.get("series").and_then(Value::as_array) {
        None => push_error(errors, format!("{path}.series"), "invalid_type", "Expected an array of chart series"),
        Some(series) => {
            if series.len() > MAX_CHART_SERIES {
                push_error(errors, format!("{path}.series"), "limit_exceeded", "Chart series exceed limit");
            }
            for (s_idx, s) in series.iter().enumerate() {
                let s_path = format!("{path}.series[{s_idx}]");
                let Some(s_obj) = s.as_object() else {
                    push_error(errors, s_path, "invalid_type", "Expected a series object");
                    continue;
                };
                validate_id(s_obj.get("id"), &format!("{s_path}.id"), errors);
                if s_obj.get("label").and_then(is_non_empty_str).is_none() {
                    push_error(errors, format!("{s_path}.label"), "invalid_string", "Expected a non-empty series label");
                }
                validate_tone(s_obj.get("tone"), &format!("{s_path}.tone"), errors);
                match s_obj.get("points").and_then(Value::as_array) {
                    None => push_error(errors, format!("{s_path}.points"), "invalid_type", "Expected an array of chart points"),
                    Some(points) => {
                        if points.len() > MAX_CHART_POINTS {
                            push_error(errors, format!("{s_path}.points"), "limit_exceeded", "Chart points exceed limit");
                        }
                        for (p_idx, pt) in points.iter().enumerate() {
                            let p_path = format!("{s_path}.points[{p_idx}]");
                            let Some(p_obj) = pt.as_object() else {
                                push_error(errors, p_path, "invalid_type", "Expected a chart point object");
                                continue;
                            };
                            if let Some(pid) = p_obj.get("id") {
                                validate_id(Some(pid), &format!("{p_path}.id"), errors);
                            }
                            if p_obj.get("label").and_then(is_non_empty_str).is_none() {
                                push_error(errors, format!("{p_path}.label"), "invalid_string", "Expected a non-empty point label");
                            }
                            if !p_obj.get("value").is_some_and(is_finite_non_negative) {
                                push_error(errors, format!("{p_path}.value"), "invalid_number", "Expected a finite non-negative number");
                            }
                            validate_tone(p_obj.get("tone"), &format!("{p_path}.tone"), errors);
                            validate_optional_http_url(p_obj.get("href"), &format!("{p_path}.href"), errors);
                        }
                    }
                }
            }
        }
    }
    validate_optional_str(obj.get("empty_label"), &format!("{path}.empty_label"), errors);
}

/// Validates a JSON value against `agent-surfaces.status-view.v1`.
pub fn validate_status_view_spec_v1(input: &Value) -> Result<(), Vec<StatusViewValidationError>> {
    let mut errors = Vec::new();
    let Some(obj) = input.as_object() else {
        push_error(&mut errors, "$", "invalid_type", "StatusViewSpecV1 must be an object");
        return Err(errors);
    };

    if obj.get("schema").and_then(Value::as_str) != Some(STATUS_VIEW_SCHEMA_ID) {
        push_error(&mut errors, "$.schema", "invalid_schema", "Expected agent-surfaces.status-view.v1");
    }
    validate_id(obj.get("surface_id"), "$.surface_id", &mut errors);
    if obj.get("title").and_then(is_non_empty_str).is_none() {
        push_error(&mut errors, "$.title", "invalid_string", "Expected a non-empty title");
    }
    validate_optional_str(obj.get("subtitle"), "$.subtitle", &mut errors);
    validate_optional_str(obj.get("summary"), "$.summary", &mut errors);

    if let Some(query) = obj.get("query") {
        validate_query(query, "$.query", &mut errors);
    }

    if let Some(metrics) = obj.get("metrics") {
        match metrics.as_array() {
            None => push_error(&mut errors, "$.metrics", "invalid_type", "Expected an array of metrics"),
            Some(arr) => {
                if arr.len() > MAX_METRICS {
                    push_error(&mut errors, "$.metrics", "limit_exceeded", "Metrics exceed limit");
                }
                for (idx, m) in arr.iter().enumerate() {
                    let m_path = format!("$.metrics[{idx}]");
                    let Some(m_obj) = m.as_object() else {
                        push_error(&mut errors, m_path, "invalid_type", "Expected a metric object");
                        continue;
                    };
                    validate_id(m_obj.get("id"), &format!("{m_path}.id"), &mut errors);
                    if m_obj.get("label").and_then(is_non_empty_str).is_none() {
                        push_error(&mut errors, format!("{m_path}.label"), "invalid_string", "Expected a non-empty metric label");
                    }
                    match m_obj.get("value") {
                        Some(Value::String(_)) => {}
                        Some(Value::Number(n)) if n.as_f64().is_some_and(f64::is_finite) => {}
                        _ => push_error(&mut errors, format!("{m_path}.value"), "invalid_type", "Expected a string or finite number"),
                    }
                    validate_optional_str(m_obj.get("unit"), &format!("{m_path}.unit"), &mut errors);
                    validate_tone(m_obj.get("tone"), &format!("{m_path}.tone"), &mut errors);
                    validate_optional_str(m_obj.get("delta"), &format!("{m_path}.delta"), &mut errors);
                }
            }
        }
    }

    match obj.get("sections").and_then(Value::as_array) {
        None => push_error(&mut errors, "$.sections", "invalid_type", "Expected an array of sections"),
        Some(sections) => {
            if sections.len() > MAX_SECTIONS {
                push_error(&mut errors, "$.sections", "limit_exceeded", "Sections exceed limit");
            }
            for (idx, section) in sections.iter().enumerate() {
                let s_path = format!("$.sections[{idx}]");
                let Some(s_obj) = section.as_object() else {
                    push_error(&mut errors, s_path, "invalid_type", "Expected a section object");
                    continue;
                };
                validate_id(s_obj.get("id"), &format!("{s_path}.id"), &mut errors);
                validate_optional_str(s_obj.get("title"), &format!("{s_path}.title"), &mut errors);
                validate_optional_str(s_obj.get("description"), &format!("{s_path}.description"), &mut errors);
                match s_obj.get("kind").and_then(Value::as_str) {
                    Some("table") => validate_table_section(s_obj, &s_path, &mut errors),
                    Some("tree") => {
                        let mut count = 0usize;
                        validate_tree_nodes(s_obj.get("nodes"), &format!("{s_path}.nodes"), 1, &mut count, &mut errors);
                        validate_optional_str(s_obj.get("empty_label"), &format!("{s_path}.empty_label"), &mut errors);
                    }
                    Some("progress") => validate_progress_section(s_obj, &s_path, &mut errors),
                    Some("chart") => validate_chart_section(s_obj, &s_path, &mut errors),
                    _ => push_error(&mut errors, format!("{s_path}.kind"), "invalid_section_kind", "Unsupported section kind"),
                }
            }
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}
