//! Phone page: a small web server on the home network (off by default) that
//! serves the phone version of the UI and a few commands behind a secret key.
//!
//! What only reads or plays runs here. Picking a release, the watchlist and
//! the watched episodes live in the main window's code, so those requests are
//! handed to it as a "phone-command" event and it reports back.

use crate::{AppState, CmdResult, current_settings, library, player, screens, settings};
use axum::body::Bytes;
use axum::extract::{Path, State as Ax};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

const PORT: u16 = 8765;
/// The main window must take a request within this time, else it isn't connected.
const TAKE_SECS: i64 = 8;
/// Finished requests stay listed this long, so the phone can show the result.
const KEEP_SECS: i64 = 600;
/// Longer than any search takes.
const GIVE_UP_SECS: i64 = 300;

#[derive(Default)]
pub struct Phone {
    server: Option<tauri::async_runtime::JoinHandle<()>>,
    error: Option<String>,
    jobs: Vec<Job>,
    last_job: u64,
}

/// Something the phone asked the main window to do.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    id: u64,
    /// what it's about, e.g. "movie:603", so the page can mark its button
    key: String,
    state: JobState,
    text: String,
    #[serde(skip)]
    at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum JobState {
    Sent,
    Working,
    Done,
    Failed,
}

impl Phone {
    fn add_job(&mut self, key: String, now: i64) -> u64 {
        self.last_job += 1;
        self.jobs.push(Job { id: self.last_job, key, state: JobState::Sent, text: String::new(), at: now });
        self.last_job
    }

    fn jobs(&mut self, now: i64) -> Vec<Job> {
        for j in &mut self.jobs {
            let limit = match j.state {
                JobState::Sent => TAKE_SECS,
                JobState::Working => GIVE_UP_SECS,
                _ => continue,
            };
            if now - j.at > limit {
                j.state = JobState::Failed;
                j.text = "The launcher on the PC didn't answer. Is it connected to qBittorrent?".into();
                j.at = now;
            }
        }
        self.jobs.retain(|j| matches!(j.state, JobState::Sent | JobState::Working) || now - j.at < KEEP_SECS);
        self.jobs.clone()
    }
}

// ---- settings screen -----------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneStatus {
    enabled: bool,
    error: Option<String>,
    /// likely address first; each one includes the key
    links: Vec<PhoneLink>,
}

#[derive(Serialize)]
struct PhoneLink {
    url: String,
    /// SVG image
    qr: String,
}

/// Addresses of this PC on the local network, the one used for the internet first.
fn addresses() -> Vec<std::net::Ipv4Addr> {
    // no packet is sent: this only asks Windows which address it would use
    let main = std::net::UdpSocket::bind("0.0.0.0:0").ok().and_then(|s| {
        s.connect("192.0.2.1:9").ok()?;
        match s.local_addr().ok()?.ip() {
            std::net::IpAddr::V4(ip) => Some(ip),
            _ => None,
        }
    });
    let mut out: Vec<(bool, std::net::Ipv4Addr)> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            std::net::IpAddr::V4(ip) if ip.is_private() => Some((is_virtual(&i.name), ip)),
            _ => None,
        })
        .collect();
    out.sort_by_key(|(virt, ip)| (*virt, Some(*ip) != main));
    out.into_iter().map(|(_, ip)| ip).collect()
}

/// Virtual machine and container adapters: a phone can't reach those.
fn is_virtual(name: &str) -> bool {
    let n = name.to_lowercase();
    ["vethernet", "virtualbox", "vmware", "docker", "wsl", "hyper-v"].iter().any(|x| n.contains(x))
}

fn qr_svg(text: &str) -> String {
    qrcode::QrCode::new(text)
        .map(|c| c.render::<qrcode::render::svg::Color>().min_dimensions(220, 220).build())
        .unwrap_or_default()
}

fn new_key() -> CmdResult<String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(crate::err)?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

#[tauri::command]
pub async fn phone_status(app: AppHandle, state: State<'_, AppState>) -> CmdResult<PhoneStatus> {
    let s = current_settings(&app, &state).await;
    let error = state.phone.lock().await.error.clone();
    let links = if s.phone_page && error.is_none() {
        addresses()
            .into_iter()
            .map(|ip| {
                let url = format!("http://{ip}:{PORT}/#{}", s.phone_key);
                PhoneLink { qr: qr_svg(&url), url }
            })
            .collect()
    } else {
        Vec::new()
    };
    Ok(PhoneStatus { enabled: s.phone_page, error, links })
}

