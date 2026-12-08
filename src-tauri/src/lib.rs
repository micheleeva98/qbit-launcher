mod downloads;
mod opensubs;
mod player;
mod system;
mod qbit;
mod settings;
mod tmdb;

use downloads::{DownloadMeta, DownloadStatus, MetaStore, TAG};
use qbit::{AddOptions, QbitClient, SearchPlugin, SearchResults, TorrentInfo};
use serde::Serialize;
use settings::Settings;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager, State};
use tmdb::{MovieHit, Tmdb, TmdbItem};
use tokio::sync::{Mutex, RwLock};

#[derive(Default)]
struct AppState {
    client: RwLock<Option<QbitClient>>,
    settings: RwLock<Option<Settings>>,
    /// key: "lang|id" -> movie details
    tmdb_cache: Mutex<HashMap<String, TmdbItem>>,
    /// "lang|id" -> TMDB recommendations for that movie
    recs_cache: Mutex<HashMap<String, Vec<MovieHit>>>,
    /// id -> has a digital/physical release (checked this session)
    released_cache: Mutex<HashMap<i64, bool>>,
    /// hash (or "tag:<unique tag>" while qBittorrent is still adding) -> movie info
    downloads: Mutex<Option<MetaStore>>,
    /// the player we last started: (hash, file, process)
    playing: Mutex<Option<(String, Option<i64>, player::Launched)>>,
    /// bumped on every Play: the position tracker of an older Play stops
    play_gen: AtomicU64,
    /// unix time of the last low-disk-space check
    last_space_check: Mutex<i64>,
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
    if cur.max_download_kbs != merged.max_download_kbs || cur.max_upload_kbs != merged.max_upload_kbs {
        if let Some(c) = state.client.read().await.clone() {
            apply_limits(&c, &merged).await?;
        }
    }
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
    let version = match c.login(&s.username, &pw).await {
        Err(qbit::QbitError::Unreachable(_)) if s.auto_start_qbt && system::find_qbittorrent().is_some() => {
            system::start_qbittorrent()?;
            // qBittorrent takes a few seconds to open its Web UI.
            let mut last = String::new();
            let mut ok = None;
            for _ in 0..25 {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                match c.login(&s.username, &pw).await {
                    Ok(v) => {
                        ok = Some(v);
                        break;
                    }
                    Err(e @ qbit::QbitError::Unreachable(_)) => last = e.to_string(),
                    Err(e) => return Err(e.to_string()),
                }
            }
            ok.ok_or_else(|| format!("Started qBittorrent, but its Web UI didn't answer: {last}"))?
        }
        r => r.map_err(err)?,
    };

    settings::save(&app, &s)?;
    if remember_password && !s.username.is_empty() {
        settings::store_password(&s, &pw);
    } else {
        settings::forget_password(&s);
    }
    *state.settings.write().await = Some(s);
    let url = c.base_url().to_string();
    if let Some(s) = state.settings.read().await.clone() {
        let _ = apply_limits(&c, &s).await;
    }
    *state.client.write().await = Some(c);
    Ok(Connected { version, url })
}

async fn apply_limits(c: &QbitClient, s: &Settings) -> CmdResult<()> {
    c.set_speed_limits(s.max_download_kbs as i64 * 1000, s.max_upload_kbs as i64 * 1000).await.map_err(err)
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
    cached_movie(&t, &lang, &state, id).await.map_err(err)
}

async fn cached_movie(t: &Tmdb, lang: &str, state: &AppState, id: i64) -> Result<TmdbItem, tmdb::TmdbError> {
    let key = format!("{lang}|{id}");
    if let Some(hit) = state.tmdb_cache.lock().await.get(&key) {
        return Ok(hit.clone());
    }
    let item = t.movie(id).await?;
    state.tmdb_cache.lock().await.insert(key, item.clone());
    Ok(item)
}

async fn cached_released(t: &Tmdb, state: &AppState, id: i64, today: &str) -> bool {
    if let Some(&b) = state.released_cache.lock().await.get(&id) {
        return b;
    }
    match t.released_at_home(id, today).await {
        Ok(b) => {
            state.released_cache.lock().await.insert(id, b);
            b
        }
        Err(_) => false,
    }
}

#[tauri::command]
async fn tmdb_person(app: AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<tmdb::Person> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.person(id).await.map_err(err)
}

#[tauri::command]
async fn tmdb_genres(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Vec<tmdb::NamedRef>> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.genres().await.map_err(err)
}

#[tauri::command]
async fn tmdb_browse(
    app: AppHandle,
    state: State<'_, AppState>,
    genre: Option<i64>,
    keyword: Option<i64>,
    today: String,
    page: u32,
) -> CmdResult<tmdb::BrowsePage> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.browse(genre, keyword, &today, page).await.map_err(err)
}

#[tauri::command]
async fn tmdb_tonight(
    app: AppHandle,
    state: State<'_, AppState>,
    genres: String,
    max_runtime: Option<u32>,
    today: String,
    page: u32,
) -> CmdResult<tmdb::BrowsePage> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.tonight(&genres, max_runtime, &today, page).await.map_err(err)
}

#[derive(Serialize)]
struct GenreScore {
    id: i64,
    name: String,
    score: f64,
}

