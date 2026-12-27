//! The keyspace as a tree of key prefixes, with key counts and bytes per
//! level. Segments that look like ids collapse into one `*` level, so
//! `user:1`, `user:2`, … make one branch, not a million.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

use crate::pb;

/// Deepest level kept; deeper segments stay in the key's leaf.
const MAX_DEPTH: usize = 12;

#[derive(Default)]
struct Node {
    keys: u64,
    bytes: u64,
    types: HashMap<String, (u64, u64)>,
    children: HashMap<String, Node>,
    /// The largest keys that end at this level.
    leaves: BinaryHeap<Reverse<(u64, Vec<u8>, String)>>,
    leaf_keys: u64,
    leaf_bytes: u64,
    /// Keys that would have needed a child past `max_children`.
    overflow_keys: u64,
    overflow_bytes: u64,
    collapsed: bool,
}

pub struct Trie {
    delimiter: String,
    root: Node,
    max_children: usize,
    leaves_kept: usize,
}

/// Whether a key segment is an identifier rather than a name: all digits,
/// a uuid, a date, or a word with digits that is long enough to be generated.
pub fn looks_like_id(seg: &str) -> bool {
    if seg.is_empty() {
        return false;
    }
    if seg.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    let digits = seg.bytes().filter(u8::is_ascii_digit).count();
    let idish = seg
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'='));
    if !idish || digits == 0 {
        return false;
    }
    // "v2", "p99", "s3": short names with a digit stay names.
    seg.len() >= 6
}

impl Trie {
    pub fn new(delimiter: &str) -> Trie {
        Trie {
            delimiter: if delimiter.is_empty() {
                ":".into()
            } else {
                delimiter.into()
            },
            root: Node::default(),
            max_children: 2_000,
            leaves_kept: 200,
        }
    }

    pub fn keys(&self) -> u64 {
        self.root.keys
    }

    pub fn bytes(&self) -> u64 {
        self.root.bytes
    }

    pub fn insert(&mut self, key: &[u8], ty: &str, bytes: u64) {
        let text = String::from_utf8_lossy(key);
        let mut segs: Vec<&str> = text.split(self.delimiter.as_str()).collect();
        segs.pop(); // the last segment names the key, not a level
        segs.truncate(MAX_DEPTH);
        let (max_children, leaves_kept) = (self.max_children, self.leaves_kept);
        let mut node = &mut self.root;
        let mut depth = 0;
        loop {
            node.keys += 1;
            node.bytes += bytes;
            let t = node.types.entry(ty.to_string()).or_default();
            t.0 += 1;
            t.1 += bytes;
            let Some(seg) = segs.get(depth) else { break };
            let collapse = looks_like_id(seg);
            let name = if collapse { "*" } else { *seg };
            if !node.children.contains_key(name) && node.children.len() >= max_children {
                node.overflow_keys += 1;
                node.overflow_bytes += bytes;
                return;
            }
            node = node.children.entry(name.to_string()).or_default();
            node.collapsed = collapse;
            depth += 1;
        }
        node.leaf_keys += 1;
        node.leaf_bytes += bytes;
        node.leaves
            .push(Reverse((bytes, key.to_vec(), ty.to_string())));
        if node.leaves.len() > leaves_kept {
            node.leaves.pop();
        }
    }

    fn find(&self, path: &[String]) -> Option<&Node> {
        let mut node = &self.root;
        for seg in path {
            node = node.children.get(seg)?;
        }
        Some(node)
    }

    /// The tree below `path`, `depth` levels deep, at most `limit` children
    /// and keys per level, largest first.
    pub fn view(&self, path: &[String], depth: u32, limit: usize) -> Option<pb::TreeNode> {
        let node = self.find(path)?;
        let name = path.last().cloned().unwrap_or_default();
        Some(render(node, name, path.to_vec(), depth, limit.max(1)))
    }
}

