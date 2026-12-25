//! Connection settings. URL and username go in a JSON file in the app config
//! dir; the password (if remembered) goes in Windows Credential Manager.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const KEYRING_SERVICE: &str = "qbit-launcher";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    // qBittorrent connection
    pub url: String,
    pub username: String,
    pub remember_password: bool,
    // TMDB
    pub tmdb_key: String,
    /// TMDB language for titles and plots, e.g. "it-IT"
    pub tmdb_language: String,
    // Adding torrents
    /// Empty = qBittorrent's default
    pub save_path: String,
    pub category: String,
    // Release preferences (used to pick the best release)
    pub prefs: Prefs,
    // OpenSubtitles (password in Credential Manager)
    pub os_api_key: String,
    pub os_username: String,
    // Housekeeping
    /// Stop seeding launcher downloads once complete
    pub stop_seeding: bool,
    /// Delete a fully watched download this many days after its last Play; 0 = never
    pub delete_after_days: u32,
    /// When the save folder's disk has less than this many GB free, delete
    /// watched (not kept) downloads early, oldest first; 0 = off
    pub cleanup_min_free_gb: u32,
    /// A download with no seeds and no progress for this many minutes is
    /// replaced by the next-best release; 0 = off
    pub rescue_after_min: u32,
    /// qBittorrent's global download limit, KB/s (1 KB = 1000 bytes); 0 = unlimited
    pub max_download_kbs: u32,
    /// qBittorrent's global upload limit, KB/s; 0 = unlimited. Low but not
    /// near zero: peers send less to clients that upload nothing.
    pub max_upload_kbs: u32,
    /// Start qBittorrent if it isn't reachable
    pub auto_start_qbt: bool,
    /// Closing the window keeps the app running in the tray (cleanup, new
    /// episodes and the next-episode queue keep working)
    pub close_to_tray: bool,
    /// Start (in the tray) when Windows starts
    pub start_with_windows: bool,
    pub setup_done: bool,
    /// TV: when an episode is played, find and start the next one
    pub auto_next_episode: bool,
    /// App language: "en", "it" or "" (= system language)
    pub ui_language: String,
    /// Background theme: "auto" (by date), "off", or a theme key (see src/seasons.ts)
    pub background_theme: String,
    /// Animate the background even when Windows animations are off
    pub animate_backdrop: bool,
    /// Phone page: a small web server on the home network (see phone.rs)
    pub phone_page: bool,
    /// The secret in the phone page's address
    pub phone_key: String,
    /// Screen where Play on the phone page opens the player (screens::Screen id);
    /// empty = wherever Windows opens it
    pub player_screen: String,
    /// Bumped when defaults change, to move existing installs to the new ones once.
    #[serde(default)]
    pub defaults_version: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// ISO 639-1 code or "any"
    pub audio_language: String,
    /// ISO 639-1 code or "none"
    pub subtitle_language: String,
    /// "2160p" | "1080p" | "720p" | "any" (= highest allowed)
    pub resolution: String,
    /// "small" | "balanced" | "best" | "fastest"
    pub size_mode: String,
    /// GB, 0 = no limit
    pub max_size_gb: f64,
    // Advanced filters; see src/rank.ts for the meaning of each value.
    pub dynamic_range: String,
    pub codec: String,
    pub source: String,
    pub audio_format: String,
    pub bit_depth: String,
    pub min_seeds: u32,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            audio_language: "any".into(),
            subtitle_language: "none".into(),
            resolution: "1080p".into(),
            size_mode: "fastest".into(),
            max_size_gb: 0.0,
            dynamic_range: "prefer-sdr".into(),
            codec: "any".into(),
            source: "any".into(),
            audio_format: "any".into(),
            bit_depth: "any".into(),
            min_seeds: 0,
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            url: "http://localhost:8080".into(),
            username: "admin".into(),
            remember_password: true,
            tmdb_key: String::new(),
            tmdb_language: "it-IT".into(),
            save_path: String::new(),
            category: String::new(),
            prefs: Prefs::default(),
            os_api_key: String::new(),
            os_username: String::new(),
            stop_seeding: true,
            delete_after_days: 30,
            cleanup_min_free_gb: 0,
            rescue_after_min: 15,
            max_download_kbs: 0,
            max_upload_kbs: 100,
            auto_start_qbt: true,
            close_to_tray: false,
            start_with_windows: false,
            setup_done: false,
            auto_next_episode: true,
            ui_language: String::new(),
            background_theme: "auto".into(),
            animate_backdrop: true,
            phone_page: false,
            phone_key: String::new(),
            player_screen: String::new(),
            defaults_version: DEFAULTS_VERSION,
        }
    }
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join("settings.json"))
}