/// Your favourite genres: sum of seed weights over each seed movie's genres.
#[tauri::command]
async fn tmdb_genre_affinity(app: AppHandle, state: State<'_, AppState>, seeds: Vec<tmdb::Seed>) -> CmdResult<Vec<GenreScore>> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let mut seeds = seeds;
    seeds.sort_by(|a, b| b.weight.abs().total_cmp(&a.weight.abs()));
    let mut scores: HashMap<i64, (String, f64)> = HashMap::new();
    let fetched = futures_util::future::join_all(seeds.iter().take(25).map(|s| {
        let t = t.clone();
        let lang = lang.clone();
        let state = &state;
        async move { (s.weight, cached_movie(&t, &lang, state, s.id).await) }
    }))
    .await;
    for (w, m) in fetched {
        let Ok(m) = m else { continue };
        for g in m.genre_refs {
            let e = scores.entry(g.id).or_insert((g.name, 0.0));
            e.1 += w;
        }
    }
    let mut out: Vec<GenreScore> =
        scores.into_iter().filter(|(_, (_, s))| *s > 0.0).map(|(id, (name, score))| GenreScore { id, name, score }).collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score));
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NextPart {
    #[serde(flatten)]
    hit: MovieHit,
    collection_name: String,
    /// title of the part you watched
    after: String,
}

/// "Continue the series": for each watched movie in a TMDB collection, the
/// first later part that you don't have yet and that is out on digital/disc.
#[tauri::command]
async fn tmdb_collection_next(
    app: AppHandle,
    state: State<'_, AppState>,
    watched: Vec<i64>,
    owned: Vec<i64>,
    today: String,
) -> CmdResult<Vec<NextPart>> {
    use futures_util::future::join_all;
    let (t, lang) = tmdb_client(&app, &state).await?;
    let owned: std::collections::HashSet<i64> = owned.into_iter().chain(watched.iter().copied()).collect();
    // Details of every watched movie at once (cached), then each distinct
    // collection at once: this used to be up to 60 calls one after another.
    let st = &state;
    let movies = join_all(watched.iter().take(30).map(|&id| {
        let (t, lang) = (t.clone(), lang.clone());
        async move { cached_movie(&t, &lang, st, id).await.ok() }
    }))
    .await;
    let mut cids = Vec::new();
    for m in movies.into_iter().flatten() {
        if let Some(cid) = m.collection_id {
            if !cids.contains(&cid) {
                cids.push(cid);
            }
        }
    }
    let collections = join_all(cids.iter().map(|&cid| {
        let t = t.clone();
        async move { t.collection(cid).await.ok() }
    }))
    .await;
    let mut wanted = Vec::new();
    for c in collections.into_iter().flatten() {
        // last part you have watched/own, then the first later one you don't
        let Some(last) = c.parts.iter().rposition(|(p, _)| owned.contains(&p.id)) else { continue };
        let after = c.parts[last].0.title.clone();
        if let Some((p, date)) = c.parts[last + 1..].iter().find(|(p, _)| !owned.contains(&p.id)) {
            if date.as_deref().is_some_and(|d| d <= today.as_str()) {
                wanted.push(NextPart { hit: p.clone(), collection_name: c.name.clone(), after });
            }
        }
    }
    let released = join_all(wanted.iter().map(|n| {
        let (t, today) = (t.clone(), today.clone());
        let id = n.hit.id;
        async move { cached_released(&t, st, id, &today).await }
    }))
    .await;
    let out: Vec<NextPart> = wanted.into_iter().zip(released).filter(|(_, ok)| *ok).map(|(n, _)| n).collect();
    Ok(out)
}

#[tauri::command]
async fn tmdb_search_tv(app: AppHandle, state: State<'_, AppState>, query: String, year: Option<i32>) -> CmdResult<Vec<MovieHit>> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.search_tv(&query, year).await.map_err(err)
}

#[tauri::command]
async fn tmdb_tv(app: AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<TmdbItem> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let key = format!("{lang}|tv|{id}");
    if let Some(hit) = state.tmdb_cache.lock().await.get(&key) {
        return Ok(hit.clone());
    }
    let item = t.tv(id).await.map_err(err)?;
    state.tmdb_cache.lock().await.insert(key, item.clone());
    Ok(item)
}

