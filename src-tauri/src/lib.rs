mod qbit;
mod settings;

use qbit::{AddOptions, QbitClient, SearchPlugin, SearchResults};
use serde::Serialize;
use settings::Settings;
use tauri::{AppHandle, State};
use tokio::sync::RwLock;

#[derive(Default)]
struct AppState {
    client: RwLock<Option<QbitClient>>,
}

type CmdResult<T> = Result<T, String>;

async fn client(state: &State<'_, AppState>) -> CmdResult<QbitClient> {
    state.client.read().await.clone().ok_or_else(|| "Not connected to qBittorrent".to_string())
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
fn load_settings(app: AppHandle) -> StoredSettings {
    let settings = settings::load(&app);
    let has_saved_password = settings.remember_password && settings::saved_password(&settings).is_some();
    StoredSettings { settings, has_saved_password }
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
    let s = Settings { url: url.trim().to_string(), username: username.trim().to_string(), remember_password };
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

#[tauri::command]
async fn add_torrent(state: State<'_, AppState>, url: String, options: Option<AddOptions>) -> CmdResult<()> {
    client(&state).await?.add_url(&url, &options.unwrap_or_default()).await.map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            load_settings,
            connect,
            disconnect,
            list_plugins,
            search_start,
            search_results,
            search_stop,
            search_delete,
            add_torrent,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