/// Portable mode: a file named `portable` (or `portable.txt`) next to the .exe, or
/// the `--portable` flag. Data then lives in a `data` folder next to the .exe.
pub fn portable_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_path_buf();
    let flag = std::env::args().any(|a| a == "--portable");
    if flag || dir.join("portable").exists() || dir.join("portable.txt").exists() {
        Some(dir.join("data"))
    } else {
        None
    }
}

/// Where settings, metadata and feedback are stored.
pub fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = match portable_dir() {
        Some(d) => d,
        None => app.path().app_config_dir().map_err(|e| e.to_string())?,
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// 1: size "fastest" and "prefer SDR" became the defaults (v0.6.1).
/// 2: closing the window quits the app; close to tray is opt-in (v0.12.0).
const DEFAULTS_VERSION: u32 = 2;

pub fn load(app: &AppHandle) -> Settings {
    let s: Settings = path(app).ok().and_then(|p| crate::store::read_json(&p)).unwrap_or_default();
    migrate(s)
}

/// Existing installs still on the old defaults move to the new ones, once.
fn migrate(mut s: Settings) -> Settings {
    if s.defaults_version < 1 {
        if s.prefs.size_mode == "balanced" {
            s.prefs.size_mode = "fastest".into();
        }
        if s.prefs.dynamic_range == "any" {
            s.prefs.dynamic_range = "prefer-sdr".into();
        }
    }
    if s.defaults_version < 2 {
        // close-to-tray was on by default in 0.9–0.11; nobody opted in on purpose yet
        s.close_to_tray = false;
    }
    s.defaults_version = DEFAULTS_VERSION;
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_defaults_move_once_custom_values_stay() {
        let old: Settings = serde_json::from_str(r#"{"prefs":{"sizeMode":"balanced","dynamicRange":"any"}}"#).unwrap();
        assert_eq!(old.defaults_version, 0);
        let m = migrate(old);
        assert_eq!(m.prefs.size_mode, "fastest");
        assert_eq!(m.prefs.dynamic_range, "prefer-sdr");
        let custom: Settings = serde_json::from_str(r#"{"prefs":{"sizeMode":"best","dynamicRange":"hdr"}}"#).unwrap();
        let m = migrate(custom);
        assert_eq!(m.prefs.size_mode, "best");
        assert_eq!(m.prefs.dynamic_range, "hdr");
        // after migration, a user going back to "balanced" keeps it
        let mut again = m.clone();
        again.prefs.size_mode = "balanced".into();
        assert_eq!(migrate(again).prefs.size_mode, "balanced");
        assert_eq!(Settings::default().defaults_version, DEFAULTS_VERSION);
    }

    #[test]
    fn old_installs_quit_on_close() {
        let s = migrate(Settings { close_to_tray: true, defaults_version: 1, ..Default::default() });
        assert!(!s.close_to_tray);
        assert_eq!(s.defaults_version, DEFAULTS_VERSION);
        // a choice made after the migration sticks
        let s = migrate(Settings { close_to_tray: true, defaults_version: 2, ..Default::default() });
        assert!(s.close_to_tray);
        assert!(!Settings::default().close_to_tray);
    }
}

pub fn save(app: &AppHandle, s: &Settings) -> Result<(), String> {
    crate::store::write_json(&path(app)?, s)
}

fn entry(s: &Settings) -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, &format!("{}|{}", s.url, s.username)).ok()
}

pub fn saved_password(s: &Settings) -> Option<String> {
    entry(s)?.get_password().ok()
}

pub fn store_password(s: &Settings, pw: &str) {
    if let Some(e) = entry(s) {
        let _ = e.set_password(pw);
    }
}

pub fn forget_password(s: &Settings) {
    if let Some(e) = entry(s) {
        let _ = e.delete_credential();
    }
}

const OS_SERVICE: &str = "qbit-launcher-opensubtitles";

fn os_entry(username: &str) -> Option<keyring::Entry> {
    keyring::Entry::new(OS_SERVICE, username).ok()
}

pub fn os_password(username: &str) -> Option<String> {
    os_entry(username)?.get_password().ok()
}

pub fn store_os_password(username: &str, pw: &str) {
    if let Some(e) = os_entry(username) {
        let _ = e.set_password(pw);
    }
}