#[tauri::command]
async fn tmdb_season(app: AppHandle, state: State<'_, AppState>, id: i64, season: i32) -> CmdResult<Vec<tmdb::Episode>> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.season(id, season).await.map_err(err)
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
    after: Option<String>,
) -> CmdResult<String> {
    let c = client(&state).await?;
    let s = current_settings(&app, &state).await;
    let unique = format!("qbl-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis());
    let opts = AddOptions {
        save_path: Some(s.save_path),
        category: Some(s.category),
        // next episode while the current one still downloads: wait for it
        stopped: after.as_ref().map(|_| true),
        downloader,
        sequential: true,
        first_last_piece: true,
        tags: Some(format!("{TAG},{unique}")),
    };
    c.add_url(&url, &opts).await.map_err(err)?;
    let meta = DownloadMeta { added_at: now(), queued_after: after, ..meta };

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
    // Launcher downloads that lost the tag (changed in qBittorrent, or a
    // qBittorrent quirk): find them by hash and tag them again.
    let known: Vec<String> = with_store(&app, &state, |s| s.keys().filter(|k| !k.starts_with("tag:")).cloned().collect()).await;
    let missing: Vec<String> = known.into_iter().filter(|h| !torrents.iter().any(|t| &t.hash == h)).collect();
    if !missing.is_empty() {
        if let Ok(found) = c.torrents_by_hashes(&missing).await {
            for t in found {
                let _ = c.add_tag(&t.hash, TAG).await;
                torrents.push(t);
            }
        }
    }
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
    let settings = current_settings(&app, &state).await;
    let mut out = Vec::new();
    let mut newly_focused = Vec::new();
    let mut deleted = Vec::new();
    let mut seed_stopped = Vec::new();
    for t in &torrents {
        let files = c.torrent_files(&t.hash).await.unwrap_or_default();
        let pieces = if t.progress < 1.0 { c.piece_states(&t.hash).await.unwrap_or_default() } else { Vec::new() };
        let meta = metas.get(&t.hash).cloned();
        let st = downloads::status(t, &files, &pieces, meta.clone());
        if let Some(m) = &meta {
            // Auto-delete N days after first Play.
            if settings.delete_after_days > 0 && !m.keep {
                if let Some(w) = m.watched_at {
                    if now() - w > settings.delete_after_days as i64 * 86400 && c.delete(&t.hash, true).await.is_ok() {
                        deleted.push(t.hash.clone());
                        continue;
                    }
                }
            }
            // Stop seeding once complete.
            if settings.stop_seeding && st.complete_all && !st.paused && !m.seed_stopped && c.stop(&t.hash).await.is_ok() {
                seed_stopped.push(t.hash.clone());
            }
        }
        // Only download the movie file (skip samples/extras), once.
        if let Some(m) = &meta {
            // Season pack for single episodes: keep only the wanted episodes on,
            // every poll (a later episode can be added to the same torrent).
            let pack_mode = m.is_tv() && !m.wanted_episodes.is_empty();
            if (pack_mode || !m.focused) && files.len() > 1 && !st.other_file_ids.is_empty() {
                if let Ok(true) = c.set_file_priority(&t.hash, &st.other_file_ids, 0).await {
                    newly_focused.push(t.hash.clone());
                }
            }
            if pack_mode && !st.want_file_ids.is_empty() {
                let _ = c.set_file_priority(&t.hash, &st.want_file_ids, 1).await;
            }
        }
        out.push(st);
    }
    // Queued downloads (next episode, or paused by "Watch now"): start once
    // the download they wait for has its current file, or is gone.
    let mut released = Vec::new();
    for st in &out {
        let Some(after) = st.meta.as_ref().and_then(|m| m.queued_after.clone()) else { continue };
        let done = out.iter().find(|x| x.hash == after).is_none_or(|x| x.complete);
        if done && c.start(&st.hash).await.is_ok() {
            released.push(st.hash.clone());
        }
    }
    // Low disk space: delete watched downloads early, oldest first.
    if settings.cleanup_min_free_gb > 0 {
        let due = {
            let mut last = state.last_space_check.lock().await;
            let due = now() - *last >= 60;
            if due {
                *last = now();
            }
            due
        };
        if due {
            if let Ok(Some(free)) = c.free_space().await {
                let items: Vec<downloads::CleanupItem> = out
                    .iter()
                    .filter_map(|st| {
                        let m = st.meta.as_ref()?;
                        Some(downloads::CleanupItem {
                            hash: st.hash.clone(),
                            watched_at: m.watched_at,
                            keep: m.keep,
                            // a movie played early is still downloading: not done yet
                            fully_watched: st.complete_all
                                && (!m.is_tv()
                                    || st.episodes.iter().all(|e| m.watched_episodes.contains(&downloads::ep_key(e.season, e.episode)))),
                            size: st.size,
                        })
                    })
                    .collect();
                for h in downloads::low_space_plan(&items, free, settings.cleanup_min_free_gb as i64 * 1_000_000_000) {
                    if c.delete(&h, true).await.is_ok() {
                        deleted.push(h);
                    }
                }
                out.retain(|st| !deleted.contains(&st.hash));
            }
        }
    }
    if !released.is_empty() {
        with_store(&app, &state, |s| {
            for h in &released {
                if let Some(m) = s.get_mut(h) {
                    m.queued_after = None;
                }
            }
        })
        .await;
    }
    if !newly_focused.is_empty() || !deleted.is_empty() || !seed_stopped.is_empty() {
        with_store(&app, &state, |s| {
            for h in newly_focused {
                if let Some(m) = s.get_mut(&h) {
                    m.focused = true;
                }
            }
            for h in seed_stopped {
                if let Some(m) = s.get_mut(&h) {
                    m.seed_stopped = true;
                }
            }
            for h in deleted {
                s.remove(&h);
            }
        })
        .await;
    }
    Ok(out)
}

/// Path of the file to play: `file` (an index, for a TV episode) or the main file.
async fn main_path(state: &State<'_, AppState>, hash: &str) -> CmdResult<(String, TorrentInfo)> {
    file_path(state, hash, None).await.map(|(p, t, _)| (p, t))
}

async fn file_path(state: &State<'_, AppState>, hash: &str, file: Option<i64>) -> CmdResult<(String, TorrentInfo, String)> {
    let c = client(state).await?;
    let t = c
        .torrents_by_tag(TAG)
        .await
        .map_err(err)?
        .into_iter()
        .find(|t| t.hash == hash)
        .ok_or("Download not found in qBittorrent")?;
    let files = c.torrent_files(hash).await.map_err(err)?;
    let chosen = match file {
        Some(i) => files.iter().find(|f| f.index == Some(i)).map(|f| f.name.clone()),
        None => {
            let meta = state.downloads.lock().await.as_ref().and_then(|s| s.get(hash).cloned());
            downloads::status(&t, &files, &[], meta).main_file.map(|m| m.name)
        }
    }
    .ok_or("File not found in this download")?;
    match downloads::resolve_path(&t, &chosen, files.len() == 1) {
        Some(p) => Ok((p, t, chosen)),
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
    /// resumed from this position (seconds)
    resumed_at: Option<f64>,
}

#[tauri::command]
async fn play_download(
    app: AppHandle,
    state: State<'_, AppState>,
    hash: String,
    file: Option<i64>,
    from_start: Option<bool>,
) -> CmdResult<PlayResult> {
    let (path, _, name) = file_path(&state, &hash, file).await?;
    let prefs = current_settings(&app, &state).await.prefs;
    let meta = with_store(&app, &state, |s| s.get(&hash).cloned()).await;
    // TV: the languages remembered for this show win over the download's.
    let show = meta.as_ref().filter(|m| m.is_tv()).and_then(|m| m.tmdb_id).and_then(|id| show_langs(&app, id));
    let audio = show
        .as_ref()
        .and_then(|s| s.0.clone())
        .or_else(|| meta.as_ref().and_then(|m| m.audio_language.clone()))
        .unwrap_or(prefs.audio_language);
    let subs = show
        .as_ref()
        .and_then(|s| s.1.clone())
        .or_else(|| meta.as_ref().and_then(|m| m.subtitle_language.clone()))
        .unwrap_or(prefs.subtitle_language);
    let resume = if from_start == Some(true) {
        None
    } else {
        meta.as_ref().and_then(|m| m.positions.get(&name)).map(|p| (p.sec - 5.0).max(0.0))
    };
    let episode = meta
        .as_ref()
        .filter(|m| m.is_tv())
        .and_then(|_| downloads::parse_episode(name.rsplit(['/', '\\']).next().unwrap_or(&name)))
        .map(|(s, e)| format!("S{s:02}E{e:02}"));
    // Subtitle saved next to this exact video (Movie.it.srt / Show.S01E02.it.srt).
    let sub_file = Some(opensubs::subtitle_path(std::path::Path::new(&path), &subs))
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|p| subs != "none" && std::path::Path::new(p).is_file())
        .or_else(|| meta.as_ref().and_then(|m| m.subtitle_path.clone()).filter(|p| episode.is_none() && std::path::Path::new(p).is_file()));
    with_store(&app, &state, |s| {
        if let Some(m) = s.get_mut(&hash) {
            m.watched_at.get_or_insert(now());
            if let Some(e) = &episode {
                if !m.watched_episodes.contains(e) {
                    m.watched_episodes.push(e.clone());
                }
            }
        }
    })
    .await;
    let play_id = state.play_gen.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(p) = player::detect() {
        let l = player::launch(&p, &path, &audio, &subs, sub_file.as_deref(), resume).map_err(|e| format!("Couldn't start {}: {e}", p.path))?;
        if let Some((port, pw)) = l.control.clone() {
            track_playback(app.clone(), play_id, hash.clone(), name.clone(), port, pw);
        }
        *state.playing.lock().await = Some((hash.clone(), file, l));
        let kind = if p.kind == player::Kind::Vlc { "vlc" } else { "mpv" };
        return Ok(PlayResult { player: kind.into(), language_forced: audio != "any" || subs != "none", resumed_at: resume });
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| format!("Couldn't open {path}: {e}"))?;
    Ok(PlayResult { player: "default".into(), language_forced: false, resumed_at: None })
}

/// Every few seconds, save where VLC is in the file (for "Continue
/// watching"). Stops when VLC closes or another Play starts.
fn track_playback(app: AppHandle, play_id: u64, hash: String, file: String, port: u16, pw: String) {
    tauri::async_runtime::spawn(async move {
        let mut misses = 0;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            let state = app.state::<AppState>();
            if state.play_gen.load(Ordering::SeqCst) != play_id {
                break;
            }
            match player::vlc_status(port, &pw).await {
                Some(st) => {
                    misses = 0;
                    if st.stopped || st.time <= 0.0 {
                        continue;
                    }
                    let keep = downloads::position_to_keep(st.time, st.length);
                    if keep.is_none() && st.time < 60.0 {
                        continue; // just started: keep the old position for now
                    }
                    with_store(&app, &state, |s| {
                        if let Some(m) = s.get_mut(&hash) {
                            match keep {
                                Some((sec, len)) => {
                                    m.positions.insert(file.clone(), downloads::Position { sec, len, at: now() });
                                }
                                None => {
                                    m.positions.remove(&file);
                                }
                            }
                        }
                    })
                    .await;
                }
                None => {
                    misses += 1;
                    if misses >= 3 {
                        break;
                    }
                }
            }
        }
    });
}

