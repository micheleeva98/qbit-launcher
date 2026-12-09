//! Crash-safe JSON files in the config folder.
//!
//! A plain `fs::write` that is cut off (crash, power loss) leaves half a file,
//! and the next start would read it as empty and then overwrite it, losing
//! the library. So: write to `name.tmp`, keep the last good file as
//! `name.bak`, then rename over the real file. On read, a broken file falls
//! back to the `.bak`, and is set aside (never overwritten) for inspection.

use serde::Serialize;
use serde::de::DeserializeOwned;
use std::path::{Path, PathBuf};

fn with_suffix(p: &Path, suffix: &str) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

pub fn write_bytes(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = with_suffix(path, ".tmp");
    {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    if path.is_file() {
        // keep the previous good version; failure here isn't fatal
        let _ = std::fs::copy(path, with_suffix(path, ".bak"));
    }
    // On Windows, Rust's rename replaces an existing file (MoveFileEx). It
    // fails while another program (antivirus, search indexer, backup) has the
    // file open: retry for a moment, then write in place rather than lose
    // the change.
    let mut last = None;
    for attempt in 0..6 {
        match std::fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
        std::thread::sleep(std::time::Duration::from_millis(50 << attempt.min(3)));
    }
    let direct = std::fs::write(path, bytes);
    let _ = std::fs::remove_file(&tmp);
    direct.map_err(|e| last.unwrap_or(e))
}

pub fn write_json<T: Serialize + ?Sized>(path: &Path, value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    write_bytes(path, json.as_bytes()).map_err(|e| e.to_string())
}

/// Files that were broken and were restored from their backup this session
/// (shown by the health check).
pub static RESTORED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// None: no file yet (or nothing readable at all).
pub fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let parse = |p: &Path| -> Result<Option<T>, ()> {
        match std::fs::read_to_string(p) {
            Ok(s) => serde_json::from_str(&s).map(Some).map_err(|_| ()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(()),
        }
    };
    match parse(path) {
        Ok(v) => v,
        Err(()) => {
            // Broken: keep it aside so the next save can't destroy it, then
            // use the last good copy.
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let _ = std::fs::copy(path, with_suffix(path, &format!(".broken-{ts}")));
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if let Ok(mut r) = RESTORED.lock() {
                if !r.contains(&name) {
                    r.push(name);
                }
            }
            parse(&with_suffix(path, ".bak")).ok().flatten()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("qbl-store-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn roundtrip_and_backup() {
        let d = dir("rt");
        let p = d.join("x.json");
        assert_eq!(read_json::<Vec<i32>>(&p), None);
        write_json(&p, &vec![1]).unwrap();
        write_json(&p, &vec![1, 2]).unwrap();
        assert_eq!(read_json::<Vec<i32>>(&p), Some(vec![1, 2]));
        assert_eq!(read_json::<Vec<i32>>(&with_suffix(&p, ".bak")), Some(vec![1]));
        assert!(!with_suffix(&p, ".tmp").exists());
    }

    #[test]
    fn broken_file_falls_back_to_backup_and_is_kept() {
        let d = dir("broken");
        let p = d.join("x.json");
        write_json(&p, &vec![1]).unwrap();
        write_json(&p, &vec![1, 2]).unwrap();
        std::fs::write(&p, b"[1, 2, 3").unwrap(); // cut off mid-write
        assert_eq!(read_json::<Vec<i32>>(&p), Some(vec![1]));
        let kept = std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".broken-"));
        assert!(kept);
    }
}
