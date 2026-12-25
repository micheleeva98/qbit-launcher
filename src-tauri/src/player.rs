//! Opening the movie. VLC and mpv accept the audio/subtitle language on the
//! command line, so they're preferred when installed. Any other player is
//! opened through Windows' default app and picks its own tracks.

use crate::screens;
use serde::Serialize;
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Vlc,
    Mpv,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    pub kind: Kind,
    pub path: String,
}

/// ISO 639-1 -> codes players may see in MKV/MP4 track tags (639-2 B/T + 639-1).
pub fn lang_codes(code: &str) -> Vec<&'static str> {
    match code {
        "it" => vec!["it", "ita"],
        "en" => vec!["en", "eng"],
        "fr" => vec!["fr", "fre", "fra"],
        "es" => vec!["es", "spa"],
        "de" => vec!["de", "ger", "deu"],
        "pt" => vec!["pt", "por"],
        "ru" => vec!["ru", "rus"],
        "ja" => vec!["ja", "jpn"],
        "ko" => vec!["ko", "kor"],
        "zh" => vec!["zh", "chi", "zho"],
        "hi" => vec!["hi", "hin"],
        "pl" => vec!["pl", "pol"],
        "nl" => vec!["nl", "dut", "nld"],
        "tr" => vec!["tr", "tur"],
        "ar" => vec!["ar", "ara"],
        "sv" => vec!["sv", "swe"],
        _ => vec![],
    }
}

/// Command-line arguments (before the file). `audio`: ISO 639-1 or "any";
/// `subs`: ISO 639-1 or "none".
pub fn args(kind: Kind, audio: &str, subs: &str, sub_file: Option<&str>) -> Vec<String> {
    let a = lang_codes(audio).join(",");
    let s = lang_codes(subs).join(",");
    let mut out = Vec::new();
    match kind {
        Kind::Vlc => {
            if !a.is_empty() {
                out.push(format!("--audio-language={a}"));
            }
            if let Some(f) = sub_file {
                out.push(format!("--sub-file={f}"));
            } else if !s.is_empty() {
                out.push(format!("--sub-language={s}"));
            }
            // A new VLC process, so the language options apply even if VLC
            // is already open (an existing instance ignores them).
            out.push("--no-one-instance".into());
            // The launcher resumes where you stopped: VLC's own "continue
            // playback?" prompt would ask a second time.
            out.push("--qt-continue=0".into());
        }
        Kind::Mpv => {
            if !a.is_empty() {
                out.push(format!("--alang={a}"));
            }
            if let Some(f) = sub_file {
                out.push(format!("--sub-file={f}"));
            } else if !s.is_empty() {
                out.push(format!("--slang={s}"));
            }
            // a partly downloaded file: wait for data instead of quitting
            out.push("--cache=yes".into());
            out.push("--force-window=yes".into());
        }
    }
    out
}

fn candidates() -> Vec<(Kind, PathBuf)> {
    let mut c = Vec::new();
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    for base in [env("ProgramFiles"), env("ProgramFiles(x86)"), env("ProgramW6432")].into_iter().flatten() {
        c.push((Kind::Vlc, base.join("VideoLAN").join("VLC").join("vlc.exe")));
        c.push((Kind::Mpv, base.join("mpv").join("mpv.exe")));
    }
    if let Some(home) = env("USERPROFILE") {
        c.push((Kind::Mpv, home.join("scoop").join("shims").join("mpv.exe")));
        c.push((Kind::Vlc, home.join("scoop").join("apps").join("vlc").join("current").join("vlc.exe")));
    }
    if let Some(local) = env("LOCALAPPDATA") {
        c.push((Kind::Mpv, local.join("Programs").join("mpv").join("mpv.exe")));
        c.push((Kind::Mpv, local.join("Microsoft").join("WinGet").join("Links").join("mpv.exe")));
    }
    if let Some(path) = env("PATH") {
        for dir in std::env::split_paths(&path) {
            for (kind, name) in [(Kind::Vlc, "vlc"), (Kind::Mpv, "mpv")] {
                c.push((kind, dir.join(name)));
                c.push((kind, dir.join(format!("{name}.exe"))));
            }
        }
    }
    c
}