/// Turn the phone page on or off. `reset_key`: phones paired so far stop working.
#[tauri::command]
pub async fn phone_set(app: AppHandle, state: State<'_, AppState>, enabled: bool, reset_key: bool) -> CmdResult<PhoneStatus> {
    let mut s = current_settings(&app, &state).await;
    s.phone_page = enabled;
    if s.phone_key.is_empty() || reset_key {
        s.phone_key = new_key()?;
    }
    settings::save(&app, &s)?;
    *state.settings.write().await = Some(s);
    if enabled {
        start(&app).await;
    } else {
        let mut p = state.phone.lock().await;
        if let Some(h) = p.server.take() {
            h.abort();
        }
        p.error = None;
    }
    phone_status(app.clone(), state).await
}

/// At app start: open the server if the phone page is on.
pub fn start_if_enabled(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if current_settings(&app, &app.state::<AppState>()).await.phone_page {
            start(&app).await;
        }
    });
}

async fn start(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut p = state.phone.lock().await;
    if p.server.is_some() {
        return;
    }
    match tokio::net::TcpListener::bind(("0.0.0.0", PORT)).await {
        Ok(l) => {
            p.error = None;
            let router = router(app.clone());
            p.server = Some(tauri::async_runtime::spawn(async move {
                let _ = axum::serve(l, router).await;
            }));
        }
        Err(e) => p.error = Some(format!("Couldn't open port {PORT}: {e}")),
    }
}

// ---- main window's side ----------------------------------------------------------

/// The main window took a request (`done` null) or finished it.
#[tauri::command]
pub async fn phone_reply(state: State<'_, AppState>, id: u64, done: Option<bool>, text: String) -> CmdResult<()> {
    let mut p = state.phone.lock().await;
    if let Some(j) = p.jobs.iter_mut().find(|j| j.id == id) {
        j.state = match done {
            None => JobState::Working,
            Some(true) => JobState::Done,
            Some(false) => JobState::Failed,
        };
        j.text = text;
        j.at = library::now();
    }
    Ok(())
}

/// A pause that isn't slowed down while the window is hidden (browsers run a
/// hidden page's timers as rarely as once a minute).
#[tauri::command]
pub async fn wait(ms: u64) {
    tokio::time::sleep(std::time::Duration::from_millis(ms.min(60_000))).await;
}

// ---- server ------------------------------------------------------------------------

fn router(app: AppHandle) -> Router {
    Router::new()
        .route("/", get(|Ax(app): Ax<AppHandle>| async move { asset(&app, "phone.html") }))
        .route("/icon.png", get(|| async { ([(header::CONTENT_TYPE, "image/png")], include_bytes!("../icons/128x128@2x.png").as_slice()) }))
        .route("/assets/{file}", get(|Ax(app): Ax<AppHandle>, Path(f): Path<String>| async move { asset(&app, &format!("assets/{f}")) }))
        .route("/api/{cmd}", post(command))
        .with_state(app)
}

/// A file of the built frontend (it's inside the .exe).
fn asset(app: &AppHandle, path: &str) -> Response {
    let Some(a) = app.asset_resolver().get(path.into()) else { return StatusCode::NOT_FOUND.into_response() };
    let headers = [
        (header::CONTENT_TYPE, a.mime_type),
        // file names in assets/ change with their content; the page must be fresh after an update
        (header::CACHE_CONTROL, if path.starts_with("assets/") { "max-age=31536000, immutable" } else { "no-store" }.into()),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'".into(),
        ),
        (header::REFERRER_POLICY, "no-referrer".into()),
    ];
    (headers, a.bytes).into_response()
}

/// Compares every byte, so the time taken says nothing about the key.
fn same_key(given: &str, key: &str) -> bool {
    !key.is_empty() && given.len() == key.len() && given.bytes().zip(key.bytes()).fold(0, |a, (x, y)| a | (x ^ y)) == 0
}

