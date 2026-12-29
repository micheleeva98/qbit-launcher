mod disk;
mod downloads;
mod library;
mod maindata;
mod opensubs;
mod phone;
mod player;
mod system;
mod qbit;
mod screens;
mod settings;
mod store;
mod tmdb;
mod tray;
mod volume;

use downloads::{MetaStore, TAG};
use qbit::{QbitClient, SearchPlugin, SearchResults};
use serde::{Deserialize, Serialize};
use settings::Settings;
use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
use tauri::{AppHandle, Manager, State};
use tmdb::{MovieHit, Tmdb, TmdbItem};
use tokio::sync::{Mutex, RwLock};

#[derive(Default)]
struct AppState {
    client: RwLock<Option<QbitClient>>,
    settings: RwLock<Option<Settings>>,
    /// key: "lang|id" -> movie details
    tmdb_cache: Mutex<HashMap<String, (std::time::Instant, TmdbItem)>>,
    /// "lang|id" -> TMDB recommendations for that movie
    recs_cache: Mutex<HashMap<String, Vec<MovieHit>>>,
    /// id -> has a digital/physical release, and the day it was checked
    released_cache: Mutex<HashMap<i64, (bool, String)>>,
    /// hash (or "tag:<unique tag>" while qBittorrent is still adding) -> movie info
    downloads: Mutex<Option<MetaStore>>,
    /// the player we last started: (hash, file, process)
    playing: Mutex<Option<(String, Option<i64>, player::Launched)>>,
    /// bumped on every Play: the position tracker of an older Play stops
    play_gen: AtomicU64,
    /// held while the player's window goes to another screen: one move at a time
    moving: Mutex<()>,
    /// sound outputs the phone's slider changed, as they were
    volume_before: Mutex<Vec<volume::Before>>,
    /// unix time the sleep timer closes the player
    sleep_at: Mutex<Option<i64>>,
    /// unix time of the last low-disk-space check
    last_space_check: Mutex<i64>,
    /// qBittorrent's folder options, read again every minute
    folder_prefs: Mutex<disk::PrefsCache>,
    /// qBittorrent's state, updated incrementally (sync/maindata)
    maindata: Mutex<maindata::Maindata>,
    /// hash -> file list and piece states, until the download's progress changes
    files_cache: Mutex<HashMap<String, library::FilesEntry>>,
    /// unix time we last started qBittorrent because it had closed
    qbt_restart_at: Mutex<i64>,
    /// unix time the background housekeeping last ran fine (health check)
    housekeeping_at: Mutex<i64>,
    /// titles auto-deleted and not yet shown to the user (kept until the window takes them)
    auto_deleted: Mutex<Vec<String>>,
    /// the phone page's server and requests
    phone: Mutex<phone::Phone>,
}

type CmdResult<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

async fn client(state: &AppState) -> CmdResult<QbitClient> {
    state.client.read().await.clone().ok_or_else(|| "Not connected to qBittorrent".to_string())
}

async fn current_settings(app: &AppHandle, state: &AppState) -> Settings {
    if let Some(s) = state.settings.read().await.clone() {
        return s;
    }
    let s = settings::load(app);
    *state.settings.write().await = Some(s.clone());
    s
}

