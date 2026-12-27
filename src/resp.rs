//! RESP replies as protobuf values and as text.

use redis::Value;

use crate::pb;

pub fn to_pb(v: &Value) -> pb::RespValue {
    use pb::resp_value::Kind;
    let kind = match v {
        Value::Nil => Kind::Null(true),
        Value::Int(n) => Kind::Integer(*n),
        Value::BulkString(b) => Kind::Bulk(b.clone()),
        Value::SimpleString(s) => Kind::Simple(s.clone()),
        Value::Okay => Kind::Simple("OK".into()),
        Value::VerbatimString { text, .. } => Kind::Bulk(text.clone().into_bytes()),
        Value::Double(d) => Kind::Double(*d),
        Value::Boolean(b) => Kind::Boolean(*b),
        Value::Array(a) | Value::Set(a) => Kind::Array(pb::RespArray {
            items: a.iter().map(to_pb).collect(),
        }),
        Value::Push { data, .. } => Kind::Array(pb::RespArray {
            items: data.iter().map(to_pb).collect(),
        }),
        Value::Map(m) => Kind::Map(pb::RespMap {
            pairs: m
                .iter()
                .map(|(k, v)| pb::RespPair {
                    key: Some(to_pb(k)),
                    value: Some(to_pb(v)),
                })
                .collect(),
        }),
        Value::Attribute { data, .. } => return to_pb(data),
        Value::ServerError(e) => Kind::Error(server_error_text(e)),
        Value::BigNumber(n) => Kind::Simple(format!("{n:?}")),
        _ => Kind::Simple(format!("{v:?}")),
    };
    pb::RespValue { kind: Some(kind) }
}

fn server_error_text(e: &redis::ServerError) -> String {
    match e.details() {
        Some(d) => format!("{} {d}", e.code()),
        None => e.code().to_string(),
    }
}

/// An error reply from the server, as the text Redis would print.
pub fn error_text(e: &redis::RedisError) -> String {
    match (e.code(), e.detail()) {
        (Some(c), Some(d)) => format!("{c} {d}"),
        (Some(c), None) => c.to_string(),
        _ => e.to_string(),
    }
}

/// Whether the error came from the server (a reply), not the connection.
pub fn is_reply(e: &redis::RedisError) -> bool {
    e.code().is_some()
}

pub fn bytes(v: &Value) -> Option<Vec<u8>> {
    match v {
        Value::BulkString(b) => Some(b.clone()),
        Value::SimpleString(s) => Some(s.clone().into_bytes()),
        Value::VerbatimString { text, .. } => Some(text.clone().into_bytes()),
        Value::Okay => Some(b"OK".to_vec()),
        Value::Int(n) => Some(n.to_string().into_bytes()),
        Value::Double(d) => Some(d.to_string().into_bytes()),
        _ => None,
    }
}

pub fn text(v: &Value) -> Option<String> {
    bytes(v).map(|b| String::from_utf8_lossy(&b).into_owned())
}

pub fn int(v: &Value) -> Option<i64> {
    match v {
        Value::Int(n) => Some(*n),
        other => text(other)?.trim().parse().ok(),
    }
}

pub fn items(v: &Value) -> &[Value] {
    match v {
        Value::Array(a) | Value::Set(a) => a,
        _ => &[],
    }
}

/// A reply as indented text, the way redis-cli shows it.
pub fn render(v: &Value) -> String {
    fn go(v: &Value, indent: usize, out: &mut String) {
        match v {
            Value::Array(a) | Value::Set(a) if !a.is_empty() => {
                for (i, x) in a.iter().enumerate() {
                    if i > 0 {
                        out.push('\n');
                        out.push_str(&" ".repeat(indent));
                    }
                    let label = format!("{}) ", i + 1);
                    out.push_str(&label);
                    go(x, indent + label.len(), out);
                }
            }
            Value::Map(m) if !m.is_empty() => {
                for (i, (k, x)) in m.iter().enumerate() {
                    if i > 0 {
                        out.push('\n');
                        out.push_str(&" ".repeat(indent));
                    }
                    let label = format!("{}: ", text(k).unwrap_or_default());
                    out.push_str(&label);
                    go(x, indent + label.len(), out);
                }
            }
            Value::Array(_) | Value::Set(_) | Value::Map(_) => out.push_str("(empty)"),
            Value::Nil => out.push_str("(nil)"),
            Value::Int(n) => out.push_str(&format!("(integer) {n}")),
            Value::ServerError(e) => out.push_str(&format!("(error) {}", server_error_text(e))),
            other => match text(other) {
                Some(t) => out.push_str(&format!("{t:?}")),
                None => out.push_str(&format!("{other:?}")),
            },
        }
    }
    let mut out = String::new();
    go(v, 0, &mut out);
    out
}