async fn command(Ax(app): Ax<AppHandle>, Path(cmd): Path<String>, headers: HeaderMap, body: Bytes) -> Response {
    let s = current_settings(&app, &app.state::<AppState>()).await;
    // checked on every request: turning the page off or changing the key works at
    // once. A header (not a cookie) also means other websites can't send requests.
    let given = headers.get("x-key").and_then(|k| k.to_str().ok()).unwrap_or("");
    if !s.phone_page || !same_key(given, &s.phone_key) {
        return (StatusCode::UNAUTHORIZED, "Wrong key").into_response();
    }
    let args: Value = if body.is_empty() { json!({}) } else { serde_json::from_slice(&body).unwrap_or(Value::Null) };
    match run(&app, &cmd, args).await {
        Ok(Some(v)) => Json(v).into_response(),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e).into_response(),
    }
}

fn args<T: DeserializeOwned>(v: Value) -> CmdResult<T> {
    serde_json::from_value(v).map_err(|e| format!("Bad request: {e}"))
}

fn out<T: Serialize>(v: T) -> CmdResult<Option<Value>> {
    serde_json::to_value(v).map(Some).map_err(crate::err)
}

#[derive(Deserialize)]
struct Query {
    query: String,
    year: Option<i32>,
}

#[derive(Deserialize)]
struct Season {
    id: i64,
    season: i32,
}