async fn tmdb_client(app: &AppHandle, state: &AppState) -> CmdResult<(Tmdb, String)> {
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
        // changed by phone_set only
        phone_page: cur.phone_page,
        phone_key: cur.phone_key,
        // changed on the phone page only
        player_screen: cur.player_screen,
        tmdb_key: settings.tmdb_key.trim().to_string(),
        tmdb_language: settings.tmdb_language.trim().to_string(),
        ..settings
    };
    // first, so a failure doesn't leave the setting saved but not applied
    if cur.start_with_windows != merged.start_with_windows {
        use tauri_plugin_autostart::ManagerExt;
        let al = app.autolaunch();
        let r = if merged.start_with_windows { al.enable() } else { al.disable() };
        r.map_err(|e| format!("Couldn't change “Start with Windows”: {e}"))?;
    }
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
        // only on this PC: starting it here doesn't help a remote address
        Err(e @ qbit::QbitError::Unreachable(_)) if s.auto_start_qbt && library::is_local(&s.url) && system::find_qbittorrent().is_some() => {
            // Already running (just opened, or its Web UI is off): give it a
            // moment, but don't start a second one.
            let running = system::qbittorrent_running() == Some(true);
            if !running {
                system::start_qbittorrent()?;
            }
            // qBittorrent takes a few seconds to open its Web UI.
            let mut last = String::new();
            let mut ok = None;
            for _ in 0..if running { 8 } else { 25 } {
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                match c.login(&s.username, &pw).await {
                    Ok(v) => {
                        ok = Some(v);
                        break;
                    }
                    Err(e @ (qbit::QbitError::Unreachable(_) | qbit::QbitError::Timeout(_))) => last = e.to_string(),
                    Err(e) => return Err(e.to_string()),
                }
            }
            match ok {
                Some(v) => v,
                None if running => return Err(e.to_string()),
                None => return Err(format!("Started qBittorrent, but its Web UI didn't answer: {last}")),
            }
        }
        r => r.map_err(err)?,
    };

    // Read again: logging in can take a while, and other settings may have
    // been saved meanwhile.
    let s = Settings { url: s.url, username: s.username, remember_password, ..current_settings(&app, &state).await };
    settings::save(&app, &s)?;
    if remember_password && !s.username.is_empty() {
        settings::store_password(&s, &pw);
    } else {
        settings::forget_password(&s);
    }
    *state.settings.write().await = Some(s);
    // another server (or a restarted one): start the incremental state over
    state.maindata.lock().await.reset();
    state.files_cache.lock().await.clear();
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

#[derive(Deserialize)]
struct FilmRef {
    title: String,
    year: Option<i32>,
}

/// TMDB matches for films imported from Letterboxd, in the same order
/// (null = no confident match). Runs concurrently under the shared TMDB limit.
#[tauri::command]
async fn tmdb_match_films(app: AppHandle, state: State<'_, AppState>, films: Vec<FilmRef>) -> CmdResult<Vec<Option<MovieHit>>> {
    let (t, _) = tmdb_client(&app, &state).await?;
    let results = futures_util::future::join_all(films.iter().map(|f| t.match_film(&f.title, f.year))).await;
    // A bad key fails every call: report it instead of "nothing matched".
    if let Some(Err(e)) = results.iter().find(|r| matches!(r, Err(tmdb::TmdbError::BadKey | tmdb::TmdbError::NoKey))) {
        return Err(e.to_string());
    }
    Ok(results.into_iter().map(|r| r.ok().flatten()).collect())
}

#[tauri::command]
async fn tmdb_search(app: AppHandle, state: State<'_, AppState>, query: String, year: Option<i32>) -> CmdResult<tmdb::SearchFound> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.search(&query, year).await.map_err(err)
}

/// The famous titles the search box looks through first (famous_titles.json).
#[derive(Serialize, Deserialize)]
struct FamousTitles {
    /// when it was fetched (unix seconds)
    at: u64,
    language: String,
    titles: Vec<MovieHit>,
}

