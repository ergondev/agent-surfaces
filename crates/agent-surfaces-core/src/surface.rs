//! Deterministic surface resolver for `agent-surfaces`: `resolve`, `source_refs`, `press`, and `put_back`.
use crate::json::*;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

const FORMS: [(&str, &[&str]); 8] = [
    ("$bind", &["else"]),
    ("$count", &["filled"]),
    ("$keys", &[]),
    ("$map", &["of", "else"]),
    ("$is", &[]),
    ("$msg", &["args"]),
    ("$event", &[]),
    ("$literal", &[]),
];
const NODE: [&str; 12] =
    ["type", "v", "props", "name", "description", "density", "announce", "first", "children", "when", "on", "fallback"];
/// These events come while a person types, looks or closes something. They never send anything to the host.
fn quiet_event(kind: &str, event: &str) -> bool {
    matches!(
        (kind, event),
        ("field", "change" | "cancel")
            | ("editable_text", "change" | "cancel" | "reset" | "modeChange")
            | ("slider" | "disclosure" | "tabs", "change")
            | ("overlay", "close")
            | ("group" | "list", "cancel")
            | ("text" | "markdown", "select")
    )
}
fn units(s: &str) -> u64 {
    if s.is_ascii() { s.len() as u64 } else { s.encode_utf16().count() as u64 }
}
/// An id inside a key. The signs that a key uses for its own parts are written as a code.
fn part(id: &str) -> String {
    id.chars().map(|c| if matches!(c, '%' | '/' | ':' | '#' | '[' | ']') { format!("%{:x}", c as u32) } else { c.to_string() }).collect()
}
fn alias_ok(a: &str) -> bool {
    a != "local" && a != "links" && !a.starts_with('@') && !unsafe_name(a)
}
fn starts(p: &[String], head: &[String]) -> bool {
    p.len() >= head.len() && p[..head.len()] == *head
}
fn only(o: &Value, names: &[&str]) -> bool {
    o.as_object().is_none_or(|o| o.keys().all(|k| names.contains(&k.as_str())))
}
fn text<'v>(v: &'v Value, k: &str) -> Option<&'v str> {
    v.get(k).and_then(Value::as_str)
}
fn list<'v>(v: &'v Value, k: &str) -> &'v [Value] {
    v.get(k).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}
fn is_true(v: Option<&Value>) -> bool {
    v == Some(&Value::Bool(true))
}
fn is_host(a: &Value) -> bool {
    a.get("type").is_some()
}
fn has_unsafe_url_scheme(s: &str) -> bool {
    let cleaned: String = s.chars().filter(|c| !matches!(*c, '\x00'..='\x20' | '\x7f')).collect();
    let Some((scheme, _)) = cleaned.split_once(':') else { return false };
    if scheme.is_empty() {
        return false;
    }
    let mut chars = scheme.chars();
    let valid_first = chars.next().is_some_and(|c| c.is_ascii_alphabetic());
    let valid_rest = chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    if !valid_first || !valid_rest {
        return false;
    }
    !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https" | "mailto")
}
fn put(doc: &mut Value, at: &str, v: Value) {
    if let Some(slot) = get_mut(doc, &parse_internal(at)) {
        *slot = v;
    }
}
/// False, 0, an empty text, and a list or an object with nothing filled in it are not filled.
fn filled(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => a.iter().any(filled),
        Value::Object(o) => o.values().any(filled),
    }
}
/// A whole number that JavaScript holds exactly, as a text.
fn whole(v: &Value) -> Option<String> {
    v.as_f64().filter(|f| f.fract() == 0.0 && f.abs() <= 9007199254740991.0).map(js_number)
}
struct Row<'v> {
    id: String,
    at: Path,
    value: &'v Value,
}
/// The rows of a list: `{ order, byId }`, or an array with a key field. None: not a list.
fn rows_of<'v>(x: Option<&'v Value>, key: &str) -> Option<Vec<Row<'v>>> {
    let x = x?;
    if let Value::Array(a) = x {
        return Some(
            a.iter()
                .enumerate()
                .map(|(i, value)| {
                    let k = value.as_object().and_then(|o| o.get(key));
                    Row {
                        id: k.and_then(|k| k.as_str().map(String::from).or_else(|| whole(k))).unwrap_or_else(|| format!("#{i}")),
                        at: vec![i.to_string()],
                        value,
                    }
                })
                .collect(),
        );
    }
    let order = x.as_object()?.get("order")?.as_array()?;
    Some(
        order
            .iter()
            .filter_map(Value::as_str)
            .filter_map(|k| {
                let at: Path = vec!["byId".into(), k.into()];
                get(x, &at).map(|value| Row { id: k.into(), at, value })
            })
            .collect(),
    )
}

#[derive(Default)]
struct Scope {
    path: Path,
    key: Option<String>,
    up: Option<Rc<Scope>>,
}
#[derive(Clone)]
struct Mark {
    at: Path,
    write: &'static str,
}
#[derive(Clone)]
struct Hole {
    at: String,
    from: String,
}
struct Text {
    at: String,
    key: String,
    args: Value,
}
#[derive(Default)]
struct Out {
    holes: Option<Vec<Hole>>,
    texts: Option<Vec<Text>>,
    origins: Option<Vec<(Path, Path)>>,
}
#[derive(Default)]
struct Env<'a> {
    nodes: Option<&'a Obj>,
    data: Rc<Value>,
    prefix: String,
    state: Option<String>,
    on: BTreeMap<String, Vec<Value>>,
    blocked: Vec<String>,
    texts: Vec<(Path, String, Value)>,
    writes: Vec<Mark>,
    slot: Option<(Vec<Value>, bool)>,
}
struct Resolver<'a> {
    sources: Option<&'a Obj>,
    view: &'a Value,
    o: &'a Value,
    page: Rc<Value>,
    env: Env<'a>,
    count: u64,
    steps: u64,
    spare: f64,
    work: f64,
    nodes: f64,
    depth: f64, // the limits are JavaScript numbers
    complete: bool,
    cut: bool,
    strange: bool,
    diag: Vec<Value>,
    said: HashSet<String>,
    used: HashSet<String>,
}