/// Audio/subtitle languages remembered for a TV show: (audio, subtitles).
fn show_langs(app: &AppHandle, show_id: i64) -> Option<(Option<String>, Option<String>)> {
    let v = config_json(app, "show_prefs.json")?;
    let e = v.get(show_id.to_string())?;
    let get = |k: &str| e.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(String::from);
    Some((get("audioLanguage"), get("subtitleLanguage")))
}

#[tauri::command]
fn is_portable() -> bool {
    settings::portable_dir().is_some()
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

/// Download one more episode from a season pack that's already in the library
/// (only some of its episodes were downloaded). Restarts the torrent if it was
/// stopped after finishing.
#[tauri::command]
async fn want_episode(app: AppHandle, state: State<'_, AppState>, hash: String, episode: String) -> CmdResult<()> {
    let found = with_store(&app, &state, |s| {
        s.get_mut(&hash).map(|m| {
            if !m.wanted_episodes.contains(&episode) {
                m.wanted_episodes.push(episode.clone());
            }
            m.seed_stopped = false;
        })
    })
    .await;
    found.ok_or("Not a launcher download")?;
    let c = client(&state).await?;
    c.start(&hash).await.map_err(err)?;
    Ok(())
}

#[tauri::command]
async fn resume_download(app: AppHandle, state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    client(&state).await?.start(&hash).await.map_err(err)?;
    // resumed by hand: no longer waiting for another download
    with_store(&app, &state, |s| {
        if let Some(m) = s.get_mut(&hash) {
            m.queued_after = None;
        }
    })
    .await;
    Ok(())
}

#[tauri::command]
async fn remove_download(app: AppHandle, state: State<'_, AppState>, hash: String, delete_files: bool) -> CmdResult<()> {
    client(&state).await?.delete(&hash, delete_files).await.map_err(err)?;
    with_store(&app, &state, |s| s.remove(&hash)).await;
    Ok(())
}

#[tauri::command]
async fn set_keep(app: AppHandle, state: State<'_, AppState>, hash: String, keep: bool) -> CmdResult<()> {
    with_store(&app, &state, |s| {
        if let Some(m) = s.get_mut(&hash) {
            m.keep = keep;
        }
    })
    .await;
    Ok(())
}

/// Fills in missing movie info (poster, year, runtime…) for a download, e.g.
/// one whose info was lost or added before the app tracked it. Never
/// overwrites what's already there.
#[tauri::command]
async fn fill_meta(app: AppHandle, state: State<'_, AppState>, hash: String, info: DownloadMeta) -> CmdResult<()> {
    with_store(&app, &state, |s| {
        let m = s.entry(hash.clone()).or_insert_with(|| DownloadMeta { added_at: now(), ..Default::default() });
        if m.tmdb_id.is_none() {
            m.tmdb_id = info.tmdb_id;
        }
        if m.title.is_empty() {
            m.title = info.title;
        }
        m.year = m.year.or(info.year);
        m.poster_url = m.poster_url.take().or(info.poster_url);
        m.backdrop_url = m.backdrop_url.take().or(info.backdrop_url);
        m.runtime = m.runtime.or(info.runtime);
        m.certification = m.certification.take().or(info.certification);
        if m.release_name.is_empty() {
            m.release_name = info.release_name;
        }
    })
    .await;
    Ok(())
}

#[tauri::command]
async fn free_space(state: State<'_, AppState>) -> CmdResult<Option<i64>> {
    client(&state).await?.free_space().await.map_err(err)
}

// ---- subtitles -------------------------------------------------------------

async fn opensubs_client(app: &AppHandle, state: &State<'_, AppState>) -> CmdResult<opensubs::OpenSubs> {
    let s = current_settings(app, state).await;
    let pw = settings::os_password(&s.os_username).unwrap_or_default();
    opensubs::OpenSubs::new(&s.os_api_key, &s.os_username, &pw).map_err(err)
}

/// Download the subtitle for a launcher download in its chosen language.
#[tauri::command]
async fn fetch_subtitle(app: AppHandle, state: State<'_, AppState>, hash: String, file: Option<i64>) -> CmdResult<opensubs::Fetched> {
    let meta = with_store(&app, &state, |s| s.get(&hash).cloned()).await.ok_or("Not a launcher download")?;
    let lang = meta
        .subtitle_language
        .clone()
        .filter(|l| l != "none")
        .ok_or("No subtitle language chosen for this movie")?;
    let tmdb_id = meta.tmdb_id.ok_or("No TMDB id for this download")?;
    let (path, _, name) = file_path(&state, &hash, file).await?;
    let os = opensubs_client(&app, &state).await?;
    let episode = if meta.is_tv() {
        Some(downloads::parse_episode(name.rsplit(['/', '\\']).next().unwrap_or(&name)).ok_or("Can't tell which episode this file is")?)
    } else {
        None
    };
    let f = os
        .fetch(tmdb_id, episode, &lang, std::path::Path::new(&path), &meta.release_name, &[])
        .await
        .map_err(err)?;
    with_store(&app, &state, |s| {
        if let Some(m) = s.get_mut(&hash) {
            if episode.is_none() {
                m.subtitle_path = Some(f.path.clone());
            }
            m.subtitle_tried.insert(path.clone(), vec![f.file_id]);
        }
    })
    .await;
    Ok(f)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NextSubtitle {
    #[serde(flatten)]
    fetched: opensubs::Fetched,
    /// the player was restarted at the same position with the new subtitle
    reloaded: bool,
}

/// Subtitle out of sync: download the next-best match (one not tried yet for
/// this file) over the current one and, if our VLC is playing it, restart VLC
/// at the same position with the new subtitle.
#[tauri::command]
async fn next_subtitle(app: AppHandle, state: State<'_, AppState>, hash: String, file: Option<i64>) -> CmdResult<NextSubtitle> {
    let meta = with_store(&app, &state, |s| s.get(&hash).cloned()).await.ok_or("Not a launcher download")?;
    let lang = meta.subtitle_language.clone().filter(|l| l != "none").ok_or("No subtitle language chosen for this download")?;
    let tmdb_id = meta.tmdb_id.ok_or("No TMDB id for this download")?;
    let (path, _, name) = file_path(&state, &hash, file).await?;
    let os = opensubs_client(&app, &state).await?;
    let episode = if meta.is_tv() {
        Some(downloads::parse_episode(name.rsplit(['/', '\\']).next().unwrap_or(&name)).ok_or("Can't tell which episode this file is")?)
    } else {
        None
    };
    let mut tried = meta.subtitle_tried.get(&path).cloned().unwrap_or_default();
    let f = os
        .fetch(tmdb_id, episode, &lang, std::path::Path::new(&path), &meta.release_name, &tried)
        .await
        .map_err(err)?;
    if f.rank == 1 {
        tried.clear(); // went round: start over
    }
    tried.push(f.file_id);
    with_store(&app, &state, |s| {
        if let Some(m) = s.get_mut(&hash) {
            m.subtitle_tried.insert(path.clone(), tried);
            if episode.is_none() {
                m.subtitle_path = Some(f.path.clone());
            }
        }
    })
    .await;

    // Reload in the player at the same point.
    let mut playing = state.playing.lock().await;
    let mut reloaded = false;
    if let Some((h, fi, l)) = playing.as_mut() {
        let alive = matches!(l.child.try_wait(), Ok(None));
        if alive && *h == hash && *fi == file {
            let pos = match &l.control {
                Some((port, pw)) => player::vlc_time(*port, pw).await,
                None => None,
            };
            if let (Some(pos), Some(p)) = (pos, player::detect()) {
                let audio = meta.audio_language.clone().unwrap_or_else(|| "any".into());
                let _ = l.child.kill();
                let _ = l.child.wait();
                let start = (pos - 3.0).max(0.0);
                let nl = player::launch(&p, &path, &audio, &lang, Some(&f.path), Some(start)).map_err(err)?;
                let play_id = state.play_gen.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some((port, pw)) = nl.control.clone() {
                    track_playback(app.clone(), play_id, hash.clone(), name.clone(), port, pw);
                }
                *playing = Some((hash.clone(), file, nl));
                reloaded = true;
            }
        }
    }
    Ok(NextSubtitle { fetched: f, reloaded })
}

/// Check an OpenSubtitles key + login, and store the password if it works.
#[tauri::command]
async fn opensubs_check(api_key: String, username: String, password: String) -> CmdResult<()> {
    let pw = if password.is_empty() { settings::os_password(&username).unwrap_or_default() } else { password };
    let os = opensubs::OpenSubs::new(&api_key, &username, &pw).map_err(err)?;
    os.login().await.map_err(err)?;
    settings::store_os_password(username.trim(), &pw);
    Ok(())
}

#[tauri::command]
async fn opensubs_has_password(username: String) -> bool {
    settings::os_password(username.trim()).is_some()
}

// ---- watchlist / discover / setup -----------------------------------------

fn watchlist_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = crate::settings::config_dir(app).ok()?;
    Some(dir.join("watchlist.json"))
}

#[tauri::command]
fn get_watchlist(app: AppHandle) -> serde_json::Value {
    watchlist_path(&app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!([]))
}

#[tauri::command]
fn save_watchlist(app: AppHandle, items: serde_json::Value) -> CmdResult<()> {
    let p = watchlist_path(&app).ok_or("No config folder")?;
    std::fs::write(p, serde_json::to_string_pretty(&items).map_err(err)?).map_err(err)
}

#[tauri::command]
async fn tmdb_discover(
    app: AppHandle,
    state: State<'_, AppState>,
    from: Option<String>,
    to: String,
    min_votes: u32,
) -> CmdResult<Vec<MovieHit>> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let region = lang.split('-').nth(1).unwrap_or("US").to_uppercase();
    t.discover_released(&region, from.as_deref(), &to, min_votes).await.map_err(err)
}

