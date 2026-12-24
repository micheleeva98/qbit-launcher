//! Downloads started from the launcher: what movie each torrent is (kept in a
//! small JSON file), which file is the movie, how much of it is downloaded
//! contiguously from the start, and where it is on disk.

use crate::qbit::{TorrentFile, TorrentInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

pub const TAG: &str = "qbit-launcher";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DownloadMeta {
    pub tmdb_id: Option<i64>,
    pub title: String,
    pub year: Option<i32>,
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    /// minutes (TMDB)
    pub runtime: Option<i64>,
    pub release_name: String,
    pub added_at: i64,
    /// Other files in the torrent were set to "do not download".
    pub focused: bool,
    /// Preferences at download time, used to pick tracks on Play.
    pub audio_language: Option<String>,
    pub subtitle_language: Option<String>,
    /// unix time of the first Play
    pub watched_at: Option<i64>,
    /// unix time of the last Play (or of the last position saved while
    /// playing): auto-delete counts from here
    pub last_played_at: Option<i64>,
    /// never auto-delete
    pub keep: bool,
    pub seed_stopped: bool,
    /// downloaded subtitle file
    pub subtitle_path: Option<String>,
    /// age rating at download time (e.g. "VM14")
    pub certification: Option<String>,
    // ---- TV (media == "tv"; tmdb_id is the show's id)
    pub media: Option<String>,
    pub season: Option<i32>,
    /// None for a season pack
    pub episode: Option<i32>,
    /// episodes played, as "S01E03"
    pub watched_episodes: Vec<String>,
    /// Season pack used for single episodes: only these ("S01E05") are
    /// downloaded, the other episode files are set to "do not download".
    /// Empty = every episode in the torrent.
    pub wanted_episodes: Vec<String>,
    /// video path -> OpenSubtitles file ids tried for it, current one last
    pub subtitle_tried: HashMap<String, Vec<i64>>,
    /// Where playback stopped, per file (name inside the torrent). Removed
    /// once the file is watched to the end.
    pub positions: HashMap<String, Position>,
    /// Files (names inside the torrent) played to the end in a player the
    /// launcher could follow (VLC/mpv).
    pub finished: Vec<String>,
    /// Files opened in VLC/mpv, whose position the launcher follows. For
    /// the others (another player) a Play is all we know.
    pub tracked: Vec<String>,
    /// Added stopped; started once this download's current file is complete
    /// (next episode fetched while you watch, without slowing the current one).
    pub queued_after: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Position {
    /// seconds
    pub sec: f64,
    /// length in seconds (0 = unknown)
    pub len: f64,
    /// unix time saved
    pub at: i64,
}

/// Where to save a playback position. None: don't keep one (just started,
/// or watched to the end: last 7% or last 2 minutes, i.e. the credits).
pub fn position_to_keep(sec: f64, len: f64) -> Option<(f64, f64)> {
    if sec < 60.0 {
        return None;
    }
    if len > 0.0 && (sec >= len * 0.93 || len - sec < 120.0) {
        return None;
    }
    Some((sec, len))
}

impl DownloadMeta {
    pub fn is_tv(&self) -> bool {
        self.media.as_deref() == Some("tv")
    }

    /// When it was last played (older downloads only know the first Play).
    pub fn last_played(&self) -> Option<i64> {
        self.last_played_at.or(self.watched_at)
    }

    /// Nothing left to watch in this file: played to the end in VLC/mpv, or
    /// opened in another player (where the launcher can't tell). A saved
    /// position always means "not finished".
    pub fn file_done(&self, name: &str) -> bool {
        if self.positions.contains_key(name) {
            return false;
        }
        !self.tracked.iter().any(|f| f == name) || self.finished.iter().any(|f| f == name)
    }
}

/// "S01E02", "s1e2", "1x02" anywhere in a file name -> (season, episode).
pub fn parse_episode(name: &str) -> Option<(i32, i32)> {
    let b = name.as_bytes();
    let digits = |from: usize| -> (i32, usize) {
        let mut i = from;
        let mut v = 0i32;
        while i < b.len() && b[i].is_ascii_digit() && i - from < 4 {
            v = v * 10 + (b[i] - b'0') as i32;
            i += 1;
        }
        (v, i)
    };
    for i in 0..b.len() {
        let boundary = i == 0 || !b[i - 1].is_ascii_alphanumeric();
        if !boundary {
            continue;
        }
        // SxxEyy
        if (b[i] == b's' || b[i] == b'S') && i + 1 < b.len() && b[i + 1].is_ascii_digit() {
            let (s, j) = digits(i + 1);
            if j < b.len() && (b[j] == b'e' || b[j] == b'E') && j + 1 < b.len() && b[j + 1].is_ascii_digit() {
                let (e, _) = digits(j + 1);
                return Some((s, e));
            }
        }
        // NxNN
        if b[i].is_ascii_digit() {
            let (s, j) = digits(i);
            if j - i <= 2 && j < b.len() && (b[j] == b'x' || b[j] == b'X') && j + 1 < b.len() && b[j + 1].is_ascii_digit() {
                let (e, k) = digits(j + 1);
                if k - (j + 1) >= 2 && (k >= b.len() || !b[k].is_ascii_alphanumeric()) {
                    return Some((s, e));
                }
            }
        }
    }
    None
}

/// A download as seen by the low-disk-space cleanup.
pub struct CleanupItem {
    pub hash: String,
    /// last Play
    pub watched_at: Option<i64>,
    pub keep: bool,
    /// movie played, or every episode of a finished TV download played
    pub fully_watched: bool,
    pub size: i64,
}

/// Downloads to delete so that `free` gets back to at least `min_free`:
/// watched, not kept, oldest watched first, only as many as needed.
pub fn low_space_plan(items: &[CleanupItem], free: i64, min_free: i64) -> Vec<String> {
    if free >= min_free {
        return Vec::new();
    }
    let mut c: Vec<&CleanupItem> = items.iter().filter(|i| i.watched_at.is_some() && !i.keep && i.fully_watched).collect();
    c.sort_by_key(|i| i.watched_at);
    let mut freed = 0;
    let mut out = Vec::new();
    for i in c {
        if free + freed >= min_free {
            break;
        }
        freed += i.size.max(0);
        out.push(i.hash.clone());
    }
    out
}

pub type MetaStore = HashMap<String, DownloadMeta>;

fn store_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = crate::settings::config_dir(app).ok()?;
    Some(dir.join("downloads.json"))
}

pub fn load(app: &AppHandle) -> MetaStore {
    store_path(app).and_then(|p| crate::store::read_json(&p)).unwrap_or_default()
}

pub fn save(app: &AppHandle, store: &MetaStore) {
    if let Some(p) = store_path(app) {
        let _ = crate::store::write_json(&p, store);
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MainFile {
    /// index for torrents/filePrio
    pub index: i64,
    pub name: String,
    pub size: i64,
    pub progress: f64,
    /// bytes downloaded without gaps from the start of the file (approx.:
    /// piece granularity)
    pub contiguous_bytes: i64,
    /// last piece of the file is there (MP4/MKV players often need the end)
    pub tail_done: bool,
    /// absolute path, if the file exists on this machine
    pub path: Option<String>,
}

/// One episode file inside a TV download.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeFile {
    pub season: i32,
    pub episode: i32,
    #[serde(flatten)]
    pub file: MainFile,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatus {
    pub hash: String,
    pub name: String,
    pub state: String,
    pub progress: f64,
    pub dlspeed: i64,
    pub eta: i64,
    pub size: i64,
    pub num_seeds: i64,
    /// qBittorrent queue position (1 = first; 0 or less = queueing off)
    pub queue_pos: i64,
    /// this download's own speed limit in bytes/s (0 = none)
    pub dl_limit: i64,
    pub paused: bool,
    pub complete: bool,
    /// whole torrent done (for TV packs: every episode)
    pub complete_all: bool,
    pub meta: Option<DownloadMeta>,
    pub main_file: Option<MainFile>,
    /// Files other than the movie that are still set to download.
    pub other_file_ids: Vec<i64>,
    /// TV: wanted episode files still set to "do not download" (to turn on)
    pub want_file_ids: Vec<i64>,
    /// TV: the episode files being downloaded (or done), in order
    pub episodes: Vec<EpisodeFile>,
    /// TV: every episode in the torrent ("S01E05"), including skipped ones,
    /// so a later episode can reuse this season pack
    pub pack_episodes: Vec<String>,
    /// Played and nothing left to watch: fully downloaded, no saved
    /// "continue watching" position, and for TV every episode played. Only
    /// these are ever deleted automatically or by "Free up".
    pub fully_watched: bool,
    /// a subtitle in the download's subtitle language is inside the torrent
    pub has_bundled_subtitle: bool,
    /// a subtitle in that language is on disk next to the main file
    pub has_subtitle_file: bool,
    /// subtitle files to raise to top priority
    #[serde(skip)]
    pub subtitle_file_ids: Vec<i64>,
}

pub fn ep_key(s: i32, e: i32) -> String {
    format!("S{:02}E{:02}", s, e)
}

const VIDEO_EXT: &[&str] = &["mkv", "mp4", "avi", "m4v", "mov", "wmv", "ts", "m2ts", "webm", "mpg", "mpeg"];

fn is_video(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| VIDEO_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

const SUB_EXT: &[&str] = &["srt", "ass", "ssa", "sub", "idx", "vtt", "sup"];

fn is_subtitle(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| SUB_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// English/native names of a language as they appear in subtitle file names.
fn lang_names(code: &str) -> &'static [&'static str] {
    match code {
        "it" => &["italian", "italiano", "ita"],
        "en" => &["english", "eng"],
        "fr" => &["french", "francais", "français", "fre", "fra"],
        "es" => &["spanish", "espanol", "español", "spa", "castellano"],
        "de" => &["german", "deutsch", "ger", "deu"],
        "pt" => &["portuguese", "portugues", "português", "por"],
        "ru" => &["russian", "rus"],
        "ja" => &["japanese", "jpn"],
        "ko" => &["korean", "kor"],
        "zh" => &["chinese", "chi", "zho", "chs", "cht"],
        "hi" => &["hindi", "hin"],
        "pl" => &["polish", "pol"],
        "nl" => &["dutch", "nld", "dut"],
        "tr" => &["turkish", "tur"],
        "ar" => &["arabic", "ara"],
        "sv" => &["swedish", "swe"],
        _ => &[],
    }
}

/// A subtitle that came inside the torrent, in this language, for this video
/// (for TV: the same episode). Text formats only; `downloaded`: only one
/// that is already on disk.
pub fn bundled_subtitle<'a>(files: &'a [TorrentFile], video: &str, lang: &str, downloaded: bool) -> Option<&'a TorrentFile> {
    if lang == "none" || lang == "any" {
        return None;
    }
    let names = lang_names(lang);
    let words = |s: &str| -> Vec<String> { s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect() };
    let base = |n: &str| n.rsplit(['/', '\\']).next().unwrap_or(n).to_string();
    let video_ep = parse_episode(&base(video));
    let video_stem = Path::new(&base(video)).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    files
        .iter()
        .filter(|f| !downloaded || f.progress >= 1.0)
        .filter(|f| {
            let ext = Path::new(&f.name).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            matches!(ext.as_str(), "srt" | "ass" | "ssa" | "vtt")
        })
        .filter(|f| match video_ep {
            Some(ep) => parse_episode(&base(&f.name)).or_else(|| parse_episode(&f.name)) == Some(ep),
            None => true,
        })
        .filter(|f| {
            // Only words that aren't the title: not the torrent's own folder,
            // nor what the file name shares with the video ("It.2017.srt" and
            // "The.Italian.Job/Subs/English.srt" aren't Italian).
            let file = base(&f.name);
            let dirs = f.name[..f.name.len() - file.len()].split(['/', '\\']).filter(|d| !d.is_empty()).skip(1);
            let stem = Path::new(&file).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let (own, title) = (words(&stem), words(&video_stem));
            let shared = own.iter().zip(&title).take_while(|(a, b)| a == b).count();
            own.into_iter().skip(shared).chain(dirs.flat_map(words)).any(|w| w == lang || names.contains(&w.as_str()))
        })
        // prefer the one named after the video, then non-"forced"/"SDH" ones, then the biggest
        .max_by_key(|f| {
            let n = base(&f.name).to_lowercase();
            (n.starts_with(&video_stem) && !video_stem.is_empty(), !n.contains("forced"), !n.contains("sdh"), f.size)
        })
}

/// Subtitle files the launcher downloaded next to this download's videos.
/// qBittorrent doesn't know them, so it would leave them (and their folder)
/// behind when it deletes the download.
pub fn own_subtitles(meta: &DownloadMeta) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = meta.subtitle_path.iter().map(PathBuf::from).collect();
    if let Some(lang) = meta.subtitle_language.as_deref().filter(|l| *l != "none") {
        out.extend(meta.subtitle_tried.keys().map(|video| crate::opensubs::subtitle_path(Path::new(video), lang)));
    }
    out.sort();
    out.dedup();
    out
}

fn is_sample(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    // an episode is never a trailer ("Trailer Park Boys S01E01")
    n.contains("sample") || (n.contains("trailer") && parse_episode(name.rsplit(['/', '\\']).next().unwrap_or(name)).is_none())
}

/// The movie file: largest video that isn't a sample, else largest file.
pub fn pick_main(files: &[TorrentFile]) -> Option<&TorrentFile> {
    files
        .iter()
        .filter(|f| is_video(&f.name) && !is_sample(&f.name))
        .max_by_key(|f| f.size)
        .or_else(|| files.iter().max_by_key(|f| f.size))
}

/// Contiguous bytes from the start of `file` and whether its last piece is done.
pub fn contiguous(file: &TorrentFile, pieces: &[u8]) -> (i64, bool) {
    if file.progress >= 1.0 {
        return (file.size, true);
    }
    let (Some(&a), Some(&b)) = (file.piece_range.first(), file.piece_range.get(1)) else {
        return (0, false);
    };
    if a < 0 || b < a || (b as usize) >= pieces.len() {
        return (0, false);
    }
    let n = (b - a + 1) as f64;
    let done = pieces[a as usize..=b as usize].iter().take_while(|&&s| s == 2).count() as f64;
    let bytes = ((done / n) * file.size as f64).round() as i64;
    (bytes.min(file.size), pieces[b as usize] == 2)
}

/// Where the file is on disk. qBittorrent may keep incomplete files in a
/// separate folder and/or with a ".!qB" suffix.
pub fn resolve_path(t: &TorrentInfo, file_name: &str, single_file: bool) -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if single_file && !t.content_path.is_empty() {
        candidates.push(PathBuf::from(&t.content_path));
    }
    for base in [&t.download_path, &t.save_path] {
        if !base.is_empty() {
            candidates.push(Path::new(base).join(file_name));
        }
    }
    for c in &candidates {
        if c.is_file() {
            return Some(c.to_string_lossy().into_owned());
        }
        let qb = PathBuf::from(format!("{}.!qB", c.to_string_lossy()));
        if qb.is_file() {
            return Some(qb.to_string_lossy().into_owned());
        }
    }
    None
}