/// First installed VLC (preferred: most common on Windows) or mpv.
pub fn detect() -> Option<Player> {
    let all = candidates();
    for want in [Kind::Vlc, Kind::Mpv] {
        if let Some((k, p)) = all.iter().find(|(k, p)| *k == want && p.is_file()) {
            return Some(Player { kind: *k, path: p.to_string_lossy().into_owned() });
        }
    }
    None
}

/// How the launcher talks to a player it started: VLC's password-protected
/// web interface on 127.0.0.1, or mpv's JSON IPC (a named pipe on Windows).
/// Used to read the playback position (continue watching, subtitle reload).
#[derive(Debug, Clone)]
pub enum Control {
    Vlc { port: u16, password: String },
    Mpv { pipe: String },
}

/// A player we started.
pub struct Launched {
    pub child: std::process::Child,
    pub control: Option<Control>,
    /// file name inside the torrent
    pub name: String,
}

impl Launched {
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Close it (e.g. before deleting the file it has open, or a new Play).
    pub fn close(&mut self) {
        if self.alive() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn mpv_pipe_name(token: &str) -> String {
    if cfg!(windows) {
        format!(r"\\.\pipe\qbl-mpv-{token}")
    } else {
        std::env::temp_dir().join(format!("qbl-mpv-{token}.sock")).to_string_lossy().into_owned()
    }
}

fn free_port() -> Option<u16> {
    std::net::TcpListener::bind("127.0.0.1:0").ok()?.local_addr().ok().map(|a| a.port())
}

fn token() -> String {
    let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{:x}{:x}", n, std::process::id() as u128 * 2654435761)
}

/// Start the player. `start_sec`: resume position.
/// `name`: the file's name inside the torrent.
pub fn launch(player: &Player, file: &str, name: &str, audio: &str, subs: &str, sub_file: Option<&str>, start_sec: Option<f64>, fullscreen: bool) -> std::io::Result<Launched> {
    let mut cmd = std::process::Command::new(&player.path);
    cmd.args(args(player.kind, audio, subs, sub_file));
    let mut control = None;
    match player.kind {
        Kind::Vlc => {
            if let Some(port) = free_port() {
                let pw = token();
                cmd.args(["--extraintf=http", "--http-host=127.0.0.1", &format!("--http-port={port}"), &format!("--http-password={pw}")]);
                control = Some(Control::Vlc { port, password: pw });
            }
            if let Some(t) = start_sec {
                cmd.arg(format!("--start-time={t:.0}"));
            }
        }
        Kind::Mpv => {
            let pipe = mpv_pipe_name(&token());
            cmd.arg(format!("--input-ipc-server={pipe}"));
            control = Some(Control::Mpv { pipe });
            if let Some(t) = start_sec {
                cmd.arg(format!("--start={t:.0}"));
            }
        }
    }
    if fullscreen {
        cmd.arg("--fullscreen"); // same name in both
    }
    let child = cmd.arg(file).spawn()?;
    Ok(Launched { child, control, name: name.into() })
}

/// Current position in seconds.
pub async fn position(c: &Control) -> Option<f64> {
    status(c).await.map(|s| s.time)
}

pub async fn status(c: &Control) -> Option<PlayerStatus> {
    match c {
        Control::Vlc { port, password } => vlc_status(*port, password).await,
        Control::Mpv { pipe } => mpv_status(pipe).await,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PlayerStatus {
    pub time: f64,
    pub length: f64,
    /// "playing", "paused" or "stopped"
    pub stopped: bool,
}

/// VLC's status, after running a command if given.
async fn vlc_request(port: u16, password: &str, cmd: Option<(&str, String)>) -> Option<serde_json::Value> {
    let http = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(3)).build().ok()?;
    let mut rb = http.get(format!("http://127.0.0.1:{port}/requests/status.json")).basic_auth("", Some(password));
    if let Some((c, v)) = cmd {
        rb = rb.query(&[("command", c.to_string()), ("val", v)]);
    }
    rb.send().await.ok()?.error_for_status().ok()?.json().await.ok()
}

async fn vlc_status(port: u16, password: &str) -> Option<PlayerStatus> {
    vlc_parse(&vlc_request(port, password, None).await?)
}

fn vlc_parse(v: &serde_json::Value) -> Option<PlayerStatus> {
    Some(PlayerStatus {
        time: v.get("time").and_then(|t| t.as_f64())?,
        length: v.get("length").and_then(|t| t.as_f64()).unwrap_or(0.0),
        stopped: v.get("state").and_then(|t| t.as_str()) == Some("stopped"),
    })
}

// ---- remote control (phone page) -----------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Cmd {
    Pause(bool),
    Skip(f64),
    Seek(f64),
    /// percent
    Volume(f64),
    Fullscreen,
    /// None = off
    Subtitle(Option<i64>),
    Audio(i64),
    /// 1 = normal
    Speed(f64),
    /// seconds; positive = later than the picture
    SubtitleDelay(f64),
    AudioDelay(f64),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Track {
    pub id: i64,
    /// language and/or description as the player gives them; can be empty
    pub label: String,
    /// None: the player doesn't say (VLC)
    pub selected: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub time: f64,
    pub length: f64,
    pub paused: bool,
    /// percent
    pub volume: f64,
    /// 1 = normal
    pub speed: f64,
    /// seconds; positive = later than the picture
    pub subtitle_delay: f64,
    pub audio_delay: f64,
    pub audio: Vec<Track>,
    pub subtitles: Vec<Track>,
}

/// VLC's volume scale: 256 = 100%.
const VLC_FULL: f64 = 256.0;

pub async fn command(c: &Control, cmd: Cmd) -> bool {
    match c {
        Control::Vlc { port, password } => {
            let (name, val) = match cmd {
                Cmd::Pause(true) => ("pl_forcepause", String::new()),
                Cmd::Pause(false) => ("pl_forceresume", String::new()),
                Cmd::Skip(s) => ("seek", format!("{s:+.0}")),
                Cmd::Seek(s) => ("seek", format!("{s:.0}")),
                Cmd::Volume(v) => ("volume", format!("{:.0}", v / 100.0 * VLC_FULL)),
                Cmd::Fullscreen => ("fullscreen", String::new()),
                Cmd::Subtitle(t) => ("subtitle_track", t.unwrap_or(-1).to_string()),
                Cmd::Audio(t) => ("audio_track", t.to_string()),
                Cmd::Speed(x) => ("rate", x.to_string()),
                Cmd::SubtitleDelay(s) => ("subdelay", s.to_string()),
                Cmd::AudioDelay(s) => ("audiodelay", s.to_string()),
            };
            vlc_request(*port, password, Some((name, val))).await.is_some()
        }
        Control::Mpv { pipe } => {
            use serde_json::json;
            let line = json!({ "request_id": 9, "command": match cmd {
                Cmd::Pause(p) => json!(["set_property", "pause", p]),
                Cmd::Skip(s) => json!(["seek", s, "relative+exact"]),
                Cmd::Seek(s) => json!(["seek", s, "absolute+exact"]),
                Cmd::Volume(v) => json!(["set_property", "volume", v]),
                Cmd::Fullscreen => json!(["cycle", "fullscreen"]),
                Cmd::Subtitle(Some(t)) => json!(["set_property", "sid", t]),
                Cmd::Subtitle(None) => json!(["set_property", "sid", "no"]),
                Cmd::Audio(t) => json!(["set_property", "aid", t]),
                Cmd::Speed(x) => json!(["set_property", "speed", x]),
                Cmd::SubtitleDelay(s) => json!(["set_property", "sub-delay", s]),
                Cmd::AudioDelay(s) => json!(["set_property", "audio-delay", s]),
            }});
            mpv_request(pipe, &format!("{line}\n"), 9).await.is_some_and(|v| v.get("error").and_then(|e| e.as_str()) == Some("success"))
        }
    }
}

/// None: no answer, or nothing is open in it.
pub async fn remote_status(c: &Control) -> Option<RemoteStatus> {
    match c {
        Control::Vlc { port, password } => vlc_remote(&vlc_request(*port, password, None).await?),
        Control::Mpv { pipe } => mpv_remote(&mpv_get(pipe, &["time-pos", "duration", "idle-active", "pause", "volume", "track-list", "speed", "sub-delay", "audio-delay"]).await?),
    }
}

fn vlc_remote(v: &serde_json::Value) -> Option<RemoteStatus> {
    let st = vlc_parse(v).filter(|s| !s.stopped)?;
    let (audio, subtitles) = vlc_tracks(v);
    let num = |k: &str| v.get(k).and_then(|x| x.as_f64());
    Some(RemoteStatus {
        time: st.time,
        length: st.length,
        paused: v.get("state").and_then(|s| s.as_str()) == Some("paused"),
        // negative while VLC has no sound output open
        speed: num("rate").unwrap_or(1.0),
        subtitle_delay: hundredths(num("subtitledelay")),
        audio_delay: hundredths(num("audiodelay")),
        volume: (v.get("volume").and_then(|x| x.as_f64()).unwrap_or(0.0).max(0.0) / VLC_FULL * 100.0).round(),
        audio,
        subtitles,
    })
}

/// Audio and subtitle tracks. VLC translates the names in this list ("Stream
/// 1" / "Flusso 1", "Type" / "Tipo"), so tracks are told apart by their
/// values: audio has a sample rate, video has a frame size.
fn vlc_tracks(v: &serde_json::Value) -> (Vec<Track>, Vec<Track>) {
    let (mut audio, mut subs) = (Vec::new(), Vec::new());
    let streams = v.pointer("/information/category").and_then(|c| c.as_object());
    for (name, info) in streams.into_iter().flatten().filter(|(k, _)| *k != "meta") {
        let Some(id) = name.rsplit(|c: char| !c.is_ascii_digit()).next().and_then(|n| n.parse().ok()) else { continue };
        let Some(info) = info.as_object() else { continue };
        let values = || info.values().filter_map(|x| x.as_str());
        let field = |keys: &[&str]| keys.iter().find_map(|k| info.get(*k)?.as_str()).map(|s| s.trim().to_string());
        let label = [field(&["Language", "Lingua"]), field(&["Description", "Descrizione"])].into_iter().flatten().collect::<Vec<_>>().join(" · ");
        let track = Track { id, label, selected: None };
        if values().any(|x| x.trim_end().ends_with(" Hz")) {
            audio.push(track);
        } else if !values().any(is_frame_size) {
            subs.push(track);
        }
    }
    audio.sort_by_key(|t| t.id);
    subs.sort_by_key(|t| t.id);
    (audio, subs)
}

/// "1920x1080"
fn is_frame_size(s: &str) -> bool {
    s.split_once('x').is_some_and(|(w, h)| [w, h].iter().all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())))
}

fn mpv_remote(v: &[serde_json::Value]) -> Option<RemoteStatus> {
    if v[2].as_bool() == Some(true) {
        return None;
    }
    let tracks = |kind: &str| -> Vec<Track> {
        let s = |t: &serde_json::Value, k: &str| t.get(k).and_then(|x| x.as_str()).map(String::from);
        v[5].as_array()
            .into_iter()
            .flatten()
            .filter(|t| t.get("type").and_then(|x| x.as_str()) == Some(kind))
            .filter_map(|t| {
                Some(Track {
                    id: t.get("id")?.as_i64()?,
                    label: [s(t, "lang"), s(t, "title")].into_iter().flatten().collect::<Vec<_>>().join(" · "),
                    selected: t.get("selected").and_then(|x| x.as_bool()),
                })
            })
            .collect()
    };
    Some(RemoteStatus {
        time: v[0].as_f64().unwrap_or(0.0),
        length: v[1].as_f64().unwrap_or(0.0),
        paused: v[3].as_bool().unwrap_or(false),
        speed: v[6].as_f64().unwrap_or(1.0),
        subtitle_delay: hundredths(v[7].as_f64()),
        audio_delay: hundredths(v[8].as_f64()),
        volume: v[4].as_f64().unwrap_or(100.0).round(),
        audio: tracks("audio"),
        subtitles: tracks("sub"),
    })
}

/// Players count in floats: -0.30000001 -> -0.3
fn hundredths(x: Option<f64>) -> f64 {
    (x.unwrap_or(0.0) * 100.0).round() / 100.0
}

// ---- which screen it's on ----------------------------------------------------------

/// The process that owns the window. mpv can be started through a small
/// "shim" (Scoop), so it's asked for its own id.
pub async fn window_pid(c: &Control, child: u32) -> u32 {
    match c {
        Control::Vlc { .. } => child,
        Control::Mpv { pipe } => mpv_get(pipe, &["pid"]).await.and_then(|v| v[0].as_u64()).map_or(child, |p| p as u32),
    }
}

/// None: no answer, or no picture yet.
async fn is_fullscreen(c: &Control) -> Option<bool> {
    match c {
        Control::Vlc { port, password } => {
            let v = vlc_request(*port, password, None).await?;
            // VLC reports the picture's size and shape only once there is one
            v.get("aspectratio")?;
            v.get("fullscreen").map(|f| f.as_bool().unwrap_or(f.as_f64() == Some(1.0)))
        }
        Control::Mpv { pipe } => {
            let v = mpv_get(pipe, &["fullscreen", "vo-configured"]).await?;
            v[0].as_bool().filter(|_| v[1].as_bool() == Some(true))
        }
    }
}

/// Check again and again until it's true (gives true) or `ms` have passed.
/// (A macro: a function taking async closures isn't `Send` across tasks.)
macro_rules! wait_until {
    ($ms:expr, $check:expr) => {{
        let end = std::time::Instant::now() + std::time::Duration::from_millis($ms);
        loop {
            if $check {
                break true;
            }
            if std::time::Instant::now() >= end {
                break false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }};
}

async fn set_fullscreen(c: &Control, on: bool) -> bool {
    for _ in 0..3 {
        if is_fullscreen(c).await == Some(on) {
            return true;
        }
        command(c, Cmd::Fullscreen).await; // it only toggles
        if wait_until!(1500, is_fullscreen(c).await == Some(on)) {
            return true;
        }
    }
    false
}

/// Put the player's window on a screen (screens::Screen id). A full-screen
/// window can't be moved as it is: it leaves full screen, moves and returns.
/// `just_started`: wait for the window, and make it full screen at the end.
pub async fn move_to_screen(c: &Control, child: u32, screen: &str, just_started: bool) -> bool {
    if let (Control::Mpv { pipe }, true) = (c, just_started) {
        // it needs a moment before it answers
        wait_until!(5_000, mpv_get(pipe, &["pid"]).await.is_some());
    }
    let pid = window_pid(c, child).await;
    let there = || screens::screen_of(pid).as_deref() == Some(screen);
    let full = if just_started {
        // the picture can take a while with a partly downloaded file
        wait_until!(15_000, screens::screen_of(pid).is_some());
        if !there() {
            screens::move_window(pid, screen);
        }
        // or it was closed meanwhile
        wait_until!(30_000, is_fullscreen(c).await.is_some() || screens::screen_of(pid).is_none());
        if is_fullscreen(c).await.is_none() {
            return there();
        }
        true
    } else {
        is_fullscreen(c).await == Some(true)
    };
    for _ in 0..3 {
        if !there() {
            if is_fullscreen(c).await == Some(true) {
                set_fullscreen(c, false).await;
            }
            screens::move_window(pid, screen);
            wait_until!(1500, there());
        }
        if full {
            set_fullscreen(c, true).await;
        }
        // going full screen can still bring it back to the old one
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        if there() {
            return true;
        }
    }
    false
}

/// Load a subtitle file into the running player and show it, without
/// restarting it. false: the player didn't take it.
pub async fn add_subtitle(c: &Control, path: &str) -> bool {
    match c {
        Control::Vlc { port, password } => {
            // VLC answers 200 whether or not the subtitle loaded, so count its
            // streams before and after. Versions differ on whether `val` is a
            // path or a file:// URI: try both.
            let status = |cmd: Option<(&'static str, String)>| vlc_request(*port, password, cmd);
            let streams = |v: &serde_json::Value| {
                v.pointer("/information/category").and_then(|c| c.as_object()).map(|c| c.keys().filter(|k| *k != "meta").count()).unwrap_or(0)
            };
            let Some(before) = status(None).await.map(|v| streams(&v)) else { return false };
            let mut vals = vec![path.to_string()];
            if let Ok(uri) = url::Url::from_file_path(path) {
                vals.push(uri.to_string());
            }
            for val in vals {
                if status(Some(("addsubtitle", val))).await.is_none() {
                    return false;
                }
                // VLC opens it asynchronously
                for _ in 0..6 {
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                    if status(None).await.is_some_and(|v| streams(&v) > before) {
                        return true;
                    }
                }
            }
            false
        }
        Control::Mpv { pipe } => {
            let cmd = serde_json::json!({ "command": ["sub-add", path, "select"], "request_id": 9 });
            mpv_request(pipe, &format!("{cmd}\n"), 9).await.is_some_and(|v| v.get("error").and_then(|e| e.as_str()) == Some("success"))
        }
    }
}

/// Send one mpv IPC command and wait (2 s) for the answer with this request_id.
async fn mpv_request(pipe: &str, line: &str, id: i64) -> Option<serde_json::Value> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    #[cfg(windows)]
    let stream = tokio::net::windows::named_pipe::ClientOptions::new().open(pipe).ok()?;
    #[cfg(unix)]
    let stream = tokio::net::UnixStream::connect(pipe).await.ok()?;
    let (r, mut w) = tokio::io::split(stream);
    w.write_all(line.as_bytes()).await.ok()?;
    let mut lines = BufReader::new(r).lines();
    let read = async {
        while let Ok(Some(l)) = lines.next_line().await {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&l) {
                if v.get("request_id").and_then(|x| x.as_i64()) == Some(id) {
                    return Some(v);
                }
            }
        }
        None
    };
    tokio::time::timeout(std::time::Duration::from_secs(2), read).await.ok()?
}

/// mpv properties via its JSON IPC, in the order asked (null: not available,
/// e.g. no file loaded). Skips event lines; waits up to 2 s.
async fn mpv_get(pipe: &str, props: &[&str]) -> Option<Vec<serde_json::Value>> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    #[cfg(windows)]
    let stream = tokio::net::windows::named_pipe::ClientOptions::new().open(pipe).ok()?;
    #[cfg(unix)]
    let stream = tokio::net::UnixStream::connect(pipe).await.ok()?;
    let (r, mut w) = tokio::io::split(stream);
    let ask: String =
        props.iter().enumerate().map(|(i, p)| format!("{}\n", serde_json::json!({ "command": ["get_property", p], "request_id": i + 1 }))).collect();
    w.write_all(ask.as_bytes()).await.ok()?;
    let mut lines = BufReader::new(r).lines();
    let mut got = vec![None; props.len()];
    let read = async {
        while got.iter().any(|g| g.is_none()) {
            let Ok(Some(line)) = lines.next_line().await else { break };
            let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            let id = v.get("request_id").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            if let Some(slot) = id.checked_sub(1).and_then(|i| got.get_mut(i)) {
                *slot = Some(v.get_mut("data").map(|d| d.take()).unwrap_or_default());
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(2), read).await.ok()?;
    Some(got.into_iter().map(|g| g.unwrap_or_default()).collect())
}

async fn mpv_status(pipe: &str) -> Option<PlayerStatus> {
    let v = mpv_get(pipe, &["time-pos", "duration", "idle-active"]).await?;
    Some(PlayerStatus { time: v[0].as_f64().unwrap_or(0.0), length: v[1].as_f64().unwrap_or(0.0), stopped: v[2].as_bool().unwrap_or(false) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vlc_args() {
        assert_eq!(
            args(Kind::Vlc, "it", "en", None),
            vec!["--audio-language=it,ita", "--sub-language=en,eng", "--no-one-instance", "--qt-continue=0"]
        );
        assert_eq!(args(Kind::Vlc, "any", "none", None), vec!["--no-one-instance", "--qt-continue=0"]);
        assert_eq!(
            args(Kind::Vlc, "it", "en", Some("C:/m/Dune.en.srt")),
            vec!["--audio-language=it,ita", "--sub-file=C:/m/Dune.en.srt", "--no-one-instance", "--qt-continue=0"]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn mpv_ipc_position() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let pipe = mpv_pipe_name(&format!("test{}", std::process::id()));
        let _ = std::fs::remove_file(&pipe);
        let l = tokio::net::UnixListener::bind(&pipe).unwrap();
        tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            let (r, mut w) = tokio::io::split(s);
            let mut lines = BufReader::new(r).lines();
            let mut n = 0;
            while let Ok(Some(_)) = lines.next_line().await {
                n += 1;
                if n == 3 {
                    break;
                }
            }
            w.write_all(b"{\"event\":\"playback-restart\"}\n{\"data\":1234.5,\"request_id\":1,\"error\":\"success\"}\n{\"data\":5400.0,\"request_id\":2,\"error\":\"success\"}\n{\"data\":false,\"request_id\":3,\"error\":\"success\"}\n").await.unwrap();
        });
        let st = status(&Control::Mpv { pipe: pipe.clone() }).await.expect("status");
        assert_eq!(st.time, 1234.5);
        assert_eq!(st.length, 5400.0);
        assert!(!st.stopped);
        let _ = std::fs::remove_file(&pipe);
    }

    #[test]
    fn vlc_remote_status_in_any_language() {
        let status = |stream: &str, kind: &str, lang: &str| {
            serde_json::json!({
                "time": 61, "length": 5400, "state": "paused", "volume": 128,
                "information": { "category": {
                    "meta": { "filename": "Heat.mkv" },
                    format!("{stream} 0"): { kind: "Video", "a": "1920x1080", "b": "24" },
                    format!("{stream} 2"): { kind: "x", lang: "English" },
                    format!("{stream} 1"): { kind: "Audio", lang: "Italian", "c": "48000 Hz" },
                }}
            })
        };
        for v in [status("Stream", "Type", "Language"), status("Flusso", "Tipo", "Lingua")] {
            let r = vlc_remote(&v).unwrap();
            assert!(r.paused);
            assert_eq!(r.volume, 50.0);
            assert_eq!(r.audio, vec![Track { id: 1, label: "Italian".into(), selected: None }]);
            assert_eq!(r.subtitles, vec![Track { id: 2, label: "English".into(), selected: None }]);
        }
        assert!(vlc_remote(&serde_json::json!({ "time": 0, "state": "stopped" })).is_none());
    }

    #[test]
    fn mpv_args() {
        assert_eq!(args(Kind::Mpv, "de", "none", None), vec!["--alang=de,ger,deu", "--cache=yes", "--force-window=yes"]);
    }

    #[test]
    fn detect_finds_player_on_path() {
        let dir = std::env::temp_dir().join(format!("qbl-player-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("mpv"), b"").unwrap();
        // SAFETY: test-only env change, single-threaded section for this var.
        let old = std::env::var_os("PATH");
        unsafe { std::env::set_var("PATH", &dir) };
        let found = detect();
        unsafe {
            match old {
                Some(v) => std::env::set_var("PATH", v),
                None => std::env::remove_var("PATH"),
            }
        }
        std::fs::remove_dir_all(&dir).unwrap();
        let p = found.expect("mpv on PATH");
        assert_eq!(p.kind, Kind::Mpv);
    }

    /// With real players and a video of a minute or more:
    /// QBL_TEST_VIDEO=... cargo test live_ -- --ignored --nocapture --test-threads 1
    fn live_players() -> (String, Vec<Player>) {
        let video = std::env::var("QBL_TEST_VIDEO").expect("QBL_TEST_VIDEO");
        let all = candidates();
        let players = [Kind::Vlc, Kind::Mpv]
            .into_iter()
            .filter_map(|want| all.iter().find(|(k, p)| *k == want && p.is_file()))
            .map(|(k, p)| Player { kind: *k, path: p.to_string_lossy().into_owned() })
            .collect::<Vec<_>>();
        assert!(!players.is_empty(), "no VLC or mpv here");
        (video, players)
    }

    #[tokio::test]
    #[ignore]
    async fn live_full_screen_speed_and_timing() {
        let (video, players) = live_players();
        for p in players {
            let mut l = launch(&p, &video, "x", "any", "none", None, None, false).unwrap();
            let c = l.control.clone().unwrap();
            assert!(wait_until!(20_000, is_fullscreen(&c).await.is_some()), "{:?}: no picture", p.kind);
            for on in [true, false, true] {
                assert!(set_fullscreen(&c, on).await, "{:?}: full screen {on}", p.kind);
            }
            for cmd in [Cmd::Speed(1.25), Cmd::SubtitleDelay(-0.75), Cmd::AudioDelay(0.15)] {
                assert!(command(&c, cmd).await, "{:?}: {cmd:?}", p.kind);
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            let s = remote_status(&c).await.unwrap();
            assert_eq!((s.speed, s.subtitle_delay, s.audio_delay), (1.25, -0.75, 0.15), "{:?}", p.kind);
            l.close();
        }
    }

    /// Needs two screens (Windows).
    #[tokio::test]
    #[ignore]
    async fn live_moves_between_screens() {
        let (video, players) = live_players();
        let all = screens::list();
        println!("{all:#?}");
        assert!(all.len() > 1, "needs two screens");
        for p in players {
            // started on each screen in turn, then moved to all of them
            for first in &all {
                let mut l = launch(&p, &video, "x", "any", "none", None, None, false).unwrap();
                let (c, id) = (l.control.clone().unwrap(), l.child.id());
                assert!(move_to_screen(&c, id, &first.id, true).await, "{:?}: start on {first:?}", p.kind);
                assert_eq!(is_fullscreen(&c).await, Some(true));
                for s in all.iter().rev().chain(&all) {
                    let t = std::time::Instant::now();
                    assert!(move_to_screen(&c, id, &s.id, false).await, "{:?}: to {s:?}", p.kind);
                    assert_eq!(is_fullscreen(&c).await, Some(true));
                    println!("{:?} -> {} in {:?}", p.kind, s.name, t.elapsed());
                }
                // in a window: stays in a window
                assert!(set_fullscreen(&c, false).await);
                assert!(move_to_screen(&c, id, &first.id, false).await);
                assert_eq!(is_fullscreen(&c).await, Some(false));
                l.close();
            }
        }
    }
}
