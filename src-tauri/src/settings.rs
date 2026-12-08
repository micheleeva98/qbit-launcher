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
    pub add_stopped: bool,
    // Search defaults
    /// ISO 639-1 codes pre-selected in the language filter
    pub preferred_languages: Vec<String>,
    pub hide_cam: bool,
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
            add_stopped: false,
            preferred_languages: Vec::new(),
            hide_cam: true,
        }
    }
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    std::fs::write(path(app)?, json).map_err(|e| e.to_string())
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
