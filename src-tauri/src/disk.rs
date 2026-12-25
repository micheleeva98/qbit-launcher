//! Free space on the drives a download really uses.
//!
//! qBittorrent's `free_space_on_disk` is only about its *default* save
//! folder. The launcher's own Save folder can be on another drive, and
//! unfinished downloads can be kept on yet another one.

use crate::qbit::{FolderPrefs, QbitClient};
use crate::{AppState, library};
use serde::Serialize;
use std::path::Path;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    /// "D:", or the whole folder when the path has no drive letter
    pub name: String,
    pub free: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSpace {
    /// where finished downloads go; None = unknown
    pub save: Option<Drive>,
    /// where qBittorrent keeps unfinished downloads, if that's another drive
    pub unfinished: Option<Drive>,
}

impl DiskSpace {
    /// The drive that fills up first.
    pub fn tightest(&self) -> Option<i64> {
        self.save.iter().chain(&self.unfinished).map(|d| d.free).min()
    }
}

/// qBittorrent's folder options and when they were read.
pub type PrefsCache = Option<(Instant, String, FolderPrefs)>;

const PREFS_TTL: Duration = Duration::from_secs(60);

/// `default_free`: qBittorrent's own figure (its default save folder).
pub async fn space(state: &AppState, c: &QbitClient, save_path: &str, default_free: Option<i64>) -> DiskSpace {
    let prefs = {
        let mut cache = state.folder_prefs.lock().await;
        match &*cache {
            Some((at, url, p)) if at.elapsed() < PREFS_TTL && url == c.base_url() => p.clone(),
            _ => match c.folder_prefs().await {
                Ok(p) => {
                    *cache = Some((Instant::now(), c.base_url().to_string(), p.clone()));
                    p
                }
                Err(_) => FolderPrefs::default(),
            },
        }
    };
    let local = library::is_local(c.base_url());
    let save_path = save_path.trim().to_string();
    // a network or sleeping drive can take a while to answer
    tokio::task::spawn_blocking(move || resolve(&save_path, &prefs, default_free, |p| if local { free_at(p) } else { None }))
        .await
        .unwrap_or_default()
}

/// `lookup` measures a folder on this PC (None: can't, e.g. qBittorrent runs elsewhere).
fn resolve(save_path: &str, prefs: &FolderPrefs, default_free: Option<i64>, lookup: impl Fn(&str) -> Option<i64>) -> DiskSpace {
    // qBittorrent puts a relative folder inside its default one
    let save = if is_absolute(save_path) { save_path } else { prefs.save_path.as_str() };
    let free = |path: &str| {
        if path == prefs.save_path {
            return default_free;
        }
        lookup(path).or_else(|| if same_drive(path, &prefs.save_path) { default_free } else { None })
    };
    let drive = |path: &str| free(path).map(|free| Drive { name: drive_name(path), free });
    let temp = prefs.temp_path.as_str();
    let other = prefs.temp_path_enabled && is_absolute(temp) && !same_drive(temp, save);
    DiskSpace { save: drive(save), unfinished: if other { drive(temp) } else { None } }
}

/// Free bytes on the drive of `path`. The folder itself may not exist yet.
fn free_at(path: &str) -> Option<i64> {
    let dir = Path::new(path).ancestors().find(|p| p.is_dir())?;
    fs4::available_space(dir).ok().and_then(|b| i64::try_from(b).ok())
}

fn letter(path: &str) -> Option<char> {
    let mut c = path.chars();
    let l = c.next().filter(char::is_ascii_alphabetic)?;
    (c.next() == Some(':')).then(|| l.to_ascii_uppercase())
}

fn is_absolute(path: &str) -> bool {
    letter(path).is_some() || path.starts_with(['/', '\\'])
}

/// Only sure for drive letters.
fn same_drive(a: &str, b: &str) -> bool {
    a == b || letter(a).is_some_and(|l| Some(l) == letter(b))
}

fn drive_name(path: &str) -> String {
    letter(path).map_or_else(|| path.to_string(), |l| format!("{l}:"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: i64 = 1_000_000_000;

    fn prefs(save: &str, temp: Option<&str>) -> FolderPrefs {
        FolderPrefs { save_path: save.into(), temp_path_enabled: temp.is_some(), temp_path: temp.unwrap_or("C:/temp").into() }
    }

    fn pc(path: &str) -> Option<i64> {
        match letter(path)? {
            'C' => Some(23 * GB),
            'D' => Some(71 * GB),
            _ => None,
        }
    }

    fn drive(name: &str, gb: i64) -> Option<Drive> {
        Some(Drive { name: name.into(), free: gb * GB })
    }

    #[test]
    fn save_folder_on_another_drive_than_qbittorrents_default() {
        let s = resolve(r"D:\Movies & TV\DA VEDERE", &prefs("C:/Users/me/Downloads", None), Some(23 * GB), pc);
        assert_eq!(s, DiskSpace { save: drive("D:", 71), unfinished: None });
    }

    #[test]
    fn unfinished_downloads_on_another_drive_count_too() {
        let s = resolve(r"D:\Movies", &prefs("C:/dl", Some("C:/dl/temp")), Some(23 * GB), pc);
        assert_eq!(s, DiskSpace { save: drive("D:", 71), unfinished: drive("C:", 23) });
        assert_eq!(s.tightest(), Some(23 * GB));
        // same drive: nothing extra to say
        assert_eq!(resolve("d:/Movies", &prefs("C:/dl", Some(r"D:\temp")), Some(23 * GB), pc).unfinished, None);
    }

    #[test]
    fn no_save_folder_uses_qbittorrents_figure() {
        for p in ["", "Movies"] {
            assert_eq!(resolve(p, &prefs("C:/dl", None), Some(5 * GB), pc).save, drive("C:", 5));
        }
        // even when its options couldn't be read
        assert_eq!(resolve("", &FolderPrefs::default(), Some(5 * GB), pc).save.map(|d| d.free), Some(5 * GB));
    }

    #[test]
    fn unknown_rather_than_the_wrong_drive() {
        // qBittorrent on another machine: only its default drive is known
        let remote = |p: &str| resolve(p, &prefs("C:/dl", None), Some(5 * GB), |_| None).save;
        assert_eq!(remote("D:/Movies"), None);
        assert_eq!(remote("C:/Movies"), drive("C:", 5));
    }

    #[test]
    fn measures_a_folder_that_does_not_exist_yet() {
        let p = std::env::temp_dir().join("qbl-not-there").join("deeper");
        assert!(free_at(&p.to_string_lossy()).is_some_and(|b| b > 0));
    }
}
