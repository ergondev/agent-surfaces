//! JSON pointers and the canonical text that both languages compare.
use serde_json::{Map, Value};

pub type Obj = Map<String, Value>;
pub type Path = Vec<String>;

pub const MAX_POINTER_DEPTH: usize = 64;
pub const MAX_VALUE_DEPTH: usize = 64;

pub fn unsafe_name(s: &str) -> bool {
    matches!(s, "__proto__" | "constructor" | "prototype")
}
pub fn parse(p: &str) -> Option<Path> {
    if p.is_empty() {
        return Some(vec![]);
    }
    let parts: Vec<&str> = p.strip_prefix('/')?.split('/').collect();
    if parts.len() > MAX_POINTER_DEPTH {
        return None;
    }
    let out: Path = parts.into_iter().map(|s| s.replace("~1", "/").replace("~0", "~")).collect();
    if out.iter().any(|s| unsafe_name(s)) { None } else { Some(out) }
}
/// Parses an internal JSON pointer built by the resolver without enforcing the wire depth cap.
pub fn parse_internal(p: &str) -> Path {
    if p.is_empty() {
        return vec![];
    }
    p.strip_prefix('/').map(|rest| rest.split('/').map(|s| s.replace("~1", "/").replace("~0", "~")).collect()).unwrap_or_default()
}
pub fn exceeds_depth(value: &Value, max_depth: usize) -> bool {
    let mut stack: Vec<(&Value, usize)> = vec![(value, 0)];
    while let Some((node, depth)) = stack.pop() {
        match node {
            Value::Array(a) => {
                if depth >= max_depth {
                    return true;
                }
                for item in a {
                    if item.is_array() || item.is_object() {
                        stack.push((item, depth + 1));
                    }
                }
            }
            Value::Object(o) => {
                if depth >= max_depth {
                    return true;
                }
                for item in o.values() {
                    if item.is_array() || item.is_object() {
                        stack.push((item, depth + 1));
                    }
                }
            }
            _ => {}
        }
    }
    false
}
fn is_non_ascii_whitespace(c: char) -> bool {
    !c.is_ascii() && (c.is_whitespace() || matches!(c, '\u{0085}' | '\u{FEFF}'))
}

/// Mirrors TypeScript `isSafeSurfaceUrl`: uses the WHATWG `url` parser and allows only
/// `http:`, `https:`, and `mailto:` with no ASCII control characters, backslashes,
/// leading/trailing non-ASCII whitespace, authority whitespace, or malformed `mailto://`.
pub fn is_safe_surface_url(url: &str) -> bool {
    if url.bytes().any(|b| b <= 0x1f || b == 0x7f || b == b'\\') {
        return false;
    }
    let trimmed = url.trim_matches(' ');
    if trimmed.is_empty() {
        return false;
    }
    let (Some(first), Some(last)) = (trimmed.chars().next(), trimmed.chars().next_back()) else {
        return false;
    };
    if is_non_ascii_whitespace(first) || is_non_ascii_whitespace(last) {
        return false;
    }
    let Ok(parsed) = url::Url::parse(trimmed) else {
        return false;
    };
    match parsed.scheme() {
        "http" | "https" => {
            let Some(colon) = trimmed.find(':') else {
                return false;
            };
            let rest = &trimmed[colon + 1..];
            let Some(after_slashes) = rest.strip_prefix("//") else {
                return false;
            };
            let host_end = after_slashes.find(['/', '?', '#']).unwrap_or(after_slashes.len());
            let authority = &after_slashes[..host_end];
            if authority.is_empty()
                || authority.chars().any(|c| c.is_ascii_whitespace() || is_non_ascii_whitespace(c))
            {
                return false;
            }
            parsed.has_host() && parsed.host_str().is_some_and(|h| !h.is_empty())
        }
        "mailto" => {
            let Some(colon) = trimmed.find(':') else {
                return false;
            };
            let rest = &trimmed[colon + 1..];
            !rest.is_empty() && !rest.starts_with("//")
        }
        _ => false,
    }
}
pub fn index(s: &str, len: usize) -> Option<usize> {
    let ok = !s.is_empty() && s.len() <= 9 && s.bytes().all(|b| b.is_ascii_digit()) && (s.len() == 1 || !s.starts_with('0'));
    if !ok {
        return None;
    }
    s.parse().ok().filter(|n| *n < len)
}
pub fn get<'v>(doc: &'v Value, path: &[String]) -> Option<&'v Value> {
    path.iter().try_fold(doc, |cur, k| match cur {
        Value::Array(a) => a.get(index(k, a.len())?),
        Value::Object(o) => o.get(k),
        _ => None,
    })
}
pub fn get_mut<'v>(doc: &'v mut Value, path: &[String]) -> Option<&'v mut Value> {
    path.iter().try_fold(doc, |cur, k| match cur {
        Value::Array(a) => {
            let i = index(k, a.len())?;
            a.get_mut(i)
        }
        Value::Object(o) => o.get_mut(k),
        _ => None,
    })
}
pub fn add(doc: &mut Value, path: &[String], v: Value) {
    let Some((last, head)) = path.split_last() else {
        *doc = v;
        return;
    };
    match get_mut(doc, head) {
        Some(Value::Array(a)) => {
            let i = if last == "-" { Some(a.len()) } else { index(last, a.len() + 1) };
            if let Some(i) = i {
                a.insert(i, v);
            }
        }
        Some(Value::Object(o)) => {
            o.insert(last.clone(), v);
        }
        _ => {}
    }
}
/// Numbers as JavaScript writes them: 1.0 is 1, and 1e21 is 1e+21.
pub fn js_number(f: f64) -> String {
    if f == 0.0 {
        return "0".into();
    }
    let text = format!("{f:e}"); // the shortest digits, for example -1.25e-7
    let (mantissa, exp) = text.split_once('e').unwrap();
    let (sign, digits) = (if f < 0.0 { "-" } else { "" }, mantissa.trim_start_matches('-').replace('.', ""));
    let (n, k) = (exp.parse::<i32>().unwrap() + 1, digits.len() as i32);
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat(-n as usize))
    } else {
        let e = n - 1;
        format!("{}{}{}e{}{}", &digits[..1], if k > 1 { "." } else { "" }, &digits[1..], if e < 0 { '-' } else { '+' }, e.abs())
    };
    format!("{sign}{body}")
}
/// The keys in the order of JavaScript: by UTF-16 units. serde_json has them in the order of UTF-8, and that is the same for ASCII.
pub fn keys(o: &Obj) -> Vec<&String> {
    let mut k: Vec<&String> = o.keys().collect();
    if !k.iter().all(|s| s.is_ascii()) {
        k.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    }
    k
}
fn write(v: &Value, out: &mut String) {
    match v {
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write(x, out);
            }
            out.push(']');
        }
        Value::Object(o) => {
            out.push('{');
            for (i, k) in keys(o).into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).unwrap());
                out.push(':');
                write(&o[k], out);
            }
            out.push('}');
        }
        Value::Number(n) => out.push_str(&js_number(n.as_f64().unwrap())),
        _ => out.push_str(&v.to_string()),
    }
}
pub fn canonical(v: &Value) -> String {
    let mut s = String::new();
    write(v, &mut s);
    s
}

pub fn esc(s: &str) -> String {
    s.replace('~', "~0").replace('/', "~1")
}
pub fn ptr(p: &[String]) -> String {
    p.iter().map(|s| format!("/{}", esc(s))).collect()
}