/// With `refresh` a list that is missing, over a week old or in another
/// language is fetched again (some seconds); without, what's on disk.
#[tauri::command]
async fn famous_titles(app: AppHandle, state: State<'_, AppState>, refresh: bool) -> CmdResult<Vec<MovieHit>> {
    const WEEK: u64 = 7 * 24 * 3600;
    static BUSY: Mutex<()> = Mutex::const_new(());
    let path = config_file(&app, "famous_titles.json").ok_or("No config folder")?;
    let (t, language) = tmdb_client(&app, &state).await?;
    let saved = || store::read_json::<FamousTitles>(&path).filter(|f| f.language == language);
    if !refresh {
        return Ok(saved().map(|f| f.titles).unwrap_or_default());
    }
    let _one_at_a_time = BUSY.lock().await;
    let old = saved();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Some(f) = old.filter(|f| now.saturating_sub(f.at) < WEEK) {
        return Ok(f.titles);
    }
    let fresh = FamousTitles { at: now, language: language.clone(), titles: t.famous_titles().await.map_err(err)? };
    let bytes = serde_json::to_vec(&fresh).map_err(err)?;
    store::write_bytes(&path, &bytes).map_err(err)?;
    Ok(fresh.titles)
}

#[tauri::command]
async fn tmdb_movie(app: AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<TmdbItem> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    cached_movie(&t, &lang, &state, id).await.map_err(err)
}

/// TMDB details from the cache. They expire: the app can run for days in the
/// tray, and seasons, ratings and air dates change.
async fn cached_item(state: &AppState, key: &str) -> Option<TmdbItem> {
    const TTL: std::time::Duration = std::time::Duration::from_secs(12 * 3600);
    state.tmdb_cache.lock().await.get(key).filter(|(at, _)| at.elapsed() < TTL).map(|(_, item)| item.clone())
}

/// Released is final; "not yet" only holds for the day it was checked.
fn known_release(cache: &HashMap<i64, (bool, String)>, id: i64, today: &str) -> Option<bool> {
    cache.get(&id).filter(|(released, day)| *released || day == today).map(|(released, _)| *released)
}

async fn cached_movie(t: &Tmdb, lang: &str, state: &AppState, id: i64) -> Result<TmdbItem, tmdb::TmdbError> {
    let key = format!("{lang}|{id}");
    if let Some(hit) = cached_item(state, &key).await {
        return Ok(hit);
    }
    let item = t.movie(id).await?;
    state.tmdb_cache.lock().await.insert(key, (std::time::Instant::now(), item.clone()));
    Ok(item)
}

/// Film facts (genres, keywords, director, cast, series) by TMDB id, kept in
/// memory and in film_facts.json. Never change for a film, so never refetched.
type FactsMap = HashMap<i64, tmdb::FilmFacts>;
fn facts_cache() -> &'static Mutex<Option<FactsMap>> {
    static C: std::sync::OnceLock<Mutex<Option<FactsMap>>> = std::sync::OnceLock::new();
    C.get_or_init(Default::default)
}

/// Facts for these movies: cached ones at once, missing ones fetched (under
/// the shared TMDB limit) and saved. Holding the lock while fetching makes a
/// second caller wait instead of fetching the same films again.
async fn film_facts(app: &AppHandle, t: &Tmdb, ids: &[i64]) -> FactsMap {
    use futures_util::future::join_all;
    let mut guard = facts_cache().lock().await;
    let path = config_file(app, "film_facts.json");
    let cache = guard.get_or_insert_with(|| path.as_deref().and_then(store::read_json).unwrap_or_default());
    let mut missing: Vec<i64> = ids.iter().copied().filter(|id| !cache.contains_key(id)).collect();
    missing.sort_unstable();
    missing.dedup();
    if !missing.is_empty() {
        let found = join_all(missing.iter().map(|&id| async move { (id, t.film_facts(id).await) })).await;
        let mut changed = false;
        for (id, r) in found {
            match r {
                Ok(f) => {
                    cache.insert(id, f);
                    changed = true;
                }
                // Gone from TMDB: remember as empty so it isn't asked again.
                Err(tmdb::TmdbError::Status(404)) => {
                    cache.insert(id, Default::default());
                    changed = true;
                }
                Err(_) => {}
            }
        }
        if changed {
            if let Some(p) = &path {
                let _ = store::write_json(p, &*cache);
            }
        }
    }
    ids.iter().filter_map(|id| cache.get(id).map(|f| (*id, f.clone()))).collect()
}