type PathKey = (String, String, String, String, bool);

/// Paths found on disk, re-checked after 30 s (and at once when a file
/// completes, since `.!qB` is dropped then): polls don't hit the disk for
/// every episode file every time.
static PATHS: std::sync::Mutex<Option<HashMap<PathKey, (Option<String>, std::time::Instant)>>> = std::sync::Mutex::new(None);

fn resolve_path_cached(t: &TorrentInfo, f: &TorrentFile, single_file: bool) -> Option<String> {
    let key = (t.save_path.clone(), t.download_path.clone(), t.content_path.clone(), f.name.clone(), f.progress >= 1.0);
    if let Ok(mut g) = PATHS.lock() {
        let map = g.get_or_insert_with(HashMap::new);
        if let Some((p, at)) = map.get(&key) {
            // found: trust it 30 s; not found yet (new download): look again soon
            let ttl = if p.is_some() { 30 } else { 3 };
            if at.elapsed() < std::time::Duration::from_secs(ttl) {
                return p.clone();
            }
        }
        let p = resolve_path(t, &f.name, single_file);
        if map.len() > 5000 {
            map.clear();
        }
        map.insert(key, (p.clone(), std::time::Instant::now()));
        return p;
    }
    resolve_path(t, &f.name, single_file)
}

pub fn status(t: &TorrentInfo, files: &[TorrentFile], pieces: &[u8], meta: Option<DownloadMeta>) -> DownloadStatus {
    let to_main = |f: &TorrentFile| {
        let (contiguous_bytes, tail_done) = contiguous(f, pieces);
        MainFile {
            index: f.index.unwrap_or(0),
            name: f.name.clone(),
            size: f.size,
            progress: f.progress,
            contiguous_bytes,
            tail_done,
            path: resolve_path_cached(t, f, files.len() == 1),
        }
    };
    let tv = meta.as_ref().is_some_and(|m| m.is_tv());
    // TV: every episode file in the torrent, with its (season, episode).
    let mut all_eps: Vec<(i32, i32, &TorrentFile)> = if tv {
        files
            .iter()
            .filter(|f| is_video(&f.name) && !is_sample(&f.name))
            .filter_map(|f| {
                let file_name = f.name.rsplit(['/', '\\']).next().unwrap_or(&f.name);
                let (s, e) = parse_episode(file_name).or_else(|| parse_episode(&f.name))?;
                Some((s, e, f))
            })
            .collect()
    } else {
        Vec::new()
    };
    all_eps.sort_by_key(|(s, e, _)| (*s, *e));
    let wanted = meta.as_ref().map(|m| m.wanted_episodes.clone()).unwrap_or_default();
    // Only restrict when at least one wanted episode is in the torrent (if the
    // names can't be matched, download everything rather than nothing).
    let restrict = !wanted.is_empty() && all_eps.iter().any(|(s, e, _)| wanted.contains(&ep_key(*s, *e)));
    let is_wanted = |s: i32, e: i32| !restrict || wanted.contains(&ep_key(s, e));
    let pack_episodes: Vec<String> = all_eps.iter().map(|(s, e, _)| ep_key(*s, *e)).collect();
    let want_file_ids: Vec<i64> =
        all_eps.iter().filter(|(s, e, f)| restrict && is_wanted(*s, *e) && f.priority == 0).filter_map(|(_, _, f)| f.index).collect();
    let episodes: Vec<EpisodeFile> = all_eps
        .iter()
        .filter(|(s, e, _)| is_wanted(*s, *e))
        .map(|(s, e, f)| EpisodeFile { season: *s, episode: *e, file: to_main(f) })
        .collect();
    // TV: the "main" file (what Play opens, and what the ready estimate is
    // for) is the first unwatched episode still downloading, else the first
    // unwatched one, else the last.
    let main = if tv && !episodes.is_empty() {
        let watched = meta.as_ref().map(|m| m.watched_episodes.clone()).unwrap_or_default();
        let unwatched = |e: &&EpisodeFile| !watched.contains(&ep_key(e.season, e.episode));
        episodes
            .iter()
            .filter(unwatched)
            .find(|e| e.file.progress < 1.0)
            .or_else(|| episodes.iter().find(unwatched))
            .or(episodes.last())
            .map(|e| e.file.clone())
    } else {
        pick_main(files).map(to_main)
    };
    // Files to skip: for a movie everything but the movie; for TV non-video
    // files, and episodes that weren't asked for (season pack, one episode).
    let other_file_ids = match &main {
        Some(m) => files
            .iter()
            .filter(|f| f.index != Some(m.index) && f.priority != 0)
            .filter(|f| {
                // subtitles that came with the release: tiny, keep them
                // (for a TV pack, only those of wanted episodes)
                if is_subtitle(&f.name) && !is_sample(&f.name) {
                    let file_name = f.name.rsplit(['/', '\\']).next().unwrap_or(&f.name);
                    return match parse_episode(file_name).or_else(|| parse_episode(&f.name)) {
                        Some((s, e)) if tv => !is_wanted(s, e),
                        _ => false,
                    };
                }
                if !tv || !is_video(&f.name) || is_sample(&f.name) {
                    return true;
                }
                let file_name = f.name.rsplit(['/', '\\']).next().unwrap_or(&f.name);
                match parse_episode(file_name).or_else(|| parse_episode(&f.name)) {
                    Some((s, e)) => !is_wanted(s, e),
                    None => false,
                }
            })
            .filter_map(|f| f.index)
            .collect(),
        None => Vec::new(),
    };
    let s = t.state.as_str();
    let fully_watched = meta.as_ref().is_some_and(|m| {
        m.watched_at.is_some()
            && t.progress >= 1.0
            && if tv {
                !episodes.is_empty()
                    && episodes.iter().all(|e| m.watched_episodes.contains(&ep_key(e.season, e.episode)) && m.file_done(&e.file.name))
            } else {
                main.as_ref().is_none_or(|f| m.file_done(&f.name))
            }
    });
    // A subtitle in the chosen language came with the release (then
    // OpenSubtitles isn't needed).
    let has_bundled_subtitle = match (&main, meta.as_ref().and_then(|m| m.subtitle_language.as_deref())) {
        (Some(f), Some(lang)) => bundled_subtitle(files, &f.name, lang, false).is_some(),
        _ => false,
    };
    // One we downloaded earlier is already next to the video (maybe in a
    // previous run): don't spend the OpenSubtitles daily quota on it again.
    let has_subtitle_file = match (main.as_ref().and_then(|f| f.path.as_deref()), meta.as_ref().and_then(|m| m.subtitle_language.as_deref())) {
        (Some(path), Some(lang)) if lang != "none" => crate::opensubs::subtitle_path(Path::new(path), lang).is_file(),
        _ => false,
    };
    // Subtitle files we keep: highest priority, so they arrive first even
    // though sequential download would leave them for the end.
    let subtitle_file_ids: Vec<i64> = files
        .iter()
        .filter(|f| is_subtitle(&f.name) && f.priority != 0 && f.priority != 7)
        .filter(|f| !other_file_ids.contains(&f.index.unwrap_or(-1)))
        .filter_map(|f| f.index)
        .collect();
    DownloadStatus {
        hash: t.hash.clone(),
        name: t.name.clone(),
        state: t.state.clone(),
        progress: t.progress,
        dlspeed: t.dlspeed,
        eta: t.eta,
        size: t.size,
        num_seeds: t.num_seeds,
        queue_pos: t.priority,
        dl_limit: t.dl_limit.max(0),
        paused: s.starts_with("paused") || s.starts_with("stopped"),
        complete: main.as_ref().map(|m| m.progress >= 1.0).unwrap_or(t.progress >= 1.0),
        meta,
        // qBittorrent's own progress ignores skipped files, so right after an
        // episode is added to a finished pack it still says 100%.
        complete_all: t.progress >= 1.0
            && want_file_ids.is_empty()
            && files.iter().all(|f| f.priority == 0 || f.size == 0 || f.progress >= 1.0),
        main_file: main,
        other_file_ids,
        want_file_ids,
        episodes,
        pack_episodes,
        fully_watched,
        has_bundled_subtitle,
        has_subtitle_file,
        subtitle_file_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(i: i64, name: &str, size: i64, range: [i64; 2], progress: f64) -> TorrentFile {
        TorrentFile { index: Some(i), name: name.into(), size, progress, priority: 1, piece_range: range.to_vec() }
    }

    fn info(progress: f64) -> TorrentInfo {
        TorrentInfo { hash: "h".into(), name: "M".into(), state: "stoppedUP".into(), progress, size: 1000, ..Default::default() }
    }

    #[test]
    fn fully_watched_needs_complete_played_and_no_position() {
        let files = vec![file(0, "M/m.mkv", 900, [0, 8], 1.0)];
        let played = DownloadMeta { watched_at: Some(1), ..Default::default() };
        assert!(status(&info(1.0), &files, &[], Some(played.clone())).fully_watched);
        // never played / still downloading / stopped half way: not done
        assert!(!status(&info(1.0), &files, &[], Some(DownloadMeta::default())).fully_watched);
        assert!(!status(&info(0.5), &files, &[], Some(played.clone())).fully_watched);
        let mut half = played.clone();
        half.positions.insert("M/m.mkv".into(), Position { sec: 600.0, len: 6000.0, at: 1 });
        assert!(!status(&info(1.0), &files, &[], Some(half)).fully_watched);
        // opened in VLC and closed in the first minute: not watched
        let mut quick = played.clone();
        quick.tracked.push("M/m.mkv".into());
        assert!(!status(&info(1.0), &files, &[], Some(quick.clone())).fully_watched);
        quick.finished.push("M/m.mkv".into());
        assert!(status(&info(1.0), &files, &[], Some(quick)).fully_watched);
        // TV: every episode played
        let eps = vec![file(0, "S/Show.S01E01.mkv", 400, [0, 3], 1.0), file(1, "S/Show.S01E02.mkv", 400, [4, 7], 1.0)];
        let mut tv = DownloadMeta { media: Some("tv".into()), watched_at: Some(1), watched_episodes: vec!["S01E01".into()], ..Default::default() };
        assert!(!status(&info(1.0), &eps, &[], Some(tv.clone())).fully_watched);
        tv.watched_episodes.push("S01E02".into());
        assert!(status(&info(1.0), &eps, &[], Some(tv)).fully_watched);
    }

    #[test]
    fn bundled_subtitles_are_kept_and_found() {
        let files = vec![
            file(0, "M/Movie.2020.mkv", 900, [0, 8], 1.0),
            file(1, "M/Subs/English.srt", 1, [9, 9], 1.0),
            file(2, "M/Subs/Italian.srt", 1, [9, 9], 1.0),
            file(3, "M/Subs/Italian.forced.srt", 1, [9, 9], 1.0),
            file(4, "M/sample.mkv", 50, [9, 9], 0.0),
            file(5, "M/info.nfo", 1, [9, 9], 0.0),
        ];
        let st = status(&info(0.5), &files, &[], Some(DownloadMeta::default()));
        assert_eq!(st.other_file_ids, vec![4, 5]);
        assert_eq!(bundled_subtitle(&files, "M/Movie.2020.mkv", "it", true).map(|f| f.index), Some(Some(2)));
        assert_eq!(bundled_subtitle(&files, "M/Movie.2020.mkv", "en", true).map(|f| f.index), Some(Some(1)));
        assert!(bundled_subtitle(&files, "M/Movie.2020.mkv", "de", true).is_none());
        assert!(bundled_subtitle(&files, "M/Movie.2020.mkv", "none", true).is_none());
        // TV: same episode only
        let tv = vec![file(0, "S/Show.S01E01.mkv", 9, [0, 0], 1.0), file(1, "S/Show.S01E02.ita.srt", 1, [0, 0], 1.0), file(2, "S/Show.S01E01.ita.srt", 1, [0, 0], 1.0)];
        assert_eq!(bundled_subtitle(&tv, "S/Show.S01E01.mkv", "it", true).map(|f| f.index), Some(Some(2)));
    }

    #[test]
    fn title_words_are_not_subtitle_languages() {
        let movie = "The.Italian.Job.2003.1080p/The.Italian.Job.2003.1080p.mkv";
        let files = vec![file(0, movie, 900, [0, 8], 1.0), file(1, "The.Italian.Job.2003.1080p/Subs/English.srt", 1, [9, 9], 1.0)];
        assert!(bundled_subtitle(&files, movie, "it", true).is_none());
        assert!(bundled_subtitle(&files, movie, "en", true).is_some());
        let files = vec![file(0, "It.2017/It.2017.mkv", 900, [0, 8], 1.0), file(1, "It.2017/It.2017.srt", 1, [9, 9], 1.0)];
        assert!(bundled_subtitle(&files, "It.2017/It.2017.mkv", "it", true).is_none());
        let files = vec![file(0, "It.2017/It.2017.mkv", 900, [0, 8], 1.0), file(1, "It.2017/It.2017.it.srt", 1, [9, 9], 1.0)];
        assert!(bundled_subtitle(&files, "It.2017/It.2017.mkv", "it", true).is_some());
    }

    #[test]
    fn pack_is_not_done_while_a_new_episode_is_wanted() {
        let mut files = vec![file(0, "S/Show.S01E01.mkv", 9, [0, 0], 1.0), file(1, "S/Show.S01E02.mkv", 9, [0, 0], 0.0)];
        files[1].priority = 0;
        let meta = |w: &[&str]| DownloadMeta { media: Some("tv".into()), wanted_episodes: w.iter().map(|x| x.to_string()).collect(), ..Default::default() };
        assert!(status(&info(1.0), &files, &[], Some(meta(&["S01E01"]))).complete_all);
        // just added: qBittorrent still says 100%, before and after the file is switched on
        assert!(!status(&info(1.0), &files, &[], Some(meta(&["S01E01", "S01E02"]))).complete_all);
        files[1].priority = 1;
        assert!(!status(&info(1.0), &files, &[], Some(meta(&["S01E01", "S01E02"]))).complete_all);
    }

    #[test]
    fn trailer_in_a_show_title_is_not_a_sample() {
        assert!(!is_sample("Trailer.Park.Boys.S01/Trailer.Park.Boys.S01E02.mkv"));
        assert!(is_sample("Movie/movie-trailer.mkv"));
        assert!(is_sample("Show/Sample/show.s01e01.sample.mkv"));
    }

    #[test]
    fn own_subtitles_to_delete_with_the_download() {
        let meta = DownloadMeta {
            subtitle_language: Some("it".into()),
            subtitle_path: Some("/d/M/m.it.srt".into()),
            subtitle_tried: HashMap::from([("/d/M/m.mkv".to_string(), vec![1]), ("/d/S/s01e01.mkv.!qB".to_string(), vec![2])]),
            ..Default::default()
        };
        assert_eq!(own_subtitles(&meta), vec![PathBuf::from("/d/M/m.it.srt"), PathBuf::from("/d/S/s01e01.it.srt")]);
    }

    #[test]
    fn low_space_deletes_oldest_watched_first() {
        let it = |h: &str, w: Option<i64>, keep: bool, size: i64| CleanupItem { hash: h.into(), watched_at: w, keep, fully_watched: true, size };
        let items = vec![
            it("new", Some(300), false, 5),
            it("old", Some(100), false, 5),
            it("kept", Some(50), true, 50),
            it("unwatched", None, false, 50),
            it("mid", Some(200), false, 5),
        ];
        assert!(low_space_plan(&items, 20, 10).is_empty());
        assert_eq!(low_space_plan(&items, 2, 10), vec!["old", "mid"]);
        assert_eq!(low_space_plan(&items, 0, 1000), vec!["old", "mid", "new"]);
    }

    #[test]
    fn keeps_position_only_mid_file() {
        assert_eq!(position_to_keep(30.0, 6000.0), None);
        assert_eq!(position_to_keep(600.0, 6000.0), Some((600.0, 6000.0)));
        assert_eq!(position_to_keep(5700.0, 6000.0), None); // credits
        assert_eq!(position_to_keep(2500.0, 2600.0), None); // last 2 min of an episode
        assert_eq!(position_to_keep(900.0, 0.0), Some((900.0, 0.0)));
    }

    #[test]
    fn parses_episode_numbers() {
        assert_eq!(parse_episode("Show.Name.S01E02.1080p.mkv"), Some((1, 2)));
        assert_eq!(parse_episode("show s2e10 720p.mkv"), Some((2, 10)));
        assert_eq!(parse_episode("Show - 3x07 - Title.mkv"), Some((3, 7)));
        assert_eq!(parse_episode("Movie.2019.1920x1080.mkv"), None);
        assert_eq!(parse_episode("Show.S01.Complete"), None);
    }

    #[test]
    fn tv_pack_lists_episodes_and_plays_next_unwatched() {
        let files = vec![
            file(0, "Show.S01/Show.S01E02.mkv", 500, [5, 9], 0.0),
            file(1, "Show.S01/Show.S01E01.mkv", 500, [0, 4], 1.0),
            file(2, "Show.S01/Show.S01E01.sample.mkv", 5, [0, 0], 0.0),
            file(3, "Show.S01/info.nfo", 1, [9, 9], 0.0),
        ];
        let t = TorrentInfo { hash: "h".into(), name: "Show.S01".into(), ..Default::default() };
        let meta = DownloadMeta { media: Some("tv".into()), watched_episodes: vec!["S01E01".into()], ..Default::default() };
        let st = status(&t, &files, &[2, 2, 2, 2, 2, 0, 0, 0, 0, 0], Some(meta));
        assert_eq!(st.episodes.iter().map(|e| e.episode).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(st.main_file.unwrap().index, 0); // E02 is file 0
        // only the sample and the nfo are skipped, not the other episode
        assert_eq!(st.other_file_ids, vec![2, 3]);
    }

    #[test]
    fn season_pack_downloads_only_the_wanted_episode() {
        let mut files = vec![
            file(0, "Show.S01/Show.S01E01.mkv", 500, [0, 4], 0.0),
            file(1, "Show.S01/Show.S01E02.mkv", 500, [5, 9], 0.0),
            file(2, "Show.S01/Show.S01E03.mkv", 500, [10, 14], 0.0),
        ];
        let t = TorrentInfo { hash: "h".into(), name: "Show.S01".into(), ..Default::default() };
        let meta = DownloadMeta { media: Some("tv".into()), wanted_episodes: vec!["S01E02".into()], ..Default::default() };
        let st = status(&t, &files, &[0; 15], Some(meta.clone()));
        assert_eq!(st.main_file.as_ref().unwrap().index, 1);
        assert_eq!(st.other_file_ids, vec![0, 2]);
        assert_eq!(st.episodes.len(), 1);
        assert_eq!(st.pack_episodes, vec!["S01E01", "S01E02", "S01E03"]);
        assert!(st.want_file_ids.is_empty());

        // E02 done and watched, E03 added later: it gets turned back on and
        // becomes what Play opens.
        files[0].priority = 0;
        files[2].priority = 0;
        files[1].progress = 1.0;
        let meta = DownloadMeta { watched_episodes: vec!["S01E02".into()], wanted_episodes: vec!["S01E02".into(), "S01E03".into()], ..meta };
        let st = status(&t, &files, &[0; 15], Some(meta));
        assert_eq!(st.want_file_ids, vec![2]);
        assert!(st.other_file_ids.is_empty());
        assert_eq!(st.main_file.unwrap().index, 2);

        // Names that don't match the wanted episode: download everything.
        let meta = DownloadMeta { media: Some("tv".into()), wanted_episodes: vec!["S02E01".into()], ..Default::default() };
        let files = vec![file(0, "a/Show.S01E01.mkv", 5, [0, 0], 0.0), file(1, "a/Show.S01E02.mkv", 5, [1, 1], 0.0)];
        let st = status(&t, &files, &[0, 0], Some(meta));
        assert!(st.other_file_ids.is_empty());
        assert_eq!(st.episodes.len(), 2);
    }

    #[test]
    fn picks_largest_non_sample_video() {
        let files = vec![
            file(0, "M/Sample/m-sample.mkv", 50, [0, 0], 0.0),
            file(1, "M/m.mkv", 900, [1, 9], 0.0),
            file(2, "M/extras.zip", 2000, [10, 30], 0.0),
            file(3, "M/m.nfo", 1, [31, 31], 0.0),
        ];
        assert_eq!(pick_main(&files).unwrap().index, Some(1));
        // No video at all: largest file.
        let files = vec![file(0, "a.iso", 10, [0, 0], 0.0), file(1, "b.iso", 20, [1, 1], 0.0)];
        assert_eq!(pick_main(&files).unwrap().index, Some(1));
    }

    #[test]
    fn contiguous_prefix_and_tail() {
        let f = file(0, "m.mkv", 1000, [0, 9], 0.3);
        // 3 done, then downloading, gap, last done
        let pieces = [2, 2, 2, 1, 0, 2, 0, 0, 0, 2];
        assert_eq!(contiguous(&f, &pieces), (300, true));
        let pieces = [0, 2, 2, 2, 2, 2, 2, 2, 2, 0];
        assert_eq!(contiguous(&f, &pieces), (0, false));
        // File starting mid-torrent
        let g = file(1, "m.mkv", 400, [2, 5], 0.5);
        assert_eq!(contiguous(&g, &[0, 0, 2, 2, 0, 0]), (200, false));
        // Complete file
        assert_eq!(contiguous(&file(0, "m.mkv", 5, [0, 0], 1.0), &[]), (5, true));
        // Bad ranges / no metadata
        assert_eq!(contiguous(&f, &[]), (0, false));
    }

    #[test]
    fn status_paused_and_other_files() {
        let t = TorrentInfo {
            hash: "h".into(),
            name: "M".into(),
            state: "stoppedDL".into(),
            progress: 0.1,
            dlspeed: 0,
            eta: 8640000,
            size: 1000,
            amount_left: 900,
            save_path: "/nonexistent".into(),
            download_path: String::new(),
            content_path: String::new(),
            tags: "qbit-launcher".into(),
            num_seeds: 3,
            added_on: 0,
            priority: 0,
            ..Default::default()
        };
        let files = vec![file(0, "M/m.mkv", 900, [0, 8], 0.1), file(1, "M/sample.mkv", 100, [9, 9], 0.0)];
        let s = status(&t, &files, &[2, 0, 0, 0, 0, 0, 0, 0, 0, 0], None);
        assert!(s.paused);
        assert!(!s.complete);
        assert_eq!(s.other_file_ids, vec![1]);
        let m = s.main_file.unwrap();
        assert_eq!(m.contiguous_bytes, 100);
        assert_eq!(m.path, None);
    }

    #[test]
    fn resolves_incomplete_qb_suffix() {
        let dir = std::env::temp_dir().join(format!("qbl-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("M")).unwrap();
        std::fs::write(dir.join("M/m.mkv.!qB"), b"x").unwrap();
        let t = TorrentInfo {
            hash: "h".into(),
            name: "M".into(),
            state: "downloading".into(),
            progress: 0.0,
            dlspeed: 0,
            eta: 0,
            size: 1,
            amount_left: 1,
            save_path: "/elsewhere".into(),
            download_path: dir.to_string_lossy().into_owned(),
            content_path: String::new(),
            tags: String::new(),
            num_seeds: 0,
            added_on: 0,
            priority: 0,
            ..Default::default()
        };
        let p = resolve_path(&t, "M/m.mkv", false).unwrap();
        assert!(p.ends_with("m.mkv.!qB"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
