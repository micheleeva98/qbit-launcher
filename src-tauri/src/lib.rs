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
use tauri::{AppHandle, State};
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
}

#[tauri::command]
async fn play_download(app: AppHandle, state: State<'_, AppState>, hash: String, file: Option<i64>) -> CmdResult<PlayResult> {
    let (path, _, name) = file_path(&state, &hash, file).await?;
    let prefs = current_settings(&app, &state).await.prefs;
    let meta = with_store(&app, &state, |s| s.get(&hash).cloned()).await;
    let audio = meta.as_ref().and_then(|m| m.audio_language.clone()).unwrap_or(prefs.audio_language);
    let subs = meta.as_ref().and_then(|m| m.subtitle_language.clone()).unwrap_or(prefs.subtitle_language);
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
    if let Some(p) = player::detect() {
        let l = player::launch(&p, &path, &audio, &subs, sub_file.as_deref(), None).map_err(|e| format!("Couldn't start {}: {e}", p.path))?;
        *state.playing.lock().await = Some((hash.clone(), file, l));
        let kind = if p.kind == player::Kind::Vlc { "vlc" } else { "mpv" };
        return Ok(PlayResult { player: kind.into(), language_forced: audio != "any" || subs != "none" });
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| format!("Couldn't open {path}: {e}"))?;
    Ok(PlayResult { player: "default".into(), language_forced: false })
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
async fn resume_download(state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    client(&state).await?.start(&hash).await.map_err(err)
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
