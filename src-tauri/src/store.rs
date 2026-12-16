//! Safe writes to the journal home, shared by the desktop app and the MCP server.
//!
//! Both programs read-modify-write drawings/<SYMBOL>.json. Every such write holds an exclusive lock
//! on `<file>.lock`, writes a uniquely named temp file and renames it into place. The app's save is a
//! three-way merge (by drawing id) against the version it last read, so changes made from outside in
//! the meantime (an agent's proposal or removal, a git pull) are kept, not overwritten.

use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

fn sibling(p: &Path, suffix: &str) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

/// Writes `content` to `p` atomically (unique temp file, fsync, rename).
pub fn atomic_write(p: &Path, content: &str) -> Result<(), String> {
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    let tmp = sibling(p, &format!(".{}-{nanos}.tmp", std::process::id()));
    let res = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(content.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, p)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res.map_err(|e| e.to_string())
}

/// Runs `f` while holding an exclusive lock for `p` (released when `f` returns).
pub fn locked<T>(p: &Path, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let lock = fs::OpenOptions::new().create(true).truncate(false).write(true).open(sibling(p, ".lock")).map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| format!("cannot lock {}: {e}", p.display()))?;
    let out = f();
    let _ = lock.unlock();
    out
}

fn read_opt(p: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn drawings(doc: &Value) -> Vec<Value> {
    doc["drawings"].as_array().cloned().unwrap_or_default()
}

fn by_id(list: &[Value]) -> HashMap<String, &Value> {
    list.iter().filter_map(|d| Some((d["id"].as_str()?.to_string(), d))).collect()
}

/// Three-way merge of drawings documents by id. `local` wins where both changed a drawing.
pub fn merge3(base: Option<&str>, local: &str, theirs: &str) -> Result<String, String> {
    let mut out: Value = serde_json::from_str(local).map_err(|e| format!("local drawings are not JSON: {e}"))?;
    let local_list = drawings(&out);
    let base_list = base.and_then(|b| serde_json::from_str::<Value>(b).ok()).map(|v| drawings(&v)).unwrap_or_default();
    let theirs_list = match serde_json::from_str::<Value>(theirs) {
        Ok(v) if v["drawings"].is_array() => drawings(&v),
        _ => return Ok(local.to_string()), // broken or not a drawings file: ours replaces it
    };
    let (b, t, l) = (by_id(&base_list), by_id(&theirs_list), by_id(&local_list));
    let mut merged = Vec::new();
    for d in &local_list {
        let Some(id) = d["id"].as_str() else {
            merged.push(d.clone());
            continue;
        };
        let unchanged_here = b.get(id).is_some_and(|x| *x == d);
        match t.get(id) {
            None if unchanged_here => {}                                   // deleted outside
            Some(x) if unchanged_here => merged.push((*x).clone()),       // changed outside (or not at all)
            _ => merged.push(d.clone()),                                   // ours
        }
    }
    for d in &theirs_list {
        if let Some(id) = d["id"].as_str() {
            if !l.contains_key(id) && !b.contains_key(id) {
                merged.push(d.clone()); // added outside
            }
        }
    }
    out["drawings"] = Value::Array(merged);
    serde_json::to_string_pretty(&out).map_err(|e| e.to_string())
}

/// The app's save. `seen` is the file as the app last read or wrote it; if the file changed since,
/// `local` is merged with it against `base` (the app's own serialization of what it loaded, so
/// fields the app fills in on load don't count as local edits). Returns what was written.
pub fn save_drawings(p: &Path, local: &str, base: Option<&str>, seen: Option<&str>) -> Result<String, String> {
    locked(p, || {
        let theirs = read_opt(p)?;
        let content = match theirs {
            Some(t) if Some(t.as_str()) != seen && t != local => merge3(base, local, &t)?,
            _ => local.to_string(),
        };
        atomic_write(p, &content)?;
        Ok(content)
    })
}

/// Read-modify-write of a drawings document under the lock (used by the MCP server).
/// A missing file starts as `{}`; a file that is not valid JSON is left alone (error).
pub fn update_doc<T>(p: &Path, f: impl FnOnce(&mut Value) -> Result<T, String>) -> Result<T, String> {
    locked(p, || {
        let mut doc = match read_opt(p)? {
            Some(raw) => serde_json::from_str(&raw).map_err(|e| format!("{} is not valid JSON ({e}); not touching it", p.display()))?,
            None => serde_json::json!({}),
        };
        let out = f(&mut doc)?;
        atomic_write(p, &serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?)?;
        Ok(out)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc(items: &[(&str, i64)]) -> String {
        json!({ "drawings": items.iter().map(|(id, v)| json!({ "id": id, "v": v })).collect::<Vec<_>>() }).to_string()
    }
    fn ids(s: &str) -> Vec<(String, i64)> {
        drawings(&serde_json::from_str(s).unwrap()).iter().map(|d| (d["id"].as_str().unwrap().into(), d["v"].as_i64().unwrap())).collect()
    }

    #[test]
    fn merge_keeps_both_sides() {
        let base = doc(&[("a", 1), ("b", 1), ("c", 1), ("d", 1)]);
        // here: edit a, delete b, add x.   outside: edit c, delete d, add ai, and delete a (we edited a: ours wins)
        let local = doc(&[("a", 2), ("c", 1), ("d", 1), ("x", 1)]);
        let theirs = doc(&[("b", 1), ("c", 5), ("ai", 1)]);
        let m = merge3(Some(&base), &local, &theirs).unwrap();
        let want: Vec<(String, i64)> = [("a", 2), ("c", 5), ("x", 1), ("ai", 1)].iter().map(|(i, v)| (i.to_string(), *v)).collect();
        assert_eq!(ids(&m), want);
    }

    #[test]
    fn not_a_drawings_file_deletes_nothing() {
        let base = doc(&[("a", 1)]);
        assert_eq!(ids(&merge3(Some(&base), &base, "{}").unwrap()), vec![("a".into(), 1)]);
    }

    #[test]
    fn save_and_update_under_lock() {
        let dir = std::env::temp_dir().join(format!("cdstore-{}", std::process::id()));
        let p = dir.join("X.json");
        let _ = fs::remove_dir_all(&dir);
        // first save: no file yet
        let v1 = doc(&[("a", 1)]);
        assert_eq!(save_drawings(&p, &v1, None, None).unwrap(), v1);
        // an agent adds a drawing
        update_doc(&p, |d| {
            d["drawings"].as_array_mut().unwrap().push(json!({ "id": "ai", "v": 1 }));
            Ok(())
        })
        .unwrap();
        // the app saves an edit based on v1: the agent's drawing is kept
        let written = save_drawings(&p, &doc(&[("a", 2)]), Some(&v1), Some(&v1)).unwrap();
        assert_eq!(ids(&written), vec![("a".into(), 2), ("ai".into(), 1)]);
        // no temp files left behind
        let left: Vec<_> = fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).filter(|n| n.to_string_lossy().ends_with(".tmp")).collect();
        assert!(left.is_empty(), "{left:?}");
        let _ = fs::remove_dir_all(&dir);
    }
}
