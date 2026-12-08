//! Downloads started from the launcher: what movie each torrent is (kept in a
//! small JSON file), which file is the movie, how much of it is downloaded
//! contiguously from the start, and where it is on disk.

use crate::qbit::{TorrentFile, TorrentInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const TAG: &str = "qbit-launcher";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DownloadMeta {
    pub tmdb_id: Option<i64>,
    pub title: String,
    pub year: Option<i32>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    /// minutes (TMDB)
    pub runtime: Option<i64>,
    pub release_name: String,
    pub added_at: i64,
    /// Other files in the torrent were set to "do not download".
    pub focused: bool,
    /// Preferences at download time, used to pick tracks on Play.
    pub audio_language: Option<String>,
    pub subtitle_language: Option<String>,
    /// unix time of the first Play
    pub watched_at: Option<i64>,
    /// never auto-delete
    pub keep: bool,
    pub seed_stopped: bool,
    /// downloaded subtitle file
    pub subtitle_path: Option<String>,
    /// age rating at download time (e.g. "VM14")
    pub certification: Option<String>,
}

pub type MetaStore = HashMap<String, DownloadMeta>;

fn store_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("downloads.json"))
}

pub fn load(app: &AppHandle) -> MetaStore {
    store_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(app: &AppHandle, store: &MetaStore) {
    if let (Some(p), Ok(json)) = (store_path(app), serde_json::to_string_pretty(store)) {
        let _ = std::fs::write(p, json);
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MainFile {
    /// index for torrents/filePrio
    pub index: i64,
    pub name: String,
    pub size: i64,
    pub progress: f64,
    /// bytes downloaded without gaps from the start of the file (approx.:
    /// piece granularity)
    pub contiguous_bytes: i64,
    /// last piece of the file is there (MP4/MKV players often need the end)
    pub tail_done: bool,
    /// absolute path, if the file exists on this machine
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatus {
    pub hash: String,
    pub name: String,
    pub state: String,
    pub progress: f64,
    pub dlspeed: i64,
    pub eta: i64,
    pub size: i64,
    pub num_seeds: i64,
    pub paused: bool,
    pub complete: bool,
    pub meta: Option<DownloadMeta>,
    pub main_file: Option<MainFile>,
    /// Files other than the movie that are still set to download.
    pub other_file_ids: Vec<i64>,
}

const VIDEO_EXT: &[&str] = &["mkv", "mp4", "avi", "m4v", "mov", "wmv", "ts", "m2ts", "webm", "mpg", "mpeg"];

fn is_video(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| VIDEO_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn is_sample(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.contains("sample") || n.contains("trailer")
}

/// The movie file: largest video that isn't a sample, else largest file.
pub fn pick_main(files: &[TorrentFile]) -> Option<&TorrentFile> {
    files
        .iter()
        .filter(|f| is_video(&f.name) && !is_sample(&f.name))
        .max_by_key(|f| f.size)
        .or_else(|| files.iter().max_by_key(|f| f.size))
}

/// Contiguous bytes from the start of `file` and whether its last piece is done.
pub fn contiguous(file: &TorrentFile, pieces: &[u8]) -> (i64, bool) {
    if file.progress >= 1.0 {
        return (file.size, true);
    }
    let (Some(&a), Some(&b)) = (file.piece_range.first(), file.piece_range.get(1)) else {
        return (0, false);
    };
    if a < 0 || b < a || (b as usize) >= pieces.len() {
        return (0, false);
    }
    let n = (b - a + 1) as f64;
    let done = pieces[a as usize..=b as usize].iter().take_while(|&&s| s == 2).count() as f64;
    let bytes = ((done / n) * file.size as f64).round() as i64;
    (bytes.min(file.size), pieces[b as usize] == 2)
}

/// Where the file is on disk. qBittorrent may keep incomplete files in a
/// separate folder and/or with a ".!qB" suffix.
pub fn resolve_path(t: &TorrentInfo, file_name: &str, single_file: bool) -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if single_file && !t.content_path.is_empty() {
        candidates.push(PathBuf::from(&t.content_path));
    }
    for base in [&t.download_path, &t.save_path] {
        if !base.is_empty() {
            candidates.push(Path::new(base).join(file_name));
        }
    }
    for c in &candidates {
        if c.is_file() {
            return Some(c.to_string_lossy().into_owned());
        }
        let qb = PathBuf::from(format!("{}.!qB", c.to_string_lossy()));
        if qb.is_file() {
            return Some(qb.to_string_lossy().into_owned());
        }
    }
    None
}

pub fn status(t: &TorrentInfo, files: &[TorrentFile], pieces: &[u8], meta: Option<DownloadMeta>) -> DownloadStatus {
    let main = pick_main(files).map(|f| {
        let (contiguous_bytes, tail_done) = contiguous(f, pieces);
        MainFile {
            index: f.index.unwrap_or(0),
            name: f.name.clone(),
            size: f.size,
            progress: f.progress,
            contiguous_bytes,
            tail_done,
            path: resolve_path(t, &f.name, files.len() == 1),
        }
    });
    let other_file_ids = match &main {
        Some(m) => files
            .iter()
            .filter(|f| f.index != Some(m.index) && f.priority != 0)
            .filter_map(|f| f.index)
            .collect(),
        None => Vec::new(),
    };
    let s = t.state.as_str();
    DownloadStatus {
        hash: t.hash.clone(),
        name: t.name.clone(),
        state: t.state.clone(),
        progress: t.progress,
        dlspeed: t.dlspeed,
        eta: t.eta,
        size: t.size,
        num_seeds: t.num_seeds,
        paused: s.starts_with("paused") || s.starts_with("stopped"),
        complete: main.as_ref().map(|m| m.progress >= 1.0).unwrap_or(t.progress >= 1.0),
        meta,
        main_file: main,
        other_file_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(i: i64, name: &str, size: i64, range: [i64; 2], progress: f64) -> TorrentFile {
        TorrentFile { index: Some(i), name: name.into(), size, progress, priority: 1, piece_range: range.to_vec() }
    }

    #[test]
    fn picks_largest_non_sample_video() {
        let files = vec![
            file(0, "M/Sample/m-sample.mkv", 50, [0, 0], 0.0),
            file(1, "M/m.mkv", 900, [1, 9], 0.0),
            file(2, "M/extras.zip", 2000, [10, 30], 0.0),
            file(3, "M/m.nfo", 1, [31, 31], 0.0),
        ];
        assert_eq!(pick_main(&files).unwrap().index, Some(1));
        // No video at all: largest file.
        let files = vec![file(0, "a.iso", 10, [0, 0], 0.0), file(1, "b.iso", 20, [1, 1], 0.0)];
        assert_eq!(pick_main(&files).unwrap().index, Some(1));
    }

    #[test]
    fn contiguous_prefix_and_tail() {
        let f = file(0, "m.mkv", 1000, [0, 9], 0.3);
        // 3 done, then downloading, gap, last done
        let pieces = [2, 2, 2, 1, 0, 2, 0, 0, 0, 2];
        assert_eq!(contiguous(&f, &pieces), (300, true));
        let pieces = [0, 2, 2, 2, 2, 2, 2, 2, 2, 0];
        assert_eq!(contiguous(&f, &pieces), (0, false));
        // File starting mid-torrent
        let g = file(1, "m.mkv", 400, [2, 5], 0.5);
        assert_eq!(contiguous(&g, &[0, 0, 2, 2, 0, 0]), (200, false));
        // Complete file
        assert_eq!(contiguous(&file(0, "m.mkv", 5, [0, 0], 1.0), &[]), (5, true));
        // Bad ranges / no metadata
        assert_eq!(contiguous(&f, &[]), (0, false));
    }

    #[test]
    fn status_paused_and_other_files() {
        let t = TorrentInfo {
            hash: "h".into(),
            name: "M".into(),
            state: "stoppedDL".into(),
            progress: 0.1,
            dlspeed: 0,
            eta: 8640000,
            size: 1000,
            amount_left: 900,
            save_path: "/nonexistent".into(),
            download_path: String::new(),
            content_path: String::new(),
            tags: "qbit-launcher".into(),
            num_seeds: 3,
            added_on: 0,
        };
        let files = vec![file(0, "M/m.mkv", 900, [0, 8], 0.1), file(1, "M/sample.mkv", 100, [9, 9], 0.0)];
        let s = status(&t, &files, &[2, 0, 0, 0, 0, 0, 0, 0, 0, 0], None);
        assert!(s.paused);
        assert!(!s.complete);
        assert_eq!(s.other_file_ids, vec![1]);
        let m = s.main_file.unwrap();
        assert_eq!(m.contiguous_bytes, 100);
        assert_eq!(m.path, None);
    }

    #[test]
    fn resolves_incomplete_qb_suffix() {
        let dir = std::env::temp_dir().join(format!("qbl-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("M")).unwrap();
        std::fs::write(dir.join("M/m.mkv.!qB"), b"x").unwrap();
        let t = TorrentInfo {
            hash: "h".into(),
            name: "M".into(),
            state: "downloading".into(),
            progress: 0.0,
            dlspeed: 0,
            eta: 0,
            size: 1,
            amount_left: 1,
            save_path: "/elsewhere".into(),
            download_path: dir.to_string_lossy().into_owned(),
            content_path: String::new(),
            tags: String::new(),
            num_seeds: 0,
            added_on: 0,
        };
        let p = resolve_path(&t, "M/m.mkv", false).unwrap();
        assert!(p.ends_with("m.mkv.!qB"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
