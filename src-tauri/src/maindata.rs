//! qBittorrent's incremental `sync/maindata`: one request per poll returns
//! only what changed since the last one, for every torrent at once, plus the
//! free disk space and the connection status. Replaces a `torrents/info`
//! call per poll and a separate free-space call.

use crate::qbit::TorrentInfo;
use serde_json::{Map, Value};
use std::collections::HashMap;

#[derive(Default)]
pub struct Maindata {
    pub rid: i64,
    torrents: HashMap<String, Map<String, Value>>,
    server: Map<String, Value>,
}

impl Maindata {
    pub fn apply(&mut self, v: &Value) {
        if v.get("full_update").and_then(Value::as_bool) == Some(true) {
            self.torrents.clear();
            self.server.clear();
        }
        if let Some(rid) = v.get("rid").and_then(Value::as_i64) {
            self.rid = rid;
        }
        if let Some(t) = v.get("torrents").and_then(Value::as_object) {
            for (hash, patch) in t {
                let e = self.torrents.entry(hash.clone()).or_default();
                if let Some(p) = patch.as_object() {
                    for (k, v) in p {
                        e.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        if let Some(r) = v.get("torrents_removed").and_then(Value::as_array) {
            for h in r.iter().filter_map(Value::as_str) {
                self.torrents.remove(h);
            }
        }
        if let Some(s) = v.get("server_state").and_then(Value::as_object) {
            for (k, v) in s {
                self.server.insert(k.clone(), v.clone());
            }
        }
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn torrents(&self) -> Vec<TorrentInfo> {
        self.torrents_where(|_, _| true)
    }

    /// Only the torrents `keep(hash, tags)` wants are parsed (qBittorrent
    /// may hold hundreds that aren't the launcher's).
    pub fn torrents_where(&self, keep: impl Fn(&str, &str) -> bool) -> Vec<TorrentInfo> {
        self.torrents
            .iter()
            .filter(|(h, m)| keep(h, m.get("tags").and_then(Value::as_str).unwrap_or("")))
            .filter_map(|(h, m)| {
                let mut m = m.clone();
                m.insert("hash".into(), Value::String(h.clone()));
                serde_json::from_value(Value::Object(m)).ok()
            })
            .collect()
    }

    pub fn free_space(&self) -> Option<i64> {
        self.server.get("free_space_on_disk").and_then(Value::as_i64)
    }

    /// "connected", "firewalled" or "disconnected"
    pub fn connection(&self) -> Option<String> {
        self.server.get("connection_status").and_then(Value::as_str).map(String::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn merges_partial_updates_and_removals() {
        let mut m = Maindata::default();
        m.apply(&json!({
            "rid": 1, "full_update": true,
            "torrents": {
                "h1": {"name": "A", "state": "downloading", "progress": 0.1, "dlspeed": 10, "eta": 60, "size": 100, "tags": "qbit-launcher"},
                "h2": {"name": "B", "state": "stalledDL", "progress": 0.0, "dlspeed": 0, "eta": 8640000, "size": 50, "tags": ""}
            },
            "server_state": {"free_space_on_disk": 1000, "connection_status": "connected"}
        }));
        m.apply(&json!({"rid": 2, "torrents": {"h1": {"progress": 0.5}}, "torrents_removed": ["h2"], "server_state": {"connection_status": "disconnected"}}));
        assert_eq!(m.rid, 2);
        let t = m.torrents();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].hash, "h1");
        assert_eq!(t[0].progress, 0.5);
        assert_eq!(t[0].name, "A");
        assert_eq!(m.free_space(), Some(1000));
        assert_eq!(m.connection().as_deref(), Some("disconnected"));
        assert_eq!(m.torrents_where(|_, tags| tags.contains("qbit-launcher")).len(), 1);
        assert!(m.torrents_where(|h, _| h == "nope").is_empty());
        m.apply(&json!({"rid": 3, "full_update": true, "torrents": {}}));
        assert!(m.torrents().is_empty());
    }
}