fn close(mut a: Value, holes: &[Hole]) -> Value {
    let o = a.as_object_mut().expect("action");
    o.remove("holes");
    if !holes.is_empty() {
        o.insert("holes".into(), holes.iter().map(|h| json!({ "at": h.at, "from": h.from })).collect());
    }
    a
}
fn holes_of(a: &Value) -> Vec<Hole> {
    list(a, "holes").iter().map(|h| Hole { at: text(h, "at").unwrap().into(), from: text(h, "from").unwrap().into() }).collect()
}
fn under(h: &Hole, at: &str) -> bool {
    h.at.strip_prefix(at).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}
/// A place that stays the same when another person adds a row: names and ids only, never a position. `-` can end an `add`.
fn safe(p: &[Value], page: &Value, add: bool) -> bool {
    let mut head: Path = vec![];
    for (i, s) in p.iter().enumerate() {
        let Some(s) = s.as_str().filter(|s| !s.is_empty() && !unsafe_name(s)) else { return false };
        if i > 0 && !(add && i == p.len() - 1 && s == "-") && get(page, &head).is_some_and(Value::is_array) {
            return false;
        }
        head.push(s.into());
    }
    true
}
fn names(p: &[Value]) -> Path {
    p.iter().map(|s| s.as_str().unwrap().into()).collect()
}
/// The checks on places and revisions. They run as soon as the press has nothing more to fill: in `resolve`, or in `press`.
fn finish(mut x: Value, page: &Value) -> (Option<Value>, Option<&'static str>) {
    let holes = holes_of(&x);
    let open = |at: &str| holes.iter().any(|h| under(h, at));
    if let Some(e) = x.get("expect").filter(|_| !open("/expect")) {
        let p = list(e, "path").to_vec();
        let rev = if !safe(&p, page, false) {
            None
        } else if e.get("look").is_some() {
            get(page, &names(&p)).cloned()
        } else {
            e.get("revision").cloned()
        };
        let Some(rev) = rev.filter(|r| r.as_str().is_some_and(|r| !r.is_empty())) else { return (None, Some("no_revision")) };
        x["expect"] = json!({ "path": p, "revision": rev });
    }
    if list(&x, "optimistic")
        .iter()
        .enumerate()
        .any(|(i, op)| !open(&format!("/optimistic/{i}/path")) && !safe(list(op, "path"), page, text(op, "op") == Some("add")))
    {
        x.as_object_mut().unwrap().remove("optimistic"); // the action still goes out, but nothing changes early
        let rest: Vec<Hole> = holes.into_iter().filter(|h| !under(h, "/optimistic")).collect();
        return (Some(close(x, &rest)), Some("unsafe_optimistic_path"));
    }
    (Some(x), None)
}
/// Put the value of an inner event into an action of the surface. The result has only places that the first event fills.
fn compose(a: &Value, inner: &Value, inner_holes: &[Hole]) -> Value {
    let (mut next, mut holes) = (a.clone(), vec![]);
    for h in holes_of(a) {
        let from = parse_internal(&h.from);
        if from.first().map(String::as_str) != Some("value") {
            holes.push(h);
            continue;
        }
        let rest = &from[1..];
        put(&mut next, &h.at, get(inner, rest).cloned().unwrap_or(Value::Null));
        for i in inner_holes {
            let at = parse_internal(&i.at);
            if starts(&at, rest) {
                holes.push(Hole { at: format!("{}{}", h.at, ptr(&at[rest.len()..])), from: i.from.clone() });
            } else if starts(rest, &at) {
                holes.push(Hole { at: h.at.clone(), from: format!("{}{}", i.from, ptr(&rest[at.len()..])) });
            }
        }
    }
    close(next, &holes)
}