#[derive(Deserialize)]
struct Id {
    id: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Download {
    hash: String,
    file: Option<i64>,
    #[serde(default)]
    from_start: bool,
    #[serde(default)]
    delete_files: bool,
}

#[derive(Deserialize)]
struct ScreenId {
    screen: String,
}

#[derive(Deserialize)]
struct Minutes {
    minutes: u32,
}

/// The commands a phone may use. Names and arguments are the main window's
/// own, so the phone page shares its code (src/api.ts). None: no such command.
async fn run(app: &AppHandle, cmd: &str, v: Value) -> CmdResult<Option<Value>> {
    let state = || app.state::<AppState>();
    match cmd {
        "phone_state" => out(phone_state(app).await),
        "tmdb_search" => {
            let q: Query = args(v)?;
            out(crate::tmdb_search(app.clone(), state(), q.query, q.year).await?)
        }
        // the main window keeps the list up to date
        "famous_titles" => out(crate::famous_titles(app.clone(), state(), false).await?),
        "tmdb_movie" => out(crate::tmdb_movie(app.clone(), state(), args::<Id>(v)?.id).await?),
        "tmdb_tv" => out(crate::tmdb_tv(app.clone(), state(), args::<Id>(v)?.id).await?),
        "tmdb_season" => {
            let s: Season = args(v)?;
            out(crate::tmdb_season(app.clone(), state(), s.id, s.season).await?)
        }
        "get_watchlist" => out(crate::get_watchlist(app.clone())),
        "get_feedback" => out(crate::get_feedback(app.clone())),
        "play_download" => {
            let d: Download = args(v)?;
            let r = library::play_download(app.clone(), state(), d.hash.clone(), d.file, Some(d.from_start), Some(true)).await?;
            // the main window marks the episode watched and queues the next one
            let _ = app.emit_to("main", "phone-played", json!({ "hash": d.hash, "file": d.file }));
            out(r)
        }
        "pause_download" => out(library::pause_download(state(), args::<Download>(v)?.hash).await?),
        "resume_download" => out(library::resume_download(app.clone(), state(), args::<Download>(v)?.hash).await?),
        "remove_download" => {
            let d: Download = args(v)?;
            out(library::remove_download(app.clone(), state(), d.hash, d.delete_files).await?)
        }
        "player_command" => out(library::player_command(app, &state(), args(v)?).await?),
        "player_screen" => out(library::set_player_screen(app, &state(), args::<ScreenId>(v)?.screen).await?),
        "sleep_timer" => out(library::set_sleep_timer(app, &state(), args::<Minutes>(v)?.minutes.min(24 * 60)).await),
        "phone_request" => {
            let key = v.get("key").and_then(|k| k.as_str()).unwrap_or("").to_string();
            let id = state().phone.lock().await.add_job(key, library::now());
            app.emit_to("main", "phone-command", json!({ "id": id, "request": v })).map_err(crate::err)?;
            out(id)
        }
        _ => Ok(None),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PhoneState {
    /// null: `error` says why
    downloads: Option<library::DownloadsSnapshot>,
    error: Option<String>,
    playing: Option<library::NowPlaying>,
    jobs: Vec<Job>,
    language: String,
    screens: Vec<screens::Screen>,
    /// the chosen one's id; empty = wherever Windows opens the player
    player_screen: String,
    /// seconds until the sleep timer closes the player
    sleep_in: Option<i64>,
}

async fn phone_state(app: &AppHandle) -> PhoneState {
    let state = app.state::<AppState>();
    let (list, playing) = tokio::join!(library::list_downloads(app.clone(), app.state()), library::now_playing(&state));
    let jobs = state.phone.lock().await.jobs(library::now());
    let s = current_settings(app, &state).await;
    let sleep_in = state.sleep_at.lock().await.map(|at| (at - library::now()).max(0));
    let (downloads, error) = match list {
        Ok(d) => (Some(d), None),
        Err(e) => (None, Some(e)),
    };
    PhoneState { downloads, error, playing, jobs, language: s.ui_language, screens: screens::list(), player_screen: s.player_screen, sleep_in }
}

/// What the phone can tell the running player.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", tag = "action", content = "value")]
pub enum Remote {
    Pause(bool),
    /// seconds, forwards or backwards
    Skip(f64),
    /// to this second
    Seek(f64),
    /// percent
    Volume(f64),
    Fullscreen,
    /// null = off
    Subtitle(Option<i64>),
    Audio(i64),
    /// 1 = normal
    Speed(f64),
    /// seconds; positive = later than the picture
    SubtitleDelay(f64),
    AudioDelay(f64),
    /// close the player
    Stop,
}

impl Remote {
    /// The same thing as a player command; None for Stop.
    pub fn to_player(&self) -> Option<player::Cmd> {
        Some(match *self {
            Remote::Pause(p) => player::Cmd::Pause(p),
            Remote::Skip(s) => player::Cmd::Skip(s),
            Remote::Seek(s) => player::Cmd::Seek(s.max(0.0)),
            Remote::Volume(v) => player::Cmd::Volume(v.clamp(0.0, 125.0)),
            Remote::Fullscreen => player::Cmd::Fullscreen,
            Remote::Subtitle(t) => player::Cmd::Subtitle(t),
            Remote::Audio(t) => player::Cmd::Audio(t),
            Remote::Speed(x) => player::Cmd::Speed(x.clamp(0.25, 4.0)),
            Remote::SubtitleDelay(s) => player::Cmd::SubtitleDelay(s.clamp(-120.0, 120.0)),
            Remote::AudioDelay(s) => player::Cmd::AudioDelay(s.clamp(-10.0, 10.0)),
            Remote::Stop => return None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys() {
        let k = new_key().unwrap();
        assert_eq!(k.len(), 32);
        assert_ne!(k, new_key().unwrap());
        assert!(same_key(&k, &k));
        assert!(!same_key(&k[1..], &k));
        assert!(!same_key("", "")); // no key made yet: nobody gets in
    }

    #[test]
    fn remote_commands_from_json() {
        let r = |s: &str| serde_json::from_str::<Remote>(s).unwrap();
        assert!(matches!(r(r#"{"action":"pause","value":true}"#), Remote::Pause(true)));
        assert!(matches!(r(r#"{"action":"skip","value":-10}"#), Remote::Skip(s) if s == -10.0));
        assert!(matches!(r(r#"{"action":"subtitle","value":null}"#), Remote::Subtitle(None)));
        assert!(matches!(r(r#"{"action":"fullscreen"}"#), Remote::Fullscreen));
        assert!(matches!(r(r#"{"action":"volume","value":900}"#).to_player(), Some(player::Cmd::Volume(v)) if v == 125.0));
        assert!(matches!(r(r#"{"action":"speed","value":0}"#).to_player(), Some(player::Cmd::Speed(x)) if x == 0.25));
        assert!(matches!(r(r#"{"action":"subtitleDelay","value":-0.5}"#).to_player(), Some(player::Cmd::SubtitleDelay(s)) if s == -0.5));
        assert!(r(r#"{"action":"stop"}"#).to_player().is_none());
    }

    #[test]
    fn requests_nobody_takes_fail_and_results_expire() {
        let mut p = Phone::default();
        let id = p.add_job("movie:1".into(), 100);
        assert_eq!(p.jobs(105)[0].state, JobState::Sent);
        assert_eq!(p.jobs(100 + TAKE_SECS + 1)[0].state, JobState::Failed);
        assert!(p.jobs(100 + TAKE_SECS + 1 + KEEP_SECS).is_empty());
        assert_eq!(p.add_job("movie:1".into(), 900), id + 1);
    }

    #[test]
    fn virtual_adapters_come_last() {
        assert!(is_virtual("vEthernet (WSL)"));
        assert!(!is_virtual("Wi-Fi"));
    }
}