/// Personal "Recommended for you" row: TMDB recommendations of the seeds,
/// merged by weight, limited to movies already out on digital or disc.
#[tauri::command]
async fn tmdb_recommend(
    app: AppHandle,
    state: State<'_, AppState>,
    seeds: Vec<tmdb::Seed>,
    exclude: Vec<i64>,
    today: String,
    limit: usize,
) -> CmdResult<Vec<tmdb::Recommendation>> {
    use futures_util::future::join_all;
    let (t, lang) = tmdb_client(&app, &state).await?;

    // Strongest seeds first; cap the number of API calls.
    let mut seeds = seeds;
    seeds.sort_by(|a, b| b.weight.abs().total_cmp(&a.weight.abs()));
    seeds.truncate(12);

    // Recommendations per seed (cached), fetched concurrently.
    let cached: HashMap<i64, Vec<MovieHit>> = {
        let c = state.recs_cache.lock().await;
        seeds.iter().filter_map(|s| c.get(&format!("{lang}|{}", s.id)).map(|v| (s.id, v.clone()))).collect()
    };
    let missing: Vec<i64> = seeds.iter().map(|s| s.id).filter(|id| !cached.contains_key(id)).collect();
    let fetched = join_all(missing.iter().map(|&id| {
        let t = t.clone();
        async move { (id, t.recommendations(id).await.ok()) }
    }))
    .await;
    let mut recs = cached;
    {
        let mut c = state.recs_cache.lock().await;
        for (id, v) in fetched {
            if let Some(v) = v {
                c.insert(format!("{lang}|{id}"), v.clone());
                recs.insert(id, v);
            }
        }
    }
    let lists: Vec<(tmdb::Seed, Vec<MovieHit>)> =
        seeds.into_iter().filter_map(|s| recs.get(&s.id).cloned().map(|v| (s, v))).collect();
    if lists.is_empty() && !missing.is_empty() {
        // Every TMDB call failed: say so instead of showing an empty row.
        return Err("Couldn't load recommendations from TMDB, try again in a moment".into());
    }

    let exclude: std::collections::HashSet<i64> = exclude.into_iter().collect();
    let candidates = tmdb::aggregate(&lists, &exclude);

    // Check release types for the best candidates only, in batches, until we
    // have enough. The first batch is big enough to usually fill the row in
    // one round trip (the shared limiter keeps TMDB happy).
    let mut out = Vec::new();
    for chunk in candidates.chunks(limit.max(8) + 10) {
        let known: HashMap<i64, bool> = {
            let c = state.released_cache.lock().await;
            chunk.iter().filter_map(|r| c.get(&r.hit.id).map(|&b| (r.hit.id, b))).collect()
        };
        let checked = join_all(chunk.iter().filter(|r| !known.contains_key(&r.hit.id)).map(|r| {
            let t = t.clone();
            let today = today.clone();
            let id = r.hit.id;
            async move { (id, t.released_at_home(id, &today).await) }
        }))
        .await;
        let mut ok = known;
        {
            let mut c = state.released_cache.lock().await;
            for (id, res) in checked {
                // Don't cache API errors.
                if let Ok(b) = res {
                    c.insert(id, b);
                    ok.insert(id, b);
                }
            }
        }
        out.extend(chunk.iter().filter(|r| ok.get(&r.hit.id) == Some(&true)).cloned());
        if out.len() >= limit {
            break;
        }
    }
    out.truncate(limit);
    Ok(out)
}

