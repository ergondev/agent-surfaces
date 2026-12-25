//! Deterministic core reducer for `agent-surfaces`: `reduce` and `view`.
use crate::json::*;
use serde::{Deserialize, Deserializer, Serialize, de::Error};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

/// A position: a whole number from 0 to 2^53 - 1. JSON can write it as `1` or as `1.0`.
fn whole<'de, D: Deserializer<'de>>(d: D) -> Result<u64, D::Error> {
    let n = f64::deserialize(d)?;
    if n.fract() == 0.0 && (0.0..=9007199254740991.0).contains(&n) {
        Ok(n as u64)
    } else {
        Result::Err(D::Error::custom("not a whole number from 0 to 2^53 - 1"))
    }
}
/// Keeps a JSON null that is present apart from a field that is absent.
fn some<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}
/// Treats JSON `null` as the type's default value (e.g. `false` for optional boolean flags).
fn null_as_default<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    Option::<T>::deserialize(d).map(Option::unwrap_or_default)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    Add { path: String, value: Value },
    Replace { path: String, value: Value },
    Remove { path: String },
    Append { path: String, value: String },
}
impl Op {
    fn path(&self) -> &str {
        match self {
            Op::Add { path, .. } | Op::Replace { path, .. } | Op::Remove { path } | Op::Append { path, .. } => path,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceRef {
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Obj>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Err {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Obj>,
}
/// A position in one source.
#[derive(Clone, Debug, Deserialize)]
pub struct At {
    pub epoch: String,
    #[serde(deserialize_with = "whole")]
    pub seq: u64,
}
/// The final outcome of one action. `pending`: not final, the host still works on it (H3).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settlement {
    pub action_id: String,
    pub revision: Option<String>,
    pub error: Option<Err>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub pending: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Link {
    Connecting,
    Live,
    Polling,
    Reconnecting,
    Offline,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Frame {
    Snapshot {
        epoch: String,
        #[serde(deserialize_with = "whole")]
        seq: u64,
        value: Value,
        cursor: Option<String>,
        settles: Option<Vec<Settlement>>,
    },
    Delta {
        epoch: String,
        #[serde(deserialize_with = "whole")]
        base: u64,
        #[serde(deserialize_with = "whole")]
        seq: u64,
        ops: Vec<Op>,
        cursor: Option<String>,
        settles: Option<Vec<Settlement>>,
    },
    /// Information only. The subscription stays open.
    Link {
        state: Link,
    },
    /// This connection ended. The core opens the next one.
    Lost {
        retry_after_ms: Option<f64>,
    },
    Complete,
    /// `clear` removes the last value, for example when access is revoked.
    Error {
        error: Err,
        fatal: bool,
        #[serde(default, deserialize_with = "null_as_default")]
        clear: bool,
    },
}
/// The revision that the person saw, and a pointer to the thing that it protects. The core adds `own` (R8).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Expect {
    pub path: String,
    pub revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub own: Option<Vec<String>>,
}
/// The core sets `epoch` (H9) and `cancel` (R15) when it sends.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mutation {
    pub surface_id: String,
    pub r#type: String,
    pub action_id: String,
    #[serde(default, deserialize_with = "some", skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expect: Option<Expect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub epoch: Option<String>,
    #[serde(default, deserialize_with = "null_as_default", skip_serializing_if = "Vec::is_empty")]
    pub cancel: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Obj>,
}
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reply {
    Applied,
    Accepted,
    Rejected,
    Unknown,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MutationResult {
    pub outcome: Reply,
    pub error: Option<Err>,
    pub revision: Option<String>,
    #[serde(default, deserialize_with = "some")]
    pub current: Option<Value>,
    pub at: Option<At>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub read_your_writes: bool,
}
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct CoreLimits {
    pub attempts: u32,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Event {
    Open { sources: BTreeMap<String, SourceRef>, local: Option<Value>, limits: Option<CoreLimits> },
    Frame { alias: String, sub: u64, frame: Frame },
    Mutate { mutation: Mutation, optimistic: Option<Vec<Op>> },
    Result { action_id: String, result: MutationResult },
    Timer { action_id: String },
    Params { alias: String, params: Option<Obj> },
    Local { ops: Vec<Op> },
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Confirmed,
    Sent,
    Queued,
    Rejected,
    Unconfirmed,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Open,
    Lost,
    Gap,
    BadDelta,
    Epoch,
    Settle,
    Params,
}
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
#[allow(clippy::large_enum_variant)] // a queue of effects is short
pub enum Effect {
    Subscribe {
        alias: String,
        r#ref: SourceRef,
        sub: u64,
        cursor: Option<String>,
        awaiting: Vec<String>,
        reason: Reason,
        attempt: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        retry_after_ms: Option<f64>,
    },
    Close {
        alias: String,
    },
    Send {
        mutation: Mutation,
        #[serde(skip_serializing_if = "Option::is_none")]
        on: Option<SourceRef>,
    },
    Timer {
        action_id: String,
        attempt: u32,
    },
    Done {
        action_id: String,
        outcome: Outcome,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<Err>,
        #[serde(skip_serializing_if = "Option::is_none")]
        current: Option<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        revision: Option<String>,
    },
    Persist {
        value: Value,
    },
}
/// One own write that was sent. `path` is from its `expect`.
#[derive(Clone, Debug)]
struct Edit {
    id: String,
    path: Option<String>,
    revision: Option<String>,
}
/// The own writes to one source, in the order of the clicks. `dropped`: the core gave them up, and the host possibly gets them later.
#[derive(Clone, Debug, Default)]
struct Own {
    edits: Vec<Edit>,
    dropped: Vec<String>,
}
/// `value` is None when the source has no value. `epoch` is None when the next frame must be a snapshot. `seen` is the position of the last good data frame.
#[derive(Clone, Debug)]
struct Source {
    r#ref: SourceRef,
    sub: u64,
    reason: Reason,
    attempt: u32,
    epoch: Option<String>,
    seq: u64,
    cursor: Option<String>,
    seen: Option<At>,
    value: Option<Value>,
    link: Link,
    error: Option<Err>,
    done: bool,
    fatal: bool,
    fresh: bool,
    again: bool,
    lists: bool,
    short: bool,
    missed: bool,
}
impl Source {
    fn new(r#ref: SourceRef) -> Self {
        Source {
            r#ref,
            sub: 0,
            reason: Reason::Open,
            attempt: 0,
            epoch: None,
            seq: 0,
            cursor: None,
            seen: None,
            value: None,
            link: Link::Connecting,
            error: None,
            done: false,
            fatal: false,
            fresh: true,
            again: false,
            lists: false,
            short: false,
            missed: false,
        }
    }
    /// The core has no epoch yet, and a write without an epoch can go into a wrong history.
    fn closed(&self) -> bool {
        self.seen.is_none() && !self.done
    }
    fn lose_place(&mut self) {
        self.epoch = None;
        self.seq = 0;
        self.cursor = None;
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    Queued,
    Sending,
    Unknown,
    Waiting,
}
#[derive(Clone, Debug)]
struct Pending {
    mutation: Mutation,
    ops: Vec<Op>,
    status: Status,
    tries: u32,
    held: u32,
    armed: bool,
    cancel: Vec<String>,
    epoch: Option<Option<String>>, // None: it was never sent
    at: Option<At>,
    after: Option<u64>,
    revision: Option<String>,
}
#[derive(Clone, Debug)]
pub struct State {
    sources: BTreeMap<String, Source>,
    own: BTreeMap<String, Own>,
    subs: u64,
    local: Value,
    pending: Vec<Pending>,
    limits: CoreLimits,
}
pub const DEFAULT_LIMITS: CoreLimits = CoreLimits { attempts: 8 };
pub const MAX_OWN_EDITS: usize = 256;
pub fn initial() -> State {
    State { sources: BTreeMap::new(), own: BTreeMap::new(), subs: 0, local: json!({}), pending: vec![], limits: DEFAULT_LIMITS }
}

fn same(a: &Value, b: &Value) -> bool {
    a == b || (a.is_number() && b.is_number() && a.as_f64() == b.as_f64())
}
fn edit(node: &mut Value, path: &[String], op: &Op, overlay: bool) -> Option<()> {
    let Some((k, rest)) = path.split_first() else {
        match op {
            Op::Append { .. } if overlay => return None,
            Op::Append { value, .. } => match node {
                Value::String(s) => s.push_str(value),
                _ => return None,
            },
            Op::Remove { .. } => return None,
            Op::Add { value, .. } | Op::Replace { value, .. } => *node = value.clone(),
        }
        return Some(());
    };
    let last = rest.is_empty();
    match node {
        Value::Array(a) => {
            if overlay && !(last && k == "-" && matches!(op, Op::Add { .. })) {
                return None;
            } // R11: another writer can move the row
            if let (true, Op::Add { value, .. }) = (overlay, op) {
                // R11: a key goes in one time only. An object has no key that the core knows
                if !(value.is_string() || value.is_number()) {
                    return None;
                }
                if a.iter().any(|x| same(x, value)) {
                    return Some(());
                }
            }
            if let (true, Op::Add { value, .. }) = (last, op) {
                let at = if k == "-" { a.len() } else { index(k, a.len() + 1)? };
                a.insert(at, value.clone());
                return Some(());
            }
            let at = index(k, a.len())?;
            if last && matches!(op, Op::Remove { .. }) {
                a.remove(at);
                return Some(());
            }
            edit(&mut a[at], rest, op, overlay)
        }
        Value::Object(o) => {
            if let (true, Op::Add { value, .. }) = (last, op) {
                o.insert(k.clone(), value.clone());
                return Some(());
            }
            if last && matches!(op, Op::Remove { .. }) {
                return if o.remove(k).is_some() || overlay { Some(()) } else { None };
            }
            edit(o.get_mut(k)?, rest, op, overlay)
        }
        _ => None,
    }
}
/// Atomic: all operations apply or none does.
fn apply(doc: &Value, ops: &[Op], overlay: bool) -> Option<Value> {
    let mut v = doc.clone();
    for op in ops {
        let p = parse(op.path())?;
        if let Op::Add { value, .. } | Op::Replace { value, .. } = op
            && exceeds_depth(value, MAX_VALUE_DEPTH.saturating_sub(p.len()))
        {
            return None;
        }
        edit(&mut v, &p, op, overlay)?;
    }
    Some(v)
}

/// R5: sent in another epoch, so the write is possibly not in this one.
fn stale(p: &Pending, at: Option<&At>, epoch: Option<&str>) -> bool {
    p.epoch.as_ref().and_then(|e| e.as_deref()) != epoch && at.is_none_or(|a| Some(a.epoch.as_str()) != epoch)
}
/// One step of the reducer: the state and the effects so far.
struct Step<'a> {
    st: &'a mut State,
    fx: Vec<Effect>,
}
impl Step<'_> {
    fn src(&mut self, alias: &str) -> &mut Source {
        self.st.sources.get_mut(alias).expect("source")
    }
    fn on(&self, target: Option<&str>) -> Option<&Source> {
        self.st.sources.get(target?)
    }
    fn find(&mut self, id: &str) -> Option<&mut Pending> {
        self.st.pending.iter_mut().find(|p| p.mutation.action_id == id)
    }
    fn writes<'b>(&'b self, alias: &'b str) -> impl Iterator<Item = &'b Pending> {
        self.st.pending.iter().filter(move |p| p.mutation.target.as_deref() == Some(alias))
    }
    fn ids(&self, alias: &str) -> Vec<String> {
        self.writes(alias).map(|p| p.mutation.action_id.clone()).collect()
    }
    fn timer(&mut self, id: &str) {
        let attempt = self.find(id).expect("write").tries;
        self.fx.push(Effect::Timer { action_id: id.into(), attempt });
    }
    fn subscribe(&mut self, alias: &str, reason: Reason, attempt: u32, resume: bool, retry_after_ms: Option<f64>) {
        let resume = resume && !self.writes(alias).any(|p| p.after.is_some()); // R3 needs a snapshot
        let awaiting = self.writes(alias).filter(|p| p.status != Status::Queued).map(|p| p.mutation.action_id.clone()).collect(); // R14
        self.st.subs += 1;
        let sub = self.st.subs;
        let s = self.src(alias);
        s.sub = sub;
        s.reason = reason;
        s.attempt = attempt;
        s.fresh = true;
        s.again = false;
        s.missed = false;
        s.done = false;
        s.fatal = false;
        let effect = Effect::Subscribe {
            alias: alias.into(),
            r#ref: s.r#ref.clone(),
            sub,
            cursor: s.cursor.clone().filter(|_| resume),
            awaiting,
            reason,
            attempt,
            retry_after_ms,
        };
        self.fx.push(effect);
    }
    /// Read the source again. One read at a time, so that many writes cannot starve the view.
    fn read(&mut self, alias: &str) {
        let s = self.src(alias);
        if s.fatal {
            return;
        }
        if s.fresh && !s.done {
            s.again = true;
        } else {
            self.subscribe(alias, Reason::Settle, 0, false, None);
        }
    }
    fn learn(&mut self, id: &str, revision: Option<String>) {
        if revision.is_none() {
            return;
        }
        let p = self.find(id).expect("write");
        p.revision = revision.clone();
        let target = p.mutation.target.clone();
        let Some(name) = self.on(target.as_deref()).map(|s| s.r#ref.source.clone()) else { return };
        if let Some(o) = self.st.own.get_mut(&name) {
            for x in o.edits.iter_mut().filter(|x| x.id == id) {
                x.revision = revision.clone();
            }
        }
    }
    /// R10: the only place that ends an action.
    fn finish(&mut self, id: &str, outcome: Outcome, error: Option<Err>, current: Option<Value>) {
        let i = self.st.pending.iter().position(|p| p.mutation.action_id == id).expect("write");
        let p = self.st.pending.remove(i);
        self.fx.push(Effect::Done {
            action_id: id.into(),
            outcome,
            error,
            current,
            revision: p.revision.filter(|_| outcome != Outcome::Rejected),
        });
        let target = p.mutation.target.as_deref();
        let Some(name) = self.on(target).map(|s| s.r#ref.source.clone()) else { return };
        let own = self.st.own.entry(name.clone()).or_default();
        if outcome == Outcome::Unconfirmed {
            if p.status != Status::Waiting {
                own.dropped.push(id.into());
            }
        }
        // R15: the host possibly gets it later
        else if outcome != Outcome::Rejected {
            own.dropped.retain(|x| !p.cancel.contains(x));
        }
        for alias in self.st.sources.keys().cloned().collect::<Vec<_>>() {
            // R17: no other frame shows the end of this write
            let s = &self.st.sources[&alias];
            if s.r#ref.source != name {
                continue;
            }
            let quiet = Some(alias.as_str()) != target || outcome == Outcome::Rejected; // the target itself has a frame or gets a read in the other cases
            if quiet && !s.short {
                self.src(&alias).missed = true;
            } else if quiet || outcome != Outcome::Confirmed {
                self.read(&alias);
            }
        }
    }
    fn give_up(&mut self, id: &str) {
        if self.find(id).expect("write").epoch.is_some() {
            return self.finish(id, Outcome::Unconfirmed, None, None);
        }
        self.finish(
            id,
            Outcome::Rejected,
            Some(Err { code: "NOT_SENT".into(), message: "The write was never sent".into(), retryable: None, details: None }),
            None,
        );
    }
    /// R7: for each source, send the next write when no earlier one is open. It runs at the end of each event.
    fn pump(&mut self) {
        let active_ids: HashSet<String> = self.st.pending.iter().map(|x| x.mutation.action_id.clone()).collect();
        let State { sources, pending, own, .. } = &mut *self.st;
        let mut line: BTreeMap<&str, Option<&str>> = BTreeMap::new(); // source -> the only alias that later writes can use now
        for p in pending {
            let id = &p.mutation.action_id;
            let target = p.mutation.target.as_deref();
            let found = target.and_then(|a| sources.get_key_value(a));
            let s = found.map(|x| x.1);
            let closed = s.is_some_and(Source::closed);
            if p.status == Status::Queued && closed && !p.armed {
                p.armed = true;
                self.fx.push(Effect::Timer { action_id: id.clone(), attempt: p.tries });
            } // R9: the first frame possibly never comes
            if let Some((alias, s)) = found {
                let free = line.get(s.r#ref.source.as_str()).is_none_or(|via| *via == Some(alias.as_str()));
                line.insert(&s.r#ref.source, (free && p.status == Status::Waiting).then_some(alias.as_str()));
                if !free {
                    continue;
                }
            }
            if p.status != Status::Queued || closed {
                continue;
            }
            let mut mutation = p.mutation.clone();
            p.cancel = vec![];
            if let Some(s) = s {
                let o = own.entry(s.r#ref.source.clone()).or_default();
                p.cancel = o.dropped.clone();
                let path = mutation.expect.as_ref().map(|e| e.path.clone());
                if let Some(e) = &mut mutation.expect {
                    // R8. The writes before the one that made the seen revision are not necessary
                    let from = o.edits.iter().rposition(|x| x.path == path && x.revision.as_ref() == Some(&e.revision)).unwrap_or(0);
                    let names: Vec<String> = o.edits[from..]
                        .iter()
                        .filter(|x| x.id != *id && (x.path == path || x.path.is_none()))
                        .map(|x| x.id.clone())
                        .collect();
                    if !names.is_empty() {
                        e.own = Some(names);
                    }
                }
                if !o.edits.iter().any(|x| x.id == *id) {
                    o.edits.push(Edit { id: id.clone(), path, revision: None });
                    if o.edits.len() > MAX_OWN_EDITS {
                        let mut drop_count = o.edits.len() - MAX_OWN_EDITS;
                        o.edits.retain(|x| {
                            if drop_count > 0 && !active_ids.contains(&x.id) {
                                drop_count -= 1;
                                false
                            } else {
                                true
                            }
                        });
                    }
                }
            }
            let last = s.and_then(|s| s.seen.as_ref()).map(|x| x.epoch.clone());
            if last.is_some() && !s.is_some_and(|s| s.fatal) {
                mutation.epoch = last.clone();
            } // no frame of a fatal source will give a new epoch, and H9 refuses an old one
            mutation.cancel = p.cancel.clone();
            p.status = Status::Sending;
            p.epoch = Some(last);
            p.armed = false;
            self.fx.push(Effect::Send { mutation, on: s.map(|s| s.r#ref.clone()) });
        }
    }
    /// The same action id goes out again.
    fn requeue(&mut self, id: &str) {
        let p = self.find(id).expect("write");
        p.status = Status::Queued;
        p.at = None;
        p.after = None;
        p.revision = None;
    }
    /// A filter, a sort or a page changed: a new query, but the last value stays on screen.
    fn query(&mut self, alias: &str, params: Option<Obj>) {
        let s = self.src(alias);
        s.r#ref.params = params;
        s.link = Link::Connecting;
        s.error = None;
        s.lose_place();
        self.subscribe(alias, Reason::Params, 0, false, None);
    }
    /// R16
    fn open(&mut self, refs: BTreeMap<String, SourceRef>, local: Option<Value>, limits: Option<CoreLimits>) {
        if let Some(v) = local {
            self.st.local = v;
        }
        if let Some(v) = limits {
            self.st.limits = v;
        }
        for alias in self.st.sources.keys().cloned().collect::<Vec<_>>() {
            let s = self.src(&alias);
            if refs.get(&alias).is_some_and(|r| r.source == s.r#ref.source) {
                continue;
            }
            s.done = true;
            s.fatal = true; // no more reads
            for id in self.ids(&alias) {
                self.give_up(&id);
            }
            self.st.sources.remove(&alias);
            self.fx.push(Effect::Close { alias });
        }
        for (alias, r) in refs {
            match self.st.sources.get(&alias) {
                None => {
                    self.st.sources.insert(alias.clone(), Source::new(r));
                    self.subscribe(&alias, Reason::Open, 0, false, None);
                }
                Some(s) if canonical(&json!(s.r#ref.params)) != canonical(&json!(r.params)) => self.query(&alias, r.params),
                _ => {}
            }
        }
    }

    fn frame(&mut self, alias: &str, sub: u64, frame: Frame) {
        let limit = self.st.limits.attempts;
        let Some(s) = self.st.sources.get_mut(alias).filter(|s| s.sub == sub && !s.done) else { return }; // a late frame from a closed subscription
        let (epoch, seq, cursor, settles, body) = match frame {
            Frame::Link { state } => {
                s.link = state;
                return;
            }
            Frame::Lost { retry_after_ms } => {
                s.link = Link::Reconnecting;
                let n = s.attempt + 1;
                return self.subscribe(alias, Reason::Lost, n, true, retry_after_ms);
            } // R13
            Frame::Complete => {
                s.done = true;
                s.short = true;
                if s.again || s.missed {
                    self.read(alias);
                }
                return;
            }
            Frame::Error { error, fatal, clear } => {
                s.error = Some(error);
                s.done = fatal;
                s.fatal = fatal;
                if clear {
                    s.value = None;
                    s.fresh = true;
                    s.lose_place();
                }
                if fatal {
                    for id in self.ids(alias) {
                        if self.find(&id).expect("write").status == Status::Waiting {
                            self.finish(&id, Outcome::Unconfirmed, None, None);
                        }
                    }
                }
                return;
            }
            Frame::Snapshot { epoch, seq, value, cursor, settles } => {
                if exceeds_depth(&value, MAX_VALUE_DEPTH) {
                    s.error = Some(Err {
                        code: "INVALID_FRAME".into(),
                        message: "Snapshot value exceeds maximum depth".into(),
                        retryable: Some(false),
                        details: None,
                    });
                    s.done = true;
                    s.fatal = true;
                    for id in self.ids(alias) {
                        if self.find(&id).expect("write").status == Status::Waiting {
                            self.finish(&id, Outcome::Unconfirmed, None, None);
                        }
                    }
                    return;
                }
                (epoch, seq, cursor, settles, Ok(value))
            }
            Frame::Delta { epoch, base, seq, ops, cursor, settles } => (epoch, seq, cursor, settles, Err((base, ops))),
        };
        let (first, snapshot, same) = (s.fresh, body.is_ok(), s.epoch.as_ref() == Some(&epoch));
        let (attempt, again) = (s.attempt, s.again);
        if !first && !same {
            s.link = Link::Reconnecting;
            return self.subscribe(alias, Reason::Epoch, attempt + 1, false, None);
        } // R6: a host error
        let behind = first && snapshot && s.seen.as_ref().is_some_and(|x| x.epoch == epoch && seq < x.seq); // a replica that has less than the person saw
        if behind && s.epoch.is_none() && attempt + 1 < limit {
            return self.subscribe(alias, Reason::Settle, attempt + 1, false, None);
        } // R18
        let old = same && seq <= s.seq; // a duplicate, or a read that found nothing newer
        let value = match body {
            _ if old => None,
            Ok(v) => Some(v),
            Err((base, ops)) => {
                let in_order = same && base == s.seq;
                let next = if in_order { s.value.as_ref().and_then(|v| apply(v, &ops, false)) } else { None };
                if next.is_none() {
                    s.link = Link::Reconnecting;
                    if in_order {
                        s.lose_place();
                    } else if first {
                        s.cursor = None;
                    } // a cursor that failed once is not used again
                    return self.subscribe(alias, if in_order { Reason::BadDelta } else { Reason::Gap }, attempt + 1, !in_order, None);
                }
                next
            }
        };
        let calm = first && matches!(s.reason, Reason::Open | Reason::Lost | Reason::Params); // R13
        s.fresh = false;
        s.again = false;
        s.lists = settles.is_some();
        s.error = None;
        if s.link != Link::Polling {
            s.link = Link::Live;
        }
        if calm || (!snapshot && !old) {
            s.attempt = 0;
        }
        if !old {
            s.value = value;
            s.epoch = Some(epoch.clone());
            s.seq = seq;
            s.seen = Some(At { epoch: epoch.clone(), seq });
            s.cursor = cursor;
        }
        let now = s.seq; // from here the epoch of the source is `epoch`
        for p in self.writes(alias).cloned().collect::<Vec<_>>() {
            let id = p.mutation.action_id.as_str();
            let listed = settles.iter().flatten().find(|x| x.action_id == id);
            if listed.is_some_and(|l| l.pending) {
                let p = self.find(id).expect("write");
                p.held = p.tries;
                p.epoch = Some(Some(epoch.clone()));
            }
            // R9: the host has it, so it does not count
            else if let Some(l) = listed {
                // R1
                self.learn(id, l.revision.clone());
                self.finish(id, if l.error.is_some() { Outcome::Rejected } else { Outcome::Confirmed }, l.error.clone(), None);
            } else if p.status != Status::Waiting {
                continue;
            } else if p.at.as_ref().is_some_and(|a| a.epoch == epoch && a.seq <= now) {
                self.finish(id, Outcome::Confirmed, None, None);
            }
            // R2
            else if let Some(after) = p.after {
                if first && snapshot && !behind && sub > after {
                    self.finish(id, Outcome::Confirmed, None, None);
                }
            }
            // R3
            else if stale(&p, p.at.as_ref(), Some(&epoch)) {
                self.requeue(id);
            } // R5
        }
        if behind && self.writes(alias).any(|p| p.after.is_some()) {
            self.subscribe(alias, Reason::Settle, attempt + 1, false, None);
        }
        // R3: the replica is behind
        else if again {
            self.read(alias);
        }
    }

    fn result(&mut self, id: &str, r: MutationResult) {
        let Some(p) = self.find(id).filter(|p| matches!(p.status, Status::Sending | Status::Unknown)) else { return }; // a frame already ended it
        let (target, applied) = (p.mutation.target.clone(), r.outcome == Reply::Applied);
        if r.outcome == Reply::Unknown {
            p.status = Status::Unknown;
            self.timer(id);
            if let Some(a) = target.filter(|a| self.on(Some(a)).is_some_and(|s| s.done)) {
                self.read(&a);
            } // R5: a one-shot source must give the new epoch, because H9 refuses the old one
            return;
        }
        if r.outcome == Reply::Rejected {
            let error = r.error.unwrap_or(Err { code: "REJECTED".into(), message: String::new(), retryable: None, details: None });
            return self.finish(id, Outcome::Rejected, Some(error), r.current);
        }
        self.learn(id, r.revision);
        let (at, no_proof) = (r.at.filter(|_| applied), if applied { Outcome::Sent } else { Outcome::Queued });
        let p = self.find(id).expect("write").clone();
        match self.on(target.as_deref()) {
            None => self.finish(id, no_proof, None, None),
            Some(s) if at.as_ref().is_some_and(|a| Some(&a.epoch) == s.epoch.as_ref() && a.seq <= s.seq) => {
                self.finish(id, Outcome::Confirmed, None, None)
            } // R2
            Some(s) if stale(&p, at.as_ref(), s.seen.as_ref().map(|x| x.epoch.as_str())) => self.requeue(id), // R5
            Some(s) if !s.fatal && (at.is_some() || s.lists || (applied && r.read_your_writes)) => {
                let after = (at.is_none() && !s.lists).then_some(s.sub); // the guard proves the promise of R3
                let done = s.done;
                let p = self.find(id).expect("write");
                p.status = Status::Waiting;
                p.at = at;
                p.after = after;
                self.timer(id);
                if after.is_some() || done {
                    self.read(&target.expect("target"));
                } // R3, or a source that sends no more frames
            }
            Some(_) => self.finish(id, no_proof, None, None), // R4
        }
    }
    /// R9
    fn timeout(&mut self, id: &str) {
        let attempts = self.st.limits.attempts;
        let Some(p) = self.find(id) else { return };
        let (status, target) = (p.status, p.mutation.target.clone());
        let s = self.on(target.as_deref());
        let (closed, broken) = (s.is_some_and(Source::closed), s.is_some_and(|s| s.fresh && s.reason == Reason::Lost));
        let p = self.find(id).expect("write");
        if status == Status::Sending || (status == Status::Queued && !closed) {
            p.armed = false;
            return;
        }
        let held = if status != Status::Queued && broken { p.tries + 1 } else { p.held }; // no connection, so this attempt does not count
        if p.tries + 1 - held >= attempts {
            return self.give_up(id);
        }
        p.tries += 1;
        p.held = held;
        if status == Status::Unknown {
            p.status = Status::Queued;
            return;
        }
        self.timer(id);
        if status == Status::Queued {
            return;
        }
        let alias = target.expect("target");
        let head = self.writes(&alias).find(|p| p.status == Status::Waiting).is_some_and(|p| p.mutation.action_id == id);
        let s = self.src(&alias);
        if !s.fresh || s.done || (head && s.reason != Reason::Lost) {
            let lists = s.lists;
            self.subscribe(&alias, Reason::Settle, 0, lists, None);
        } // only the oldest write can replace a read that has no answer
    }
}
/// One event changes the state. The shell runs the effects.
pub fn reduce(state: &mut State, event: Event) -> Vec<Effect> {
    let mut x = Step { st: state, fx: vec![] };
    match event {
        Event::Open { sources, local, limits } => x.open(sources, local, limits),
        Event::Frame { alias, sub, frame } => x.frame(&alias, sub, frame),
        Event::Mutate { mutation, optimistic } => {
            // R12: the only event that creates an action
            let known = x
                .on(mutation.target.as_deref())
                .and_then(|s| x.st.own.get(&s.r#ref.source))
                .is_some_and(|o| o.edits.iter().any(|e| e.id == mutation.action_id));
            if !known && x.find(&mutation.action_id).is_none() {
                x.st.pending.push(Pending {
                    mutation,
                    ops: optimistic.unwrap_or_default(),
                    status: Status::Queued,
                    tries: 0,
                    held: 0,
                    armed: false,
                    cancel: vec![],
                    epoch: None,
                    at: None,
                    after: None,
                    revision: None,
                });
            }
        }
        Event::Result { action_id, result } => x.result(&action_id, result),
        Event::Timer { action_id } => x.timeout(&action_id),
        Event::Params { alias, params } => {
            if x.st.sources.contains_key(&alias) {
                x.query(&alias, params);
            }
        }
        Event::Local { ops } => {
            if let Some(v) = apply(&x.st.local, &ops, false) {
                x.st.local = v.clone();
                x.fx.push(Effect::Persist { value: v });
            }
        }
    }
    x.pump();
    x.fx
}
/// The confirmed value with every pending overlay on top. An overlay that no longer fits is skipped and flagged.
pub fn view(state: &State) -> Value {
    let (mut data, mut links, mut bad) = (Obj::new(), Obj::new(), HashSet::new());
    data.insert("local".into(), state.local.clone());
    for (alias, s) in &state.sources {
        links.insert(alias.clone(), json!({ "state": s.link, "done": s.done, "error": s.error }));
        let Some(mut v) = s.value.clone() else { continue };
        for p in state.pending.iter().filter(|p| p.mutation.target.as_deref() == Some(alias)) {
            match apply(&v, &p.ops, true) {
                Some(n) => v = n,
                None => {
                    bad.insert(p.mutation.action_id.clone());
                }
            }
        }
        data.insert(alias.clone(), v);
    }
    let pending: Vec<Value> = state
        .pending
        .iter()
        .map(|p| json!({ "actionId": p.mutation.action_id, "status": p.status, "unplaced": bad.contains(&p.mutation.action_id) }))
        .collect();
    json!({ "data": data, "links": links, "pending": pending })
}
