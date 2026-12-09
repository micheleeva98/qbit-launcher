//! Opening the movie. VLC and mpv accept the audio/subtitle language on the
//! command line, so they're preferred when installed. Any other player is
//! opened through Windows' default app and picks its own tracks.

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
pub fn launch(player: &Player, file: &str, audio: &str, subs: &str, sub_file: Option<&str>, start_sec: Option<f64>) -> std::io::Result<Launched> {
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
    let child = cmd.arg(file).spawn()?;
    Ok(Launched { child, control })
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

async fn vlc_status(port: u16, password: &str) -> Option<PlayerStatus> {
    let http = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(3)).build().ok()?;
    let v: serde_json::Value = http
        .get(format!("http://127.0.0.1:{port}/requests/status.json"))
        .basic_auth("", Some(password))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    Some(PlayerStatus {
        time: v.get("time").and_then(|t| t.as_f64())?,
        length: v.get("length").and_then(|t| t.as_f64()).unwrap_or(0.0),
        stopped: v.get("state").and_then(|t| t.as_str()) == Some("stopped"),
    })
}

/// Load a subtitle file into the running player and show it, without
/// restarting it. false: the player didn't take it.
pub async fn add_subtitle(c: &Control, path: &str) -> bool {
    match c {
        Control::Vlc { port, password } => {
            // VLC answers 200 whether or not the subtitle loaded, so count its
            // streams before and after. Versions differ on whether `val` is a
            // path or a file:// URI: try both.
            let Ok(http) = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(3)).build() else { return false };
            let status = |cmd: Option<(&'static str, String)>| {
                let mut rb = http.get(format!("http://127.0.0.1:{port}/requests/status.json")).basic_auth("", Some(password));
                if let Some((c, v)) = cmd {
                    rb = rb.query(&[("command", c.to_string()), ("val", v)]);
                }
                async move { rb.send().await.ok()?.error_for_status().ok()?.json::<serde_json::Value>().await.ok() }
            };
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

/// mpv's position via its JSON IPC: ask for time-pos, duration and
/// idle-active, read answers (skipping event lines) for up to 2 s.
async fn mpv_status(pipe: &str) -> Option<PlayerStatus> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    #[cfg(windows)]
    let stream = tokio::net::windows::named_pipe::ClientOptions::new().open(pipe).ok()?;
    #[cfg(unix)]
    let stream = tokio::net::UnixStream::connect(pipe).await.ok()?;
    let (r, mut w) = tokio::io::split(stream);
    let q = concat!(
        r#"{"command":["get_property","time-pos"],"request_id":1}"#, "\n",
        r#"{"command":["get_property","duration"],"request_id":2}"#, "\n",
        r#"{"command":["get_property","idle-active"],"request_id":3}"#, "\n",
    );
    w.write_all(q.as_bytes()).await.ok()?;
    let mut lines = BufReader::new(r).lines();
    let (mut time, mut length, mut idle) = (None, None, None);
    let read = async {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            let data = v.get("data");
            match v.get("request_id").and_then(|x| x.as_i64()) {
                // error "property unavailable" (no file loaded) -> null
                Some(1) => time = Some(data.and_then(|d| d.as_f64())),
                Some(2) => length = Some(data.and_then(|d| d.as_f64())),
                Some(3) => idle = Some(data.and_then(|d| d.as_bool()).unwrap_or(false)),
                _ => {}
            }
            if time.is_some() && length.is_some() && idle.is_some() {
                break;
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(2), read).await.ok()?;
    let idle = idle.unwrap_or(false);
    Some(PlayerStatus { time: time.flatten().unwrap_or(0.0), length: length.flatten().unwrap_or(0.0), stopped: idle })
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
}