#[tauri::command]
fn get_feedback(app: AppHandle) -> serde_json::Value {
    config_json(&app, "feedback.json").unwrap_or_else(|| serde_json::json!({}))
}

#[tauri::command]
fn save_feedback(app: AppHandle, data: serde_json::Value) -> CmdResult<()> {
    let p = config_file(&app, "feedback.json").ok_or("No config folder")?;
    std::fs::write(p, serde_json::to_string_pretty(&data).map_err(err)?).map_err(err)
}

fn config_file(app: &AppHandle, name: &str) -> Option<std::path::PathBuf> {
    let dir = crate::settings::config_dir(app).ok()?;
    Some(dir.join(name))
}

fn config_json(app: &AppHandle, name: &str) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(config_file(app, name)?).ok()?).ok()
}

// ---- small JSON stores ----------------------------------------------------

const STORES: &[&str] = &["follows", "blocklist", "show_prefs"];

#[tauri::command]
fn get_store(app: AppHandle, name: String) -> CmdResult<serde_json::Value> {
    if !STORES.contains(&name.as_str()) {
        return Err("Unknown store".into());
    }
    Ok(config_json(&app, &format!("{name}.json")).unwrap_or(serde_json::Value::Null))
}

#[tauri::command]
fn save_store(app: AppHandle, name: String, data: serde_json::Value) -> CmdResult<()> {
    if !STORES.contains(&name.as_str()) {
        return Err("Unknown store".into());
    }
    let p = config_file(&app, &format!("{name}.json")).ok_or("No config folder")?;
    std::fs::write(p, serde_json::to_string_pretty(&data).map_err(err)?).map_err(err)
}

