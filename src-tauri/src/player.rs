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
fn lang_codes(code: &str) -> Vec<&'static str> {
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

/// A player we started. For VLC, a password-protected web interface on
/// 127.0.0.1 lets the launcher read the playback position (to reload with
/// another subtitle at the same point).
pub struct Launched {
    pub child: std::process::Child,
    pub control: Option<(u16, String)>,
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
                control = Some((port, pw));
            }
            if let Some(t) = start_sec {
                cmd.arg(format!("--start-time={t:.0}"));
            }
        }
        Kind::Mpv => {
            if let Some(t) = start_sec {
                cmd.arg(format!("--start={t:.0}"));
            }
        }
    }
    let child = cmd.arg(file).spawn()?;
    Ok(Launched { child, control })
}

/// VLC's current position in seconds, via its web interface.
pub async fn vlc_time(port: u16, password: &str) -> Option<f64> {
    vlc_status(port, password).await.map(|s| s.time)
}

#[derive(Debug, Clone, Copy)]
pub struct VlcStatus {
    pub time: f64,
    pub length: f64,
    /// "playing", "paused" or "stopped"
    pub stopped: bool,
}

pub async fn vlc_status(port: u16, password: &str) -> Option<VlcStatus> {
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
    Some(VlcStatus {
        time: v.get("time").and_then(|t| t.as_f64())?,
        length: v.get("length").and_then(|t| t.as_f64()).unwrap_or(0.0),
        stopped: v.get("state").and_then(|t| t.as_str()) == Some("stopped"),
    })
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
