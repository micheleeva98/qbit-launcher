mod qbit;
mod settings;
mod tmdb;

use qbit::{AddOptions, QbitClient, SearchPlugin, SearchResults};
use serde::Serialize;
use settings::Settings;
use std::collections::HashMap;
use tauri::{AppHandle, State};
use tmdb::{Tmdb, TmdbItem};
use tokio::sync::{Mutex, RwLock};

#[derive(Default)]
struct AppState {
    client: RwLock<Option<QbitClient>>,
    settings: RwLock<Option<Settings>>,
    /// key: "lang|tv|title|year" -> result (None = no match)
    tmdb_cache: Mutex<HashMap<String, Option<TmdbItem>>>,
}

type CmdResult<T> = Result<T, String>;

async fn client(state: &State<'_, AppState>) -> CmdResult<QbitClient> {
    state.client.read().await.clone().ok_or_else(|| "Not connected to qBittorrent".to_string())
}

async fn current_settings(app: &AppHandle, state: &State<'_, AppState>) -> Settings {
    if let Some(s) = state.settings.read().await.clone() {
        return s;
    }
    let s = settings::load(app);
    *state.settings.write().await = Some(s.clone());
    s
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredSettings {
    #[serde(flatten)]
    settings: Settings,
    has_saved_password: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Connected {
    version: String,
    url: String,
}

#[tauri::command]
async fn load_settings(app: AppHandle, state: State<'_, AppState>) -> CmdResult<StoredSettings> {
    let settings = current_settings(&app, &state).await;
    let has_saved_password = settings.remember_password && settings::saved_password(&settings).is_some();
    Ok(StoredSettings { settings, has_saved_password })
}

/// Save everything except the qBittorrent connection fields (those are
/// saved by `connect` once the login works).
#[tauri::command]
async fn save_settings(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> CmdResult<Settings> {
    let cur = current_settings(&app, &state).await;
    let lang_changed = cur.tmdb_language != settings.tmdb_language || cur.tmdb_key != settings.tmdb_key;
    let merged = Settings {
        url: cur.url,
        username: cur.username,
        remember_password: cur.remember_password,
        tmdb_key: settings.tmdb_key.trim().to_string(),
        tmdb_language: settings.tmdb_language.trim().to_string(),
        ..settings
    };
    settings::save(&app, &merged)?;
    *state.settings.write().await = Some(merged.clone());
    if lang_changed {
        state.tmdb_cache.lock().await.clear();
    }
    Ok(merged)
}

/// Connect and log in. `password: None` means "use the saved password".
#[tauri::command]
async fn connect(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    username: String,
    password: Option<String>,
    remember_password: bool,
) -> CmdResult<Connected> {
    let cur = current_settings(&app, &state).await;
    let s = Settings {
        url: url.trim().to_string(),
        username: username.trim().to_string(),
        remember_password,
        ..cur
    };
    let pw = match password {
        Some(p) => p,
        None => settings::saved_password(&s).unwrap_or_default(),
    };
    let mut c = QbitClient::new(&s.url).map_err(|e| e.to_string())?;
    let version = c.login(&s.username, &pw).await.map_err(|e| e.to_string())?;

    settings::save(&app, &s)?;
    if remember_password && !s.username.is_empty() {
        settings::store_password(&s, &pw);
    } else {
        settings::forget_password(&s);
    }
    *state.settings.write().await = Some(s);
    let url = c.base_url().to_string();
    *state.client.write().await = Some(c);
    Ok(Connected { version, url })
}

#[tauri::command]
async fn disconnect(state: State<'_, AppState>) -> CmdResult<()> {
    *state.client.write().await = None;
    Ok(())
}

#[tauri::command]
async fn list_plugins(state: State<'_, AppState>) -> CmdResult<Vec<SearchPlugin>> {
    client(&state).await?.search_plugins().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn search_start(
    state: State<'_, AppState>,
    pattern: String,
    plugins: String,
    category: String,
) -> CmdResult<i64> {
    client(&state).await?.search_start(&pattern, &plugins, &category).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn search_results(state: State<'_, AppState>, id: i64, offset: i64, limit: i64) -> CmdResult<SearchResults> {
    client(&state).await?.search_results(id, offset, limit).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn search_stop(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    client(&state).await?.search_stop(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn search_delete(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    client(&state).await?.search_delete(id).await.map_err(|e| e.to_string())
}

/// Add with the defaults from Settings; `downloader` is the plugin name.
#[tauri::command]
async fn add_torrent(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    downloader: Option<String>,
) -> CmdResult<()> {
    let s = current_settings(&app, &state).await;
    let opts = AddOptions {
        save_path: Some(s.save_path),
        category: Some(s.category),
        stopped: if s.add_stopped { Some(true) } else { None },
        downloader,
    };
    client(&state).await?.add_url(&url, &opts).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn tmdb_lookup(
    app: AppHandle,
    state: State<'_, AppState>,
    title: String,
    year: Option<i32>,
    is_tv: bool,
) -> CmdResult<Option<TmdbItem>> {
    let s = current_settings(&app, &state).await;
    let key = format!("{}|{}|{}|{:?}", s.tmdb_language, is_tv, title.to_lowercase(), year);
    if let Some(hit) = state.tmdb_cache.lock().await.get(&key) {
        return Ok(hit.clone());
    }
    let t = Tmdb::new(&s.tmdb_key, &s.tmdb_language).map_err(|e| e.to_string())?;
    let item = t.lookup(&title, year, is_tv).await.map_err(|e| e.to_string())?;
    state.tmdb_cache.lock().await.insert(key, item.clone());
    Ok(item)
}

#[tauri::command]
async fn tmdb_check(key: String, language: String) -> CmdResult<()> {
    Tmdb::new(&key, &language).map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            load_settings,
            save_settings,
            connect,
            disconnect,
            list_plugins,
            search_start,
            search_results,
            search_stop,
            search_delete,
            add_torrent,
            tmdb_lookup,
            tmdb_check,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