/// Show details straight from TMDB (not the session cache): for new episode checks.
#[tauri::command]
async fn tmdb_tv_fresh(app: AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<TmdbItem> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let item = t.tv(id).await.map_err(err)?;
    state.tmdb_cache.lock().await.insert(format!("{lang}|tv|{id}"), item.clone());
    Ok(item)
}

// ---- queue -----------------------------------------------------------------

/// Put these downloads first in qBittorrent's queue, in this order. false:
/// qBittorrent's torrent queueing is off, so the order changes nothing.
#[tauri::command]
async fn queue_order(state: State<'_, AppState>, hashes: Vec<String>) -> CmdResult<bool> {
    client(&state).await?.top_prio(&hashes).await.map_err(err)
}

/// "Watch now": this download gets the whole connection. The other running
/// launcher downloads are stopped and start again once its file is done.
#[tauri::command]
async fn watch_now(app: AppHandle, state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    let c = client(&state).await?;
    let _ = c.top_prio(std::slice::from_ref(&hash)).await;
    c.start(&hash).await.map_err(err)?;
    let torrents = c.torrents_by_tag(TAG).await.map_err(err)?;
    let mut paused = Vec::new();
    for t in torrents.iter().filter(|t| t.hash != hash && t.progress < 1.0) {
        let s = t.state.as_str();
        if s.starts_with("paused") || s.starts_with("stopped") {
            continue;
        }
        if c.stop(&t.hash).await.is_ok() {
            paused.push(t.hash.clone());
        }
    }
    with_store(&app, &state, |s| {
        if let Some(m) = s.get_mut(&hash) {
            m.queued_after = None;
        }
        for h in &paused {
            if let Some(m) = s.get_mut(h) {
                m.queued_after = Some(hash.clone());
            }
        }
    })
    .await;
    Ok(())
}