fn render(node: &Node, name: String, path: Vec<String>, depth: u32, limit: usize) -> pb::TreeNode {
    let by_bytes = node.bytes > 0;
    let mut children: Vec<(&String, &Node)> = node.children.iter().collect();
    children.sort_by(|a, b| {
        let (ka, kb) = if by_bytes {
            (a.1.bytes, b.1.bytes)
        } else {
            (a.1.keys, b.1.keys)
        };
        kb.cmp(&ka).then_with(|| a.0.cmp(b.0))
    });
    let mut leaves: Vec<&(u64, Vec<u8>, String)> = node.leaves.iter().map(|r| &r.0).collect();
    leaves.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut shown_keys = 0;
    let mut shown_bytes = 0;
    let child_views = if depth == 0 {
        Vec::new()
    } else {
        children
            .iter()
            .take(limit)
            .map(|(n, c)| {
                shown_keys += c.keys;
                shown_bytes += c.bytes;
                let mut p = path.clone();
                p.push((*n).clone());
                render(c, (*n).clone(), p, depth - 1, limit)
            })
            .collect()
    };
    let leaf_views: Vec<pb::KeyLeaf> = if depth == 0 {
        Vec::new()
    } else {
        leaves
            .iter()
            .take(limit)
            .map(|(b, k, t)| {
                shown_keys += 1;
                shown_bytes += b;
                pb::KeyLeaf {
                    key: k.clone(),
                    bytes: *b,
                    r#type: t.clone(),
                }
            })
            .collect()
    };
    let mut types: Vec<pb::TypeCount> = node
        .types
        .iter()
        .map(|(t, (k, b))| pb::TypeCount {
            r#type: t.clone(),
            keys: *k,
            bytes: *b,
        })
        .collect();
    types.sort_by(|a, b| b.bytes.cmp(&a.bytes).then(b.keys.cmp(&a.keys)));
    pb::TreeNode {
        name,
        path,
        keys: node.keys,
        bytes: node.bytes,
        children: child_views,
        leaves: leaf_views,
        other_keys: if depth == 0 {
            0
        } else {
            node.keys - shown_keys
        },
        other_bytes: if depth == 0 {
            0
        } else {
            node.bytes - shown_bytes
        },
        types,
        collapsed: node.collapsed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_collapse_names_do_not() {
        for id in [
            "42",
            "2026-12-28",
            "a1b2c3d4",
            "550e8400-e29b-41d4-a716-446655440000",
            "user123",
        ] {
            assert!(looks_like_id(id), "{id}");
        }
        for name in ["user", "settings", "v2", "p99", "s3", "", "a b"] {
            assert!(!looks_like_id(name), "{name}");
        }
    }

    #[test]
    fn counts_bytes_and_views() {
        let mut t = Trie::new(":");
        for i in 0..1000 {
            t.insert(format!("user:{i}:profile").as_bytes(), "hash", 100);
        }
        t.insert(b"config", "string", 10);
        t.insert(b"session:abc", "string", 5);
        assert_eq!((t.keys(), t.bytes()), (1002, 100_015));
        let root = t.view(&[], 2, 10).unwrap();
        assert_eq!(root.children[0].name, "user");
        let star = &root.children[0].children[0];
        assert_eq!(
            (star.name.as_str(), star.collapsed, star.keys),
            ("*", true, 1000)
        );
        assert_eq!(root.leaves.len(), 1, "config ends at the root");
        assert_eq!(root.other_keys, 0);
        let user = t.view(&["user".into(), "*".into()], 1, 3).unwrap();
        assert_eq!(user.leaves.len(), 3);
        assert_eq!(user.other_keys, 997);
        assert!(t.view(&["nope".into()], 1, 1).is_none());
    }

    #[test]
    fn too_many_children_overflow_but_still_count() {
        let mut t = Trie::new(":");
        t.max_children = 2;
        for name in ["a", "b", "c", "d"] {
            t.insert(format!("{name}:k").as_bytes(), "string", 1);
        }
        let root = t.view(&[], 1, 10).unwrap();
        assert_eq!(root.keys, 4);
        assert_eq!(root.children.len(), 2);
        assert_eq!(root.other_keys, 2);
    }
}
