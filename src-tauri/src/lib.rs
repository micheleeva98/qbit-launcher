mod downloads;
mod player;
mod qbit;
mod settings;
mod tmdb;

use downloads::{DownloadMeta, DownloadStatus, MetaStore, TAG};
use qbit::{AddOptions, QbitClient, SearchPlugin, SearchResults, TorrentInfo};
use serde::Serialize;
use settings::Settings;
use std::collections::HashMap;
use tauri::{AppHandle, State};
use tmdb::{MovieHit, Tmdb, TmdbItem};
use tokio::sync::{Mutex, RwLock};

#[derive(Default)]
struct AppState {
    client: RwLock<Option<QbitClient>>,
    settings: RwLock<Option<Settings>>,
    /// key: "lang|id" -> movie details
    tmdb_cache: Mutex<HashMap<String, TmdbItem>>,
    /// hash (or "tag:<unique tag>" while qBittorrent is still adding) -> movie info
    downloads: Mutex<Option<MetaStore>>,
}

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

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

async fn tmdb_client(app: &AppHandle, state: &State<'_, AppState>) -> CmdResult<(Tmdb, String)> {
    let s = current_settings(app, state).await;
    Ok((Tmdb::new(&s.tmdb_key, &s.tmdb_language).map_err(err)?, s.tmdb_language))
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

// ---- settings / connection -------------------------------------------------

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
    let tmdb_changed = cur.tmdb_language != settings.tmdb_language || cur.tmdb_key != settings.tmdb_key;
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
    if tmdb_changed {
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
    let s = Settings { url: url.trim().to_string(), username: username.trim().to_string(), remember_password, ..cur };
    let pw = match password {
        Some(p) => p,
        None => settings::saved_password(&s).unwrap_or_default(),
    };
    let mut c = QbitClient::new(&s.url).map_err(err)?;
    let version = c.login(&s.username, &pw).await.map_err(err)?;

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

// ---- qBittorrent search ----------------------------------------------------

#[tauri::command]
async fn list_plugins(state: State<'_, AppState>) -> CmdResult<Vec<SearchPlugin>> {
    client(&state).await?.search_plugins().await.map_err(err)
}

#[tauri::command]
async fn search_start(state: State<'_, AppState>, pattern: String, plugins: String, category: String) -> CmdResult<i64> {
    client(&state).await?.search_start(&pattern, &plugins, &category).await.map_err(err)
}

#[tauri::command]
async fn search_results(state: State<'_, AppState>, id: i64, offset: i64, limit: i64) -> CmdResult<SearchResults> {
    client(&state).await?.search_results(id, offset, limit).await.map_err(err)
}

#[tauri::command]
async fn search_stop(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    client(&state).await?.search_stop(id).await.map_err(err)
}

#[tauri::command]
async fn search_delete(state: State<'_, AppState>, id: i64) -> CmdResult<()> {
    client(&state).await?.search_delete(id).await.map_err(err)
}

// ---- TMDB ------------------------------------------------------------------

#[tauri::command]
async fn tmdb_search_movies(
    app: AppHandle,
    state: State<'_, AppState>,
    query: String,
    year: Option<i32>,
) -> CmdResult<Vec<MovieHit>> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.search_movies(&query, year).await.map_err(err)
}

#[tauri::command]
async fn tmdb_movie(app: AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<TmdbItem> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let key = format!("{lang}|{id}");
    if let Some(hit) = state.tmdb_cache.lock().await.get(&key) {
        return Ok(hit.clone());
    }
    let item = t.movie(id).await.map_err(err)?;
    state.tmdb_cache.lock().await.insert(key, item.clone());
    Ok(item)
}

#[tauri::command]
async fn tmdb_check(key: String, language: String) -> CmdResult<()> {
    Tmdb::new(&key, &language).map_err(err)?.check().await.map_err(err)
}

// ---- downloads -------------------------------------------------------------

async fn with_store<R>(app: &AppHandle, state: &State<'_, AppState>, f: impl FnOnce(&mut MetaStore) -> R) -> R {
    let mut guard = state.downloads.lock().await;
    let store = guard.get_or_insert_with(|| downloads::load(app));
    let r = f(store);
    downloads::save(app, store);
    r
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Add a release for streaming: sequential, first/last pieces first, tagged
/// so the launcher can find it. Returns the torrent hash, or "tag:..." if
/// qBittorrent is still fetching the .torrent.
#[tauri::command]
async fn start_download(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    downloader: Option<String>,
    meta: DownloadMeta,
) -> CmdResult<String> {
    let c = client(&state).await?;
    let s = current_settings(&app, &state).await;
    let unique = format!("qbl-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis());
    let opts = AddOptions {
        save_path: Some(s.save_path),
        category: Some(s.category),
        stopped: None,
        downloader,
        sequential: true,
        first_last_piece: true,
        tags: Some(format!("{TAG},{unique}")),
    };
    c.add_url(&url, &opts).await.map_err(err)?;
    let meta = DownloadMeta { added_at: now(), ..meta };

    for _ in 0..15 {
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        if let Ok(list) = c.torrents_by_tag(&unique).await {
            if let Some(t) = list.first() {
                let hash = t.hash.clone();
                with_store(&app, &state, |s| s.insert(hash.clone(), meta.clone())).await;
                let _ = c.remove_tag(&hash, &unique).await;
                return Ok(hash);
            }
        }
    }
    let key = format!("tag:{unique}");
    with_store(&app, &state, |s| s.insert(key.clone(), meta)).await;
    Ok(key)
}

#[tauri::command]
async fn list_downloads(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Vec<DownloadStatus>> {
    let c = client(&state).await?;
    let mut torrents = c.torrents_by_tag(TAG).await.map_err(err)?;
    torrents.sort_by_key(|t| -t.added_on);

    // Resolve "tag:" placeholders now that qBittorrent knows the hash.
    let mut late_tags = Vec::new();
    with_store(&app, &state, |s| {
        for t in &torrents {
            for tag in t.tag_list().into_iter().filter(|x| x.starts_with("qbl-")) {
                if let Some(m) = s.remove(&format!("tag:{tag}")) {
                    s.insert(t.hash.clone(), m);
                }
                late_tags.push((t.hash.clone(), tag));
            }
        }
    })
    .await;
    for (hash, tag) in late_tags {
        let _ = c.remove_tag(&hash, &tag).await;
    }

    let metas = with_store(&app, &state, |s| s.clone()).await;
    let mut out = Vec::new();
    let mut newly_focused = Vec::new();
    for t in &torrents {
        let files = c.torrent_files(&t.hash).await.unwrap_or_default();
        let pieces = if t.progress < 1.0 { c.piece_states(&t.hash).await.unwrap_or_default() } else { Vec::new() };
        let meta = metas.get(&t.hash).cloned();
        let st = downloads::status(t, &files, &pieces, meta.clone());
        // Only download the movie file (skip samples/extras), once.
        if let Some(m) = &meta {
            if !m.focused && files.len() > 1 && !st.other_file_ids.is_empty() {
                if let Ok(true) = c.set_file_priority(&t.hash, &st.other_file_ids, 0).await {
                    newly_focused.push(t.hash.clone());
                }
            }
        }
        out.push(st);
    }
    if !newly_focused.is_empty() {
        with_store(&app, &state, |s| {
            for h in newly_focused {
                if let Some(m) = s.get_mut(&h) {
                    m.focused = true;
                }
            }
        })
        .await;
    }
    Ok(out)
}

async fn main_path(state: &State<'_, AppState>, hash: &str) -> CmdResult<(String, TorrentInfo)> {
    let c = client(state).await?;
    let t = c
        .torrents_by_tag(TAG)
        .await
        .map_err(err)?
        .into_iter()
        .find(|t| t.hash == hash)
        .ok_or("Download not found in qBittorrent")?;
    let files = c.torrent_files(hash).await.map_err(err)?;
    let st = downloads::status(&t, &files, &[], None);
    match st.main_file.and_then(|m| m.path) {
        Some(p) => Ok((p, t)),
        None => Err(format!(
            "File not found on this PC (qBittorrent save path: {}). Is qBittorrent on another machine?",
            t.save_path
        )),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayResult {
    /// "vlc", "mpv" or "default"
    player: String,
    /// audio/subtitle language passed to the player
    language_forced: bool,
}

#[tauri::command]
async fn play_download(app: AppHandle, state: State<'_, AppState>, hash: String) -> CmdResult<PlayResult> {
    let (path, _) = main_path(&state, &hash).await?;
    let prefs = current_settings(&app, &state).await.prefs;
    let meta = with_store(&app, &state, |s| s.get(&hash).cloned()).await;
    let audio = meta.as_ref().and_then(|m| m.audio_language.clone()).unwrap_or(prefs.audio_language);
    let subs = meta.as_ref().and_then(|m| m.subtitle_language.clone()).unwrap_or(prefs.subtitle_language);
    if let Some(p) = player::detect() {
        player::launch(&p, &path, &audio, &subs).map_err(|e| format!("Couldn't start {}: {e}", p.path))?;
        let kind = if p.kind == player::Kind::Vlc { "vlc" } else { "mpv" };
        return Ok(PlayResult { player: kind.into(), language_forced: audio != "any" || subs != "none" });
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| format!("Couldn't open {path}: {e}"))?;
    Ok(PlayResult { player: "default".into(), language_forced: false })
}

#[tauri::command]
fn detect_player() -> Option<player::Player> {
    player::detect()
}

#[tauri::command]
async fn show_in_folder(state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    let (path, _) = main_path(&state, &hash).await?;
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(err)
}

#[tauri::command]
async fn pause_download(state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    client(&state).await?.stop(&hash).await.map_err(err)
}

#[tauri::command]
async fn resume_download(state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    client(&state).await?.start(&hash).await.map_err(err)
}

#[tauri::command]
async fn remove_download(app: AppHandle, state: State<'_, AppState>, hash: String, delete_files: bool) -> CmdResult<()> {
    client(&state).await?.delete(&hash, delete_files).await.map_err(err)?;
    with_store(&app, &state, |s| s.remove(&hash)).await;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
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
            tmdb_search_movies,
            tmdb_movie,
            tmdb_check,
            start_download,
            list_downloads,
            play_download,
            detect_player,
            show_in_folder,
            pause_download,
            resume_download,
            remove_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