// ---- health check ------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthItem {
    id: &'static str,
    /// "ok" | "warn" | "error" | "off"
    status: &'static str,
    detail: String,
}

#[tauri::command]
async fn health_check(app: AppHandle, state: State<'_, AppState>) -> CmdResult<Vec<HealthItem>> {
    let s = current_settings(&app, &state).await;
    let mut out = Vec::new();
    let item = |id, status, detail: String| HealthItem { id, status, detail };
    let c = state.client.read().await.clone();
    match &c {
        None => out.push(item("qbittorrent", "error", "Not connected".into())),
        Some(c) => match c.torrents_by_tag(TAG).await {
            Ok(l) => out.push(item("qbittorrent", "ok", format!("{} · {} downloads", c.base_url(), l.len()))),
            Err(e) => out.push(item("qbittorrent", "error", e.to_string())),
        },
    }
    match &c {
        None => out.push(item("plugins", "error", String::new())),
        Some(c) => match c.search_plugins().await {
            Ok(p) => {
                let on: Vec<String> = p.iter().filter(|x| x.enabled).map(|x| x.full_name.clone()).collect();
                if on.is_empty() {
                    out.push(item("plugins", "error", format!("{} installed, 0 enabled", p.len())));
                } else {
                    out.push(item("plugins", "ok", on.join(", ")));
                }
            }
            Err(e) => out.push(item("plugins", "error", e.to_string())),
        },
    }
    out.push(match system::find_python() {
        Some(p) => item("python", "ok", p.to_string_lossy().into_owned()),
        None => item("python", "warn", String::new()),
    });
    if s.tmdb_key.is_empty() {
        out.push(item("tmdb", "error", String::new()));
    } else {
        match Tmdb::new(&s.tmdb_key, &s.tmdb_language) {
            Ok(t) => match t.check().await {
                Ok(()) => out.push(item("tmdb", "ok", s.tmdb_language.clone())),
                Err(e) => out.push(item("tmdb", "error", e.to_string())),
            },
            Err(e) => out.push(item("tmdb", "error", e.to_string())),
        }
    }
    if s.os_api_key.is_empty() || s.os_username.is_empty() {
        out.push(item("opensubtitles", "off", String::new()));
    } else {
        match opensubs_client(&app, &state).await {
            Ok(os) => match os.login().await {
                Ok(_) => out.push(item("opensubtitles", "ok", s.os_username.clone())),
                Err(e) => out.push(item("opensubtitles", "error", e.to_string())),
            },
            Err(e) => out.push(item("opensubtitles", "error", e)),
        }
    }
    out.push(match player::detect() {
        Some(p) if p.kind == player::Kind::Vlc => item("player", "ok", p.path),
        Some(p) => item("player", "warn", p.path),
        None => item("player", "warn", String::new()),
    });
    if let Some(c) = &c {
        match c.free_space().await {
            Ok(Some(b)) => out.push(item("disk", if b < 10_000_000_000 { "warn" } else { "ok" }, b.to_string())),
            _ => out.push(item("disk", "warn", String::new())),
        }
    }
    Ok(out)
}

// ---- mini window -------------------------------------------------------------

/// Small always-on-top window with download progress. Toggles.
#[tauri::command]
async fn toggle_mini(app: AppHandle) -> CmdResult<bool> {
    if let Some(w) = app.get_webview_window("mini") {
        w.close().map_err(err)?;
        return Ok(false);
    }
    tauri::WebviewWindowBuilder::new(&app, "mini", tauri::WebviewUrl::App("index.html#mini".into()))
        .title("qBit Launcher")
        .inner_size(340.0, 220.0)
        .min_inner_size(260.0, 120.0)
        .always_on_top(true)
        .resizable(true)
        .build()
        .map_err(err)?;
    Ok(true)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupStatus {
    qbittorrent_path: Option<String>,
    python_path: Option<String>,
    player: Option<player::Player>,
}

#[tauri::command]
fn setup_status() -> SetupStatus {
    SetupStatus {
        qbittorrent_path: system::find_qbittorrent().map(|p| p.to_string_lossy().into_owned()),
        python_path: system::find_python().map(|p| p.to_string_lossy().into_owned()),
        player: player::detect(),
    }
}

#[tauri::command]
fn start_qbittorrent() -> CmdResult<String> {
    system::start_qbittorrent()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Portable mode: keep the WebView's data next to the exe too.
    if let Some(dir) = settings::portable_dir() {
        // SAFETY: set before any thread or WebView starts.
        unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir.join("webview")) };
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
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
            tmdb_search_tv,
            tmdb_tv,
            tmdb_season,
            want_episode,
            tmdb_recommend,
            tmdb_collection_next,
            fill_meta,
            tmdb_genre_affinity,
            tmdb_person,
            tmdb_genres,
            tmdb_browse,
            tmdb_tonight,
            get_feedback,
            save_feedback,
            start_download,
            list_downloads,
            play_download,
            detect_player,
            show_in_folder,
            pause_download,
            resume_download,
            remove_download,
            set_keep,
            free_space,
            fetch_subtitle,
            next_subtitle,
            is_portable,
            opensubs_check,
            opensubs_has_password,
            get_watchlist,
            save_watchlist,
            tmdb_discover,
            setup_status,
            start_qbittorrent,
            get_store,
            save_store,
            tmdb_tv_fresh,
            queue_order,
            watch_now,
            health_check,
            toggle_mini,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