impl<'a> Resolver<'a> {
    fn say(&mut self, code: &str, node: &str) {
        let at = format!("{}{node}", self.env.prefix);
        if self.said.insert(format!("{code} {at}")) {
            self.diag.push(json!({ "code": code, "node": at }));
        }
    }
    fn odd(&mut self, code: &str, id: &str) -> Option<Value> {
        self.strange = true;
        self.say(code, id);
        None
    }
    fn over(&self) -> bool {
        self.steps as f64 > self.work
    }
    fn step(&mut self) -> bool {
        self.steps += 1;
        self.over()
    }
    fn is_source(&self, alias: &str) -> bool {
        alias_ok(alias) && self.sources.is_some_and(|s| s.contains_key(alias))
    }
    fn weigh(&mut self, v: Option<&Value>) {
        self.weigh_at(v, 0)
    }
    fn weigh_at(&mut self, v: Option<&Value>, deep: u64) {
        self.steps += 1 + deep / 16;
        if self.over() {
            return;
        }
        match v {
            Some(Value::String(s)) => self.steps += units(s) / 64,
            Some(Value::Array(a)) => {
                for x in a {
                    if self.over() {
                        return;
                    }
                    self.weigh_at(Some(x), deep + 1);
                }
            }
            Some(Value::Object(o)) => {
                for (k, x) in o {
                    if self.over() {
                        return;
                    }
                    self.steps += units(k) / 64;
                    self.weigh_at(Some(x), deep + 1);
                }
            }
            _ => {}
        }
    }
    /// With no leading slash, a path starts at the row, and `@up` is the row around it. A segment `@key` is the key of that row.
    fn path(&mut self, sc: &Rc<Scope>, p: &str) -> Option<Path> {
        let absolute = p.starts_with('/');
        let got = parse(&if p.is_empty() || absolute { p.to_string() } else { format!("/{p}") })?;
        self.steps += got.len() as u64 / 8;
        let (mut row, mut i) = (Some(sc), 0);
        if !absolute {
            while let Some(r) = row
                && got.get(i).is_some_and(|s| s == "@up")
            {
                row = r.up.as_ref();
                i += 1;
            }
        }
        let row = row?;
        let mut out = if absolute { vec![] } else { row.path.clone() };
        for s in &got[i..] {
            if s == "@up" {
                return None;
            }
            out.push(if s == "@key" { row.key.clone()? } else { s.clone() });
        }
        Some(out)
    }
    /// The path `@key` alone, or `@up/@key`, is the key of the row as a text.
    fn read(&mut self, sc: &Rc<Scope>, p: &str, id: &str) -> (Option<Value>, Option<Path>) {
        let parts: Vec<&str> = p.split('/').collect();
        if let Some((&"@key", ups)) = parts.split_last()
            && ups.iter().all(|s| *s == "@up")
        {
            let mut row = Some(sc);
            for _ in ups {
                row = row.and_then(|r| r.up.as_ref());
            }
            return (row.and_then(|r| r.key.clone()).map(Value::String), None);
        }
        let at = self.path(sc, p);
        if let Some(at) = &at
            && self.env.state.is_none()
            && at.len() > 1
            && at[0] == "local"
            && at[1] == "$state"
        {
            self.say("private_state", id);
        }
        (None, at)
    }
    /// The live form of an object. Outer None: a form that is not known. Inner None: a plain object.
    fn form(v: &Value) -> Option<Option<&'static str>> {
        let o = v.as_object()?;
        let mut live = o.keys().filter(|k| k.starts_with('$'));
        let Some(f) = live.next() else { return Some(None) };
        if live.next().is_some() {
            return None;
        }
        let (f, fields) = FORMS.iter().find(|(n, _)| n == f)?;
        if !o.keys().all(|k| k == f || fields.contains(&k.as_str())) {
            return None;
        }
        let ok = match *f {
            "$is" => o[*f].as_array().is_some_and(|a| a.len() == 2),
            "$map" => o.get("of").is_some_and(Value::is_object),
            "$literal" => true,
            _ => o[*f].is_string(),
        };
        ok.then_some(Some(*f))
    }
    /// The value of one place in the document. `strange` tells the caller that a part of it is not known, so a check or an action cannot use it.
    fn value(&mut self, v: &Value, sc: &Rc<Scope>, at: &str, out: &mut Out, id: &str) -> Option<Value> {
        if self.over() {
            return None;
        }
        let o = match v {
            Value::Array(a) => {
                return Some(Value::Array(
                    a.iter().enumerate().map(|(i, x)| self.value(x, sc, &format!("{at}/{i}"), out, id).unwrap_or(Value::Null)).collect(),
                ));
            }
            Value::Object(o) => o,
            _ => return Some(v.clone()),
        };
        let Some(f) = Self::form(v) else { return self.odd("unknown_form", id) };
        let Some(f) = f else {
            let mut r = Obj::new();
            for k in keys(o) {
                if unsafe_name(k) {
                    self.say("unsafe_name", id);
                    continue;
                }
                if let Some(x) = self.value(&o[k], sc, &format!("{at}/{}", esc(k)), out, id) {
                    r.insert(k.clone(), x);
                }
            }
            return Some(Value::Object(r));
        };
        let data = self.env.data.clone();
        match f {
            "$bind" => {
                let (key, p) = self.read(sc, o[f].as_str().unwrap(), id);
                let got = key.as_ref().or_else(|| p.as_ref().and_then(|p| get(&data, p)));
                self.weigh(got);
                if let Some(p) = &p {
                    self.steps += self.env.texts.len() as u64;
                    let carried: Vec<(Path, String, Value)> = self.env.texts.iter().filter(|t| starts(&t.0, p)).cloned().collect(); // a message that the surface gave to this component
                    if !carried.is_empty() {
                        if out.texts.is_none() {
                            return self.odd("message_in_action", id);
                        }
                        for (place, key, args) in carried {
                            self.weigh(Some(&json!(key)));
                            self.weigh(Some(&args));
                            if !self.over() {
                                out.texts.as_mut().unwrap().push(Text { at: format!("{at}{}", ptr(&place[p.len()..])), key, args });
                            }
                        }
                        return Some(got.cloned().unwrap_or(Value::Null));
                    }
                }
                let Some(got) = got.filter(|x| !x.is_null()) else { return o.get("else").and_then(|e| self.value(e, sc, at, out, id)) };
                if let Some(p) = p
                    && !self.env.writes.is_empty()
                    && let Some(origins) = &mut out.origins
                {
                    origins.push((parse_internal(at), p));
                }
                Some(got.clone())
            }
            "$count" | "$keys" => {
                let (key, p) = self.read(sc, o[f].as_str().unwrap(), id);
                let x = key.as_ref().or_else(|| p.as_ref().and_then(|p| get(&data, p)));
                let (rows, fields, only_filled) = (rows_of(x, "id"), x.and_then(Value::as_object), is_true(o.get("filled")));
                self.steps += rows.as_ref().map_or(fields.map_or(0, Map::len), Vec::len) as u64;
                if only_filled || (rows.is_none() && f == "$keys") {
                    self.weigh(x);
                } // `filled` looks into each value
                if self.over() {
                    return None;
                }
                Some(if f == "$count" {
                    json!(match (&rows, fields) {
                        (Some(r), _) => r.iter().filter(|r| !only_filled || filled(r.value)).count(),
                        (_, Some(o)) => o.values().filter(|v| !only_filled || filled(v)).count(),
                        _ => 0,
                    })
                } else {
                    match (rows, fields) {
                        (Some(r), _) => json!(r.into_iter().map(|r| r.id).collect::<Vec<_>>()),
                        (_, Some(o)) => json!(keys(o).into_iter().filter(|k| filled(&o[*k])).collect::<Vec<_>>()),
                        _ => json!([]),
                    }
                })
            }
            "$map" => {
                let name = match self.value(&o[f], sc, "", &mut Out::default(), id) {
                    Some(Value::Bool(b)) => Some(b.to_string()),
                    Some(Value::String(s)) => Some(s),
                    _ => None,
                };
                match name.and_then(|n| o["of"].get(n)).or_else(|| o.get("else")) {
                    Some(x) => self.value(x, sc, at, out, id),
                    None => None,
                }
            }
            "$is" => {
                let [a, b] = [0, 1].map(|i| canonical(&self.value(&o[f][i], sc, "", &mut Out::default(), id).unwrap_or(Value::Null)));
                Some(json!(a == b))
            }
            "$literal" => {
                self.weigh(o.get(f));
                Some(o[f].clone())
            }
            "$event" => {
                let from = o[f].as_str().unwrap();
                match (&mut out.holes, parse(from)) {
                    (Some(h), Some(_)) => {
                        h.push(Hole { at: at.into(), from: from.into() });
                        Some(Value::Null)
                    }
                    _ => self.odd("event_outside_on", id),
                }
            }
            _ => {
                // $msg
                if out.texts.is_none() {
                    return self.odd("message_in_action", id);
                }
                let args = match o.get("args") {
                    None | Some(Value::Null) => Some(json!({})),
                    Some(a) => self.value(a, sc, "", &mut Out::default(), id),
                }
                .unwrap_or(json!({}));
                out.texts.as_mut().unwrap().push(Text { at: at.into(), key: o[f].as_str().unwrap().into(), args });
                Some(Value::Null)
            }
        }
    }
    fn refuse<T>(&mut self, code: &str, id: &str) -> Option<T> {
        self.say(code, id);
        None
    }
    fn settled(&mut self, a: Value, id: &str) -> Option<Value> {
        if !is_host(&a) {
            return Some(a);
        }
        let (a, code) = finish(a, &self.page.clone());
        if let Some(c) = code {
            self.say(c, id);
        }
        a
    }
    /// A place in one source. Only the press knows a segment `@value`, `@value.name` or `@action`.
    fn place(&mut self, sc: &Rc<Scope>, p: Option<&Value>, at: &str, target: Option<&str>, out: &mut Out) -> Option<Vec<Value>> {
        let all = self.path(sc, p?.as_str()?)?;
        let first = all.first()?;
        if !self.is_source(first)
            || target.is_some_and(|t| t != first)
            || all.iter().any(|s| s.strip_prefix("@value.").is_some_and(unsafe_name))
        {
            return None;
        }
        Some(
            all.into_iter()
                .enumerate()
                .map(|(i, s)| {
                    let from = match s.as_str() {
                        "@action" => "/actionId".into(),
                        "@value" => "/value".into(),
                        x => match x.strip_prefix("@value.") {
                            Some(n) => format!("/value/{}", esc(n)),
                            None => return Value::String(s),
                        },
                    };
                    out.holes.as_mut().unwrap().push(Hole { at: format!("{at}/{i}"), from });
                    Value::Null
                })
                .collect(),
        )
    }
    /// The actions of one event. None: one part is not available, so the event does nothing at all.
    fn action(&mut self, a: &Value, sc: &Rc<Scope>, id: &str, quiet: bool, top: bool) -> Option<Vec<Value>> {
        if let Value::Array(items) = a
            && top
        {
            let mut all = vec![];
            for x in items {
                all.extend(self.action(x, sc, id, quiet, false)?);
            }
            return if all.iter().filter(|x| is_host(x)).count() > 1 { self.refuse("two_host_actions", id) } else { Some(all) };
        }
        let Value::Object(o) = a else { return self.refuse("unknown_action", id) };
        let mut out = Out { holes: Some(vec![]), ..Out::default() };
        self.strange = false;
        if let Some(e) = text(a, "emit")
            && only(a, &["emit", "value"])
        {
            if self.env.blocked.iter().any(|b| b == e) {
                return None;
            }
            let Some(outer) = self.env.state.as_ref().and_then(|_| self.env.on.get(e).cloned()) else {
                self.say("unbound_event", id);
                return Some(vec![]);
            };
            let inner = o.get("value").map(|v| self.value(v, sc, "", &mut out, id).unwrap_or(Value::Null));
            if self.strange {
                return None;
            }
            let (holes, mut all) = (out.holes.unwrap(), vec![]);
            for x in outer {
                if quiet && is_host(&x) {
                    self.say("quiet_event", id);
                    continue;
                }
                let places = list(&x, "holes").len() as u64;
                self.weigh(Some(&x));
                self.steps += places * (1 + holes.len() as u64 + places / 64);
                if self.over() {
                    return None;
                }
                all.push(self.settled(
                    match &inner {
                        None => x,
                        Some(v) => compose(&x, v, &holes),
                    },
                    id,
                )?);
            }
            return Some(all);
        }
        if let Some(Value::Object(sets)) = o.get("set")
            && only(a, &["set"])
        {
            let mut set: Vec<Value> = vec![];
            for p in keys(sets) {
                let (surface, at) = (self.env.state.is_none(), if p.starts_with('/') { self.path(sc, p) } else { None });
                let Some(at) =
                    at.filter(|at| at.len() >= 2 && at[0] == if surface { "local" } else { "state" } && !(surface && at[1] == "$state"))
                else {
                    return self.refuse("unsafe_set_path", id);
                };
                self.steps += at.len() as u64;
                if self.over() {
                    return None;
                }
                let head = self.env.state.as_ref().map_or(String::new(), |s| format!("/$state/{}", esc(s)));
                let v = self.value(&sets[p], sc, &format!("/set/{}/value", set.len()), &mut out, id).unwrap_or(Value::Null);
                set.push(json!({ "path": format!("{head}{}", ptr(&at[1..])), "value": v }));
            }
            return if self.strange {
                None
            } else if set.is_empty() {
                Some(vec![])
            } else {
                Some(vec![close(json!({ "set": set }), &out.holes.unwrap())])
            };
        }
        let Some(kind) = text(a, "type").filter(|_| only(a, &["type", "payload", "target", "expect", "optimistic"])) else {
            return self.refuse("unknown_action", id);
        };
        if self.env.state.is_some() {
            return self.refuse("template_action", id);
        } // a component asks, only the surface sends
        if quiet {
            self.say("quiet_event", id);
            return Some(vec![]);
        }
        if !self.o.get("actions").and_then(Value::as_array).is_some_and(|allowed| allowed.iter().any(|x| x.as_str() == Some(kind))) {
            return self.refuse("action_not_allowed", id);
        }
        let (mut x, mut target) = (json!({ "type": kind }), None::<String>);
        if let Some(p) = o.get("payload") {
            x["payload"] = self.value(p, sc, "/payload", &mut out, id).unwrap_or(Value::Null);
        }
        if let Some(t) = o.get("target") {
            let Some(t) = t.as_str().filter(|t| self.is_source(t)) else { return self.refuse("unknown_source", id) };
            target = Some(t.into());
        }
        if let Some(e) = o.get("expect") {
            let seen = e.is_object() && e.get("seen").is_some() && only(e, &["path", "seen"]);
            let Some(p) = self
                .place(sc, if seen { e.get("path") } else { Some(e) }, "/expect/path", target.as_deref(), &mut out)
                .filter(|p| p.len() >= 2)
            else {
                return self.refuse("no_revision", id);
            };
            target = p[0].as_str().map(String::from);
            x["expect"] = if seen {
                json!({ "path": p, "revision": self.value(&e["seen"], sc, "/expect/revision", &mut out, id) })
            } else {
                json!({ "path": p, "revision": null, "look": true })
            };
        }
        if let Some(ops) = o.get("optimistic") {
            let (before, held) = (target.clone(), out.holes.as_ref().unwrap().len());
            let ops: &[Value] = ops.as_array().map_or(&[Value::Null], Vec::as_slice);
            if ops.iter().any(|op| !only(op, &["op", "path", "value"])) {
                return self.refuse("unknown_action", id);
            }
            let mut done: Vec<Option<Value>> = vec![];
            for (i, op) in ops.iter().enumerate() {
                let kind = text(op, "op").filter(|k| matches!(*k, "add" | "replace" | "remove"));
                let p = if kind.is_some() {
                    self.place(sc, op.get("path"), &format!("/optimistic/{i}/path"), target.as_deref(), &mut out)
                } else {
                    None
                };
                let (Some(kind), Some(p)) = (kind, p) else {
                    done.push(None);
                    continue;
                };
                target = p[0].as_str().map(String::from);
                done.push(Some(if kind == "remove" {
                    json!({ "op": kind, "path": p })
                } else {
                    let v = self.value(op.get("value").unwrap_or(&Value::Null), sc, &format!("/optimistic/{i}/value"), &mut out, id);
                    json!({ "op": kind, "path": p, "value": v })
                }));
            }
            match done.into_iter().collect::<Option<Vec<Value>>>() {
                Some(ops) => {
                    if x.get("expect").is_none() && ops.iter().any(|op| op["op"] != "add") {
                        self.say("no_expect", id);
                    }
                    if !ops.is_empty() {
                        x["optimistic"] = Value::Array(ops);
                    }
                }
                None => {
                    self.say("unsafe_optimistic_path", id);
                    out.holes.as_mut().unwrap().truncate(held);
                    target = before;
                }
            }
        }
        if let Some(t) = target {
            x["target"] = json!(t);
        }
        if self.strange {
            return None;
        }
        self.settled(close(x, &out.holes.unwrap()), id).map(|x| vec![x])
    }
    fn passes(&mut self, n: &Value, sc: &Rc<Scope>, id: &str) -> bool {
        let Some(when) = n.get("when") else { return true };
        for t in when.as_array().map_or(std::slice::from_ref(when), Vec::as_slice) {
            let Some(v) = t.get("value").filter(|_| t.is_object() && only(t, &["value", "equals", "not"])) else {
                self.say("unknown_form", id);
                return false;
            };
            self.strange = false;
            let got = self.value(v, sc, "", &mut Out::default(), id).unwrap_or(Value::Null);
            let hit = match t.get("equals") {
                Some(e) => {
                    let e = self.value(e, sc, "", &mut Out::default(), id).unwrap_or(Value::Null);
                    canonical(&got) == canonical(&e)
                }
                None => filled(&got),
            };
            if self.strange || hit == is_true(t.get("not")) {
                return false;
            }
        }
        true
    }
    fn walk(&mut self, id: Option<&str>, sc: &Rc<Scope>, suffix: &str, depth: u64, alias: Option<&str>) -> Option<Value> {
        if self.cut {
            return None;
        }
        let Some(id) = id else {
            self.say("missing_node", "");
            return None;
        };
        let Some((n, kind)) = self.env.nodes.and_then(|x| x.get(id)).and_then(|n| Some((n, text(n, "type")?))) else {
            self.say("missing_node", id);
            return None;
        };
        if depth as f64 > self.depth {
            self.complete = false;
            self.say("limit", id);
            return None;
        }
        if self.count as f64 >= self.nodes || {
            self.weigh(Some(n));
            self.over()
        } {
            self.cut = true;
            self.complete = false;
            self.say("limit", id);
            return None;
        }
        self.count += 1; // a hidden node counts too
        if !self.passes(n, sc, id) {
            return None;
        }
        let own = alias.unwrap_or(id);
        let (key, v) =
            (format!("{}{}{suffix}", self.env.prefix, part(own)), n.get("v").filter(|v| !v.is_null()).cloned().unwrap_or(json!(1)));
        let known = v.is_number()
            && self.o["registry"].get(kind).and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x.as_f64() == v.as_f64()));
        if !known {
            self.say("unknown_component", id);
            if let Some(f) = text(n, "fallback") {
                return self.walk(Some(f), sc, suffix, depth + 1, Some(own));
            }
        }
        if self.used.contains(&key) {
            self.say("duplicate_key", id);
            return None;
        } // one key is one place, so state and focus cannot mix
        self.used.insert(key.clone());
        self.steps += units(&key) / 64;
        let odd = !only(n, &NODE);
        if odd {
            self.say("unknown_field", id);
        } // the node is drawn, but its events do nothing
        let mut out = Out { holes: None, texts: Some(vec![]), origins: Some(vec![]) };
        let mut props = match n.get("props") {
            None | Some(Value::Null) => json!({}),
            Some(p) => self.value(p, sc, "/props", &mut out, id).filter(Value::is_object).unwrap_or(json!({})),
        };
        if known
            && kind == "table"
            && let Some(rows) = props.get("rows").and_then(Value::as_array)
            && let Some(cols) = props.get("columns").and_then(Value::as_array)
        {
            self.steps = self.steps.saturating_add((rows.len() as u64).saturating_mul(cols.len() as u64));
            if self.over() {
                self.cut = true;
                self.complete = false;
                self.say("limit", id);
                return None;
            }
        }
        if known
            && let Some(href_val) = props.get("href").filter(|x| !x.is_null())
            && !href_val.as_str().is_some_and(is_safe_surface_url)
        {
            self.say("unsafe_url", id);
            if let Some(obj) = props.as_object_mut() {
                obj.remove("href");
            }
        }
        if known && kind == "overlay" && props.get("open").is_some() {
            // it opens only from a state that a person changed
            let raw = n["props"].get("open").unwrap_or(&Value::Null);
            let own = text(raw, "$bind").is_some_and(|b| b.starts_with(if self.env.state.is_none() { "/local/" } else { "/state/" }))
                && raw.get("else").is_none_or(|e| *e == Value::Bool(false));
            if !own && props["open"] != Value::Bool(false) {
                self.say("overlay_without_press", id);
            }
            props["open"] = json!(own && props["open"] == Value::Bool(true));
        }
        let mut r = json!({ "key": key, "type": if known { kind } else { "group" }, "v": if known { v.clone() } else { json!(1) } });
        for k in ["name", "description"] {
            if let Some(x) = n.get(k)
                && let Some(x) = self.value(x, sc, &format!("/{k}"), &mut out, id)
            {
                r[k] = x;
            }
        }
        let (mut texts, origins) = (out.texts.unwrap(), out.origins.unwrap());
        if known
            && let Some(pos) = texts.iter().position(|t| t.at == "/props/href")
            && has_unsafe_url_scheme(&texts[pos].key)
        {
            self.say("unsafe_url", id);
            if let Some(obj) = props.as_object_mut() {
                obj.remove("href");
            }
            texts.remove(pos);
        }
        if !known {
            let label = ["label", "title"].iter().find_map(|k| props.get(*k).filter(|x| !x.is_null()).cloned()).unwrap_or(json!(kind));
            props = json!({ "label": label });
            r["unknown"] = json!(kind);
            texts.clear();
        }
        if !texts.is_empty() {
            r["texts"] = texts.iter().map(|t| json!({ "at": t.at, "key": t.key, "args": t.args })).collect();
        }
        let density = text(n, "density").filter(|d| known && matches!(*d, "line" | "card" | "full"));
        if let Some(d) = density {
            r["density"] = json!(d);
        }
        for k in ["announce", "first"] {
            if is_true(n.get(k)) {
                r[k] = json!(true);
            }
        }
        let (mut writes, mut places): (Vec<Mark>, HashMap<String, usize>) = (vec![], HashMap::new());
        if known {
            self.steps += (origins.len() * self.env.writes.len()) as u64;
        }
        if known && !self.over() {
            for w in &self.env.writes {
                for (place, path) in &origins {
                    let at = if starts(&w.at, path) {
                        [&place[..], &w.at[path.len()..]].concat()
                    } else if starts(path, &w.at) {
                        place.clone()
                    } else {
                        continue;
                    };
                    match places.get(&ptr(&at)) {
                        None => {
                            places.insert(ptr(&at), writes.len());
                            writes.push(Mark { at, write: w.write });
                        }
                        Some(i) => {
                            if w.write == "saving" {
                                writes[*i].write = "saving";
                            }
                        }
                    }
                }
            }
        }
        if !writes.is_empty() {
            r["writes"] = writes.iter().map(|w| json!({ "at": ptr(&w.at), "write": w.write })).collect();
        }
        let (mut blocked, mut on): (Vec<String>, BTreeMap<String, Vec<Value>>) = (vec![], BTreeMap::new());
        if known && let Some(Value::Object(events)) = n.get("on") {
            for e in keys(events) {
                if unsafe_name(e) {
                    self.say("unsafe_name", id);
                    continue;
                }
                match if odd { None } else { self.action(&events[e], sc, id, quiet_event(kind, e), true) } {
                    None => blocked.push(e.clone()),
                    Some(a) => {
                        if !a.is_empty() {
                            on.insert(e.clone(), a);
                        }
                    }
                }
            }
            r["on"] = json!(on);
        }
        let mut children: Vec<Value> = vec![];
        match n.get("children") {
            Some(Value::Array(ids)) => {
                for c in ids {
                    let c = c.as_str();
                    if let Some(c) = c
                        && self.env.slot.is_some()
                        && let Some(s) = self.env.nodes.and_then(|x| x.get(c)).filter(|x| text(x, "type") == Some("slot"))
                    {
                        self.weigh(Some(s));
                        if !self.passes(s, sc, c) {
                            continue;
                        }
                        let slot = self.env.slot.as_mut().unwrap();
                        if std::mem::replace(&mut slot.1, false) {
                            children.append(&mut slot.0);
                        } else {
                            self.say("duplicate_key", c);
                        }
                        continue;
                    }
                    children.extend(self.walk(c, sc, suffix, depth + 1, None));
                }
            }
            Some(e @ Value::Object(_)) => {
                let strictly = only(e, &["each", "key", "node", "from"])
                    && text(e, "each").is_some()
                    && text(e, "node").is_some()
                    && e.get("key").is_none_or(Value::is_string);
                let base = if strictly { self.path(sc, text(e, "each").unwrap()) } else { None };
                if !strictly {
                    self.say("unknown_field", id);
                } // for example a filter of a later version: no rows, and not all rows
                let (data, mut seen, mut rows) = (self.env.data.clone(), HashSet::new(), vec![]);
                for x in rows_of(base.as_ref().and_then(|b| get(&data, b)), text(e, "key").unwrap_or("id")).unwrap_or_default() {
                    if self.step() {
                        break;
                    }
                    if seen.contains(&x.id) || x.id.is_empty() || x.id.starts_with('@') || unsafe_name(&x.id) {
                        self.say(if seen.contains(&x.id) { "duplicate_key" } else { "bad_key" }, id);
                        continue;
                    }
                    seen.insert(x.id.clone());
                    rows.push(Rc::new(Scope {
                        path: [&base.as_ref().unwrap()[..], &x.at].concat(),
                        key: Some(x.id),
                        up: Some(sc.clone()),
                    }));
                }
                // Only the rows of the window are resolved. The renderer moves the window. It keeps the row with the focus or with an open edit.
                let w = self.view.get("windows").and_then(|w| w.get(&key)).unwrap_or(&Value::Null);
                // With no count, a list takes its rows from one budget of the surface, and it stops at half of the nodes. So a long list leaves room for the part after it.
                // A count with a fraction is rounded up, so a row that is half visible is drawn.
                let asked = w.get("count").and_then(Value::as_f64).map(f64::ceil);
                let first = text(w, "first").and_then(|f| rows.iter().position(|x| x.key.as_deref() == Some(f)));
                let back = first.is_none() && text(e, "from") == Some("end");
                let start = first.unwrap_or(match asked {
                    Some(c) if back => (rows.len() as f64 - c).max(0.0) as usize,
                    _ => 0,
                });
                r["rows"] = json!(rows.len());
                for n in 0..rows.len() {
                    let i = if back { rows.len() - 1 - n } else { n };
                    let (row, k) = (&rows[i], rows[i].key.as_deref().unwrap());
                    let inside = i >= start
                        && match asked {
                            None => self.spare > 0.0 && ((self.count * 2) as f64) < self.nodes,
                            Some(c) => (i as f64) < start as f64 + c,
                        };
                    if !inside && !list(w, "keep").iter().any(|x| x.as_str() == Some(k)) {
                        continue;
                    }
                    if inside && asked.is_none() {
                        self.spare -= 1.0;
                    }
                    // the key names the list too, so two lists can use one row node
                    let Some(mut child) = self.walk(text(e, "node"), row, &format!("{suffix}[{}:{}]", part(own), part(k)), depth + 1, None)
                    else {
                        continue;
                    };
                    child["row"] = json!({ "id": k, "at": i });
                    let mut mine = self.env.writes.iter().filter(|x| starts(&x.at, &row.path)).peekable();
                    if mine.peek().is_some() {
                        child["write"] = json!(if mine.all(|x| x.write == "queued") { "queued" } else { "saving" });
                    }
                    children.push(child);
                }
                if back {
                    children.reverse();
                }
            }
            _ => {}
        }
        let number = v.as_f64().map_or(String::new(), js_number);
        let template = if known { self.o.get("templates").and_then(|t| t.get(format!("{kind}@{number}"))) } else { None };
        if let Some(t) = template {
            // the component gets its own closed world: /props, /on and /state
            let want = density.or(text(self.o, "density")).unwrap_or("card");
            let root = [want, "card", "line", "full"].iter().find_map(|k| t["roots"].get(*k).filter(|x| !x.is_null()));
            let record =
                props.get("id").and_then(|x| x.as_str().map(String::from).or_else(|| whole(x))).map_or(String::new(), |x| format!("#{x}"));
            let place = format!("{key}:{kind}@{number}{record}"); // another record or another major starts with a new state
            let mut state = t.get("state").and_then(Value::as_object).cloned().unwrap_or_default();
            if let Some(Value::Object(kept)) = self.view["data"].get("local").and_then(|l| get(l, &["$state".into(), place.clone()])) {
                state.extend(kept.clone());
            }
            let names: Obj = on.keys().map(|e| (e.clone(), json!(true))).collect();
            let texts = texts
                .into_iter()
                .map(|t| (parse_internal(&t.at), t.key, t.args))
                .filter(|t| t.0.first().map(String::as_str) == Some("props"))
                .collect();
            let inner = Env {
                nodes: t["nodes"].as_object(),
                data: Rc::new(json!({ "props": props, "on": names, "state": state })),
                prefix: format!("{key}/"),
                state: Some(place),
                on,
                blocked,
                texts,
                writes,
                slot: Some((std::mem::take(&mut children), true)),
            };
            let outer = std::mem::replace(&mut self.env, inner);
            let body = root.and_then(|root| self.walk(root.as_str(), &Rc::new(Scope::default()), "", depth + 1, None));
            self.env = outer;
            if let Some(b) = body {
                r["body"] = b;
            }
        }
        r["props"] = props;
        r["children"] = Value::Array(children);
        Some(r)
    }
}
/// A person cannot judge a surface with missing parts, so it sends nothing to the host. Local changes still work.
fn hush(r: &mut Value) {
    if let Some(Value::Object(on)) = r.get_mut("on") {
        on.retain(|_, a| !a.as_array().unwrap().iter().any(is_host));
    }
    for c in r["children"].as_array_mut().unwrap() {
        hush(c);
    }
    if let Some(b) = r.get_mut("body") {
        hush(b);
    }
}
/// The surface document and the data give one tree with nothing left to look up.
pub fn resolve(doc: &Value, view: &Value, o: &Value) -> Value {
    if text(doc, "schema") != Some("agent-surfaces.surface.v1") {
        return json!({ "tree": null, "complete": false, "diagnostics": [{ "code": "unknown_schema", "node": "" }] });
    }
    let mut data = view.get("data").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut own = data.remove("local").filter(Value::is_object).unwrap_or(json!({})); // only a component sees its state
    if let Some(obj) = own.as_object_mut() {
        obj.remove("$state");
    }
    data.insert("local".into(), own);
    data.insert("links".into(), view.get("links").filter(|x| !x.is_null()).cloned().unwrap_or(json!({})));
    let page = Rc::new(Value::Object(data));
    let marks = list(view, "pending")
        .iter()
        .flat_map(|p| {
            list(p, "paths").iter().filter_map(|x| {
                let at = parse(x.as_str()?)?;
                Some(Mark {
                    at: [vec![text(p, "target")?.to_string()], at].concat(),
                    write: if text(p, "status") == Some("queued") { "queued" } else { "saving" },
                })
            })
        })
        .collect();
    let env = Env { nodes: doc.get("nodes").and_then(Value::as_object), data: page.clone(), writes: marks, ..Env::default() };
    let limit = |k: &str, default: f64| o.get("limits").and_then(|l| l.get(k)).and_then(Value::as_f64).unwrap_or(default);
    let mut r = Resolver {
        sources: doc.get("sources").and_then(Value::as_object),
        view,
        o,
        page,
        env,
        count: 0,
        steps: 0,
        spare: limit("rows", 0.0),
        work: limit("work", 0.0),
        nodes: limit("nodes", 0.0),
        depth: limit("depth", 0.0),
        complete: true,
        cut: false,
        strange: false,
        diag: vec![],
        said: HashSet::new(),
        used: HashSet::new(),
    };
    for alias in r.sources.map(keys).unwrap_or_default() {
        if alias == "local" || alias == "links" {
            r.say("reserved_source", alias);
        }
    }
    let mut tree = r.walk(text(doc, "root"), &Rc::new(Scope::default()), "", 1, None);
    if r.over() && r.complete {
        r.complete = false;
        r.say("limit", text(doc, "root").unwrap_or(""));
    }
    if !r.complete
        && let Some(t) = &mut tree
    {
        hush(t);
    }
    json!({ "tree": tree, "complete": r.complete, "diagnostics": r.diag })
}
/// The sources to open. A param can read `/local`. A source with a part that is not known stays closed.
pub fn source_refs(doc: &Value, local: &Value, limits: &Value) -> Value {
    let (mut refs, mut diag) = (Obj::new(), vec![]);
    let none = Obj::new();
    let sources = doc.get("sources").and_then(Value::as_object).unwrap_or(&none);
    for alias in keys(sources) {
        let s = &sources[alias];
        let Some(source) =
            text(s, "source").filter(|_| alias_ok(alias) && s.get("params").is_none_or(Value::is_object) && only(s, &["source", "params"]))
        else {
            diag.push(
                json!({ "code": if alias == "local" || alias == "links" { "reserved_source" } else { "unknown_source" }, "node": alias }),
            );
            continue;
        };
        let Some(params) = s.get("params") else {
            refs.insert(alias.clone(), json!({ "source": source }));
            continue;
        };
        let r = resolve(
            &json!({ "schema": "agent-surfaces.surface.v1", "root": alias, "nodes": { alias: { "type": "stack", "props": params } } }),
            &json!({ "data": { "local": local } }),
            &json!({ "registry": { "stack": [1] }, "limits": limits }),
        );
        diag.extend(list(&r, "diagnostics").iter().cloned());
        if r["tree"].is_object() && r["tree"].get("texts").is_none() && list(&r, "diagnostics").is_empty() {
            refs.insert(alias.clone(), json!({ "source": source, "params": r["tree"]["props"] }));
        }
    }
    json!({ "refs": refs, "diagnostics": diag })
}
/// What one press gives to the core.
pub fn press(actions: &[Value], event: &Value, surface: &Value, page: &Value) -> Value {
    let (mut events, mut back, mut problem) = (vec![], vec![], None);
    let mut now = page.get("local").filter(|x| !x.is_null()).cloned().unwrap_or(json!({}));
    for a in actions {
        let mut x = close(a.clone(), &[]);
        for h in holes_of(a) {
            put(&mut x, &h.at, get(event, &parse_internal(&h.from)).cloned().unwrap_or(Value::Null));
        }
        if let Some(Value::Array(set)) = x.get("set") {
            let mut ops = vec![];
            for s in set {
                let (p, v) = (parse_internal(text(s, "path").unwrap()), &s["value"]);
                let was = get(&now, &p).cloned();
                for i in 1..p.len() {
                    if !get(&now, &p[..i]).is_some_and(Value::is_object) {
                        ops.push(json!({ "op": "add", "path": ptr(&p[..i]), "value": {} }));
                        add(&mut now, &p[..i], json!({}));
                    }
                }
                ops.push(json!({ "op": "add", "path": s["path"], "value": v }));
                add(&mut now, &p, v.clone());
                let mut b = json!({ "path": s["path"], "set": v });
                if let Some(w) = was {
                    b["was"] = w;
                }
                back.push(b);
            }
            events.push(json!({ "kind": "local", "ops": ops }));
            continue;
        }
        let (done, code) = finish(x, page);
        problem = code.or(problem);
        let Some(mut m) = done else { return json!({ "events": [], "back": [], "problem": problem }) };
        let m = m.as_object_mut().unwrap();
        let early = m.remove("optimistic");
        if let Some(e) = m.get_mut("expect") {
            let p = names(list(e, "path"));
            *e = json!({ "path": ptr(&p[1..p.len() - 1]), "revision": e["revision"] });
        }
        m.insert("surfaceId".into(), surface.clone());
        m.insert("actionId".into(), event["actionId"].clone());
        let mut out = json!({ "kind": "mutate", "mutation": m });
        if let Some(Value::Array(mut ops)) = early {
            for op in &mut ops {
                let p = names(list(op, "path"));
                op["path"] = json!(ptr(&p[1..]));
            }
            out["optimistic"] = Value::Array(ops);
        }
        events.push(out);
    }
    json!({ "events": events, "back": back, "problem": problem })
}
/// Puts a draft back when the host refuses the write. It never changes a place that the person changed again.
pub fn put_back(local: &Value, back: &[Value]) -> Value {
    back.iter()
        .rev()
        .filter(|b| get(local, &parse_internal(text(b, "path").unwrap())).is_some_and(|now| canonical(now) == canonical(&b["set"])))
        .map(|b| match b.get("was") {
            Some(w) => json!({ "op": "replace", "path": b["path"], "value": w }),
            None => json!({ "op": "remove", "path": b["path"] }),
        })
        .collect()
}