/// Taste-profile facts for many movies (your whole rated history).
#[tauri::command]
async fn tmdb_film_facts(app: AppHandle, state: State<'_, AppState>, ids: Vec<i64>) -> CmdResult<FactsMap> {
    let (t, _) = tmdb_client(&app, &state).await?;
    Ok(film_facts(&app, &t, &ids).await)
}

type CollectionCache = Mutex<HashMap<String, (std::time::Instant, tmdb::Collection)>>;
fn collection_cache() -> &'static CollectionCache {
    static C: std::sync::OnceLock<CollectionCache> = std::sync::OnceLock::new();
    C.get_or_init(Default::default)
}

async fn cached_collection(t: &Tmdb, lang: &str, id: i64) -> Option<tmdb::Collection> {
    let key = format!("{lang}|{id}");
    if let Some((at, c)) = collection_cache().lock().await.get(&key) {
        if at.elapsed() < std::time::Duration::from_secs(6 * 3600) {
            return Some(c.clone());
        }
    }
    let c = t.collection(id).await.ok()?;
    collection_cache().lock().await.insert(key, (std::time::Instant::now(), c.clone()));
    Some(c)
}

async fn cached_released(t: &Tmdb, state: &AppState, id: i64, today: &str) -> bool {
    if let Some(b) = known_release(&*state.released_cache.lock().await, id, today) {
        return b;
    }
    match t.released_at_home(id, today).await {
        Ok(b) => {
            state.released_cache.lock().await.insert(id, (b, today.to_string()));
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
async fn tmdb_keyword(app: AppHandle, state: State<'_, AppState>, query: String) -> CmdResult<Vec<tmdb::NamedRef>> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.search_keyword(&query).await.map_err(err)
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
    crew: Option<String>,
    today: String,
    page: u32,
) -> CmdResult<tmdb::BrowsePage> {
    let (t, _) = tmdb_client(&app, &state).await?;
    t.browse(genre, keyword, crew.as_deref(), &today, page).await.map_err(err)
}

#[tauri::command]
async fn tmdb_tonight(
    app: AppHandle,
    state: State<'_, AppState>,
    genres: String,
    max_runtime: Option<u32>,
    today: String,
    page: u32,
    since: Option<String>,
    gem: Option<bool>,
    without: Option<String>,
) -> CmdResult<tmdb::BrowsePage> {
    let (t, _) = tmdb_client(&app, &state).await?;
    let opts = tmdb::TonightOpts { since, gem: gem.unwrap_or(false), without };
    t.tonight(&genres, max_runtime, &today, page, &opts).await.map_err(err)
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
    // Which series each watched movie belongs to: from the film facts kept
    // on disk, so even thousands of imported films are looked up once.
    let st = &state;
    let known = film_facts(&app, &t, &watched).await;
    let mut cids = Vec::new();
    for id in &watched {
        if let Some(cid) = known.get(id).and_then(|f| f.collection) {
            if !cids.contains(&cid) {
                cids.push(cid);
            }
        }
    }
    // Series parts change rarely: kept for 6 hours.
    let collections = join_all(cids.iter().map(|&cid| {
        let (t, lang) = (t.clone(), lang.clone());
        async move { cached_collection(&t, &lang, cid).await }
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
async fn tmdb_tv(app: AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<TmdbItem> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let key = format!("{lang}|tv|{id}");
    if let Some(hit) = cached_item(&state, &key).await {
        return Ok(hit);
    }
    let item = t.tv(id).await.map_err(err)?;
    state.tmdb_cache.lock().await.insert(key, (std::time::Instant::now(), item.clone()));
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
    watchlist_path(&app).and_then(|p| store::read_json(&p)).unwrap_or_else(|| serde_json::json!([]))
}

#[tauri::command]
fn save_watchlist(app: AppHandle, items: serde_json::Value) -> CmdResult<()> {
    let p = watchlist_path(&app).ok_or("No config folder")?;
    store::write_json(&p, &items)
}

#[tauri::command]
async fn tmdb_discover(
    app: AppHandle,
    state: State<'_, AppState>,
    from: Option<String>,
    to: String,
    min_votes: u32,
    page: Option<u32>,
) -> CmdResult<Vec<MovieHit>> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let region = lang.split('-').nth(1).unwrap_or("US").to_uppercase();
    t.discover_released_page(&region, from.as_deref(), &to, min_votes, page.unwrap_or(1)).await.map_err(err)
}

const MAX_LIKED_SEEDS: usize = 48;
const MAX_DISLIKED_SEEDS: usize = 8;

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

    // Films you like first, then a few dislikes to steer away from: a 0.5★
    // weighs more than a 5★, so sorting them together put dislikes in front.
    // Every seed is read (one call each, kept in memory), so the row reflects
    // all of them. A single seed ("Like X") reads three pages instead.
    let seeds = tmdb::order_seeds(seeds, MAX_LIKED_SEEDS, MAX_DISLIKED_SEEDS);
    let exclude: std::collections::HashSet<i64> = exclude.into_iter().collect();
    let pages: &[u32] = if seeds.len() == 1 { &[1, 2, 3] } else { &[1] };
    let mut lists: Vec<(tmdb::Seed, Vec<MovieHit>)> = Vec::new();
    let mut any_failed = false;
    let mut used = 0;
    while used < seeds.len() {
        let batch: Vec<tmdb::Seed> = seeds[used..(used + 12).min(seeds.len())].to_vec();
        used += batch.len();
        let keys: Vec<(i64, u32)> = batch.iter().flat_map(|s| pages.iter().map(move |&p| (s.id, p))).collect();
        let key = |id: i64, p: u32| if p == 1 { format!("{lang}|{id}") } else { format!("{lang}|{id}|p{p}") };
        let cached: HashMap<(i64, u32), Vec<MovieHit>> = {
            let c = state.recs_cache.lock().await;
            keys.iter().filter_map(|&(id, p)| c.get(&key(id, p)).map(|v| ((id, p), v.clone()))).collect()
        };
        let missing: Vec<(i64, u32)> = keys.iter().copied().filter(|k| !cached.contains_key(k)).collect();
        let fetched = join_all(missing.iter().map(|&(id, p)| {
            let t = t.clone();
            async move { ((id, p), t.recommendations_page(id, p).await.ok()) }
        }))
        .await;
        let mut recs = cached;
        {
            let mut c = state.recs_cache.lock().await;
            for ((id, p), v) in fetched {
                match v {
                    Some(v) => {
                        c.insert(key(id, p), v.clone());
                        recs.insert((id, p), v);
                    }
                    None => any_failed = true,
                }
            }
        }
        for s in batch {
            let hits: Vec<MovieHit> = pages.iter().filter_map(|&p| recs.get(&(s.id, p))).flatten().cloned().collect();
            if !hits.is_empty() || pages.iter().any(|&p| recs.contains_key(&(s.id, p))) {
                lists.push((s, hits));
            }
        }
    }
    if lists.is_empty() && any_failed {
        // Every TMDB call failed: say so instead of showing an empty row.
        return Err("Couldn't load recommendations from TMDB, try again in a moment".into());
    }

    let candidates = tmdb::aggregate(&lists, &exclude);

    // Check release types for the best candidates only, in batches, until we
    // have enough. The first batch is big enough to usually fill the row in
    // one round trip (the shared limiter keeps TMDB happy).
    let mut out = Vec::new();
    for chunk in candidates.chunks(limit.max(8) + 10) {
        let known: HashMap<i64, bool> = {
            let c = state.released_cache.lock().await;
            chunk.iter().filter_map(|r| known_release(&c, r.hit.id, &today).map(|b| (r.hit.id, b))).collect()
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
                    c.insert(id, (b, today.clone()));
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
    store::write_json(&p, &data)
}

fn config_file(app: &AppHandle, name: &str) -> Option<std::path::PathBuf> {
    let dir = crate::settings::config_dir(app).ok()?;
    Some(dir.join(name))
}

fn config_json(app: &AppHandle, name: &str) -> Option<serde_json::Value> {
    store::read_json(&config_file(app, name)?)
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
    store::write_json(&p, &data)
}

/// Show details straight from TMDB (not the session cache): for new episode checks.
#[tauri::command]
async fn tmdb_tv_fresh(app: AppHandle, state: State<'_, AppState>, id: i64) -> CmdResult<TmdbItem> {
    let (t, lang) = tmdb_client(&app, &state).await?;
    let item = t.tv(id).await.map_err(err)?;
    state.tmdb_cache.lock().await.insert(format!("{lang}|tv|{id}"), (std::time::Instant::now(), item.clone()));
    Ok(item)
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
        match library::opensubs_client(&app, &state).await {
            Ok(os) => match os.login().await {
                Ok(_) => out.push(item("opensubtitles", "ok", s.os_username.clone())),
                Err(e) => out.push(item("opensubtitles", "error", e.to_string())),
            },
            Err(e) => out.push(item("opensubtitles", "error", e)),
        }
    }
    // Saved files restored from their backup (a crash cut a save short).
    match store::RESTORED.lock().map(|r| r.clone()).unwrap_or_default() {
        r if r.is_empty() => out.push(item("data", "ok", String::new())),
        r => out.push(item("data", "warn", r.join(", "))),
    }
    // The background tasks (cleanup, queue, seeding) run every 10 s.
    if c.is_some() {
        let at = *state.housekeeping_at.lock().await;
        let ago = library::now() - at;
        out.push(item("background", if at > 0 && ago < 60 { "ok" } else { "warn" }, if at > 0 { ago.to_string() } else { String::new() }));
    }
    out.push(match player::detect() {
        // VLC and mpv both get the languages and resume
        Some(p) => item("player", "ok", p.path),
        None => item("player", "warn", String::new()),
    });
    if let Some(c) = &c {
        let default_free = c.free_space().await.ok().flatten();
        match disk::space(&state, c, &s.save_path, default_free).await.tightest() {
            Some(b) => out.push(item("disk", if b < 10_000_000_000 { "warn" } else { "ok" }, b.to_string())),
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
        // One copy only: starting the app again (e.g. while it's in the tray)
        // brings the running one to the front instead of a second copy with
        // its own background tasks.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState::default())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .setup(|app| {
            library::spawn_housekeeping(app.handle().clone());
            phone::start_if_enabled(app.handle().clone());
            tray::setup(app)?;
            // started with Windows: stay in the tray
            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        .on_window_event(tray::on_window_event)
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
            tmdb_search,
            famous_titles,
            tmdb_match_films,
            tmdb_film_facts,
            tmdb_movie,
            tmdb_check,
            tmdb_tv,
            tmdb_season,
            library::want_episode,
            tmdb_recommend,
            tmdb_collection_next,
            library::fill_meta,
            tmdb_genre_affinity,
            tmdb_person,
            tmdb_genres,
            tmdb_keyword,
            tmdb_browse,
            tmdb_tonight,
            get_feedback,
            save_feedback,
            library::start_download,
            library::list_downloads,
            library::take_auto_deleted,
            library::play_download,
            library::detect_player,
            library::show_in_folder,
            library::pause_download,
            library::resume_download,
            library::remove_download,
            library::set_keep,
            library::fetch_subtitle,
            library::next_subtitle,
            library::is_portable,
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
            library::queue_order,
            library::enable_queueing,
            library::set_download_limit,
            library::watch_now,
            health_check,
            toggle_mini,
            phone::phone_status,
            phone::phone_set,
            phone::phone_reply,
            phone::wait,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
