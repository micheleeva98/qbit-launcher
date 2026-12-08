//! Connection settings. URL and username go in a JSON file in the app config
//! dir; the password (if remembered) goes in Windows Credential Manager.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const KEYRING_SERVICE: &str = "qbit-launcher";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub url: String,
    pub username: String,
    pub remember_password: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { url: "http://localhost:8080".into(), username: "admin".into(), remember_password: true }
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
