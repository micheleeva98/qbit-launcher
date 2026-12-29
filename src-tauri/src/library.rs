//! Launcher downloads: adding, listing, playing, subtitles, queue, and the
//! background housekeeping (auto-delete, stop seeding, queued episodes,
//! low-disk cleanup, restarting qBittorrent if it closes).

use crate::disk::{self, DiskSpace};
use crate::downloads::{self, DownloadMeta, DownloadStatus, MetaStore, TAG};
use crate::qbit::{self, AddOptions, QbitClient, QbitError, TorrentFile, TorrentInfo};
use crate::{AppState, CmdResult, client, config_json, current_settings, err, opensubs, player, screens, settings, system, volume};
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, State};

// ---- metadata store ----------------------------------------------------------

/// Change the store and save it.
pub(crate) async fn with_store<R>(app: &AppHandle, state: &AppState, f: impl FnOnce(&mut MetaStore) -> R) -> R {
    let mut guard = state.downloads.lock().await;
    let store = guard.get_or_insert_with(|| downloads::load(app));
    let r = f(store);
    downloads::save(app, store);
    r
}

/// Read the store (no save).
async fn read_store<R>(app: &AppHandle, state: &AppState, f: impl FnOnce(&MetaStore) -> R) -> R {
    let mut guard = state.downloads.lock().await;
    f(guard.get_or_insert_with(|| downloads::load(app)))
}

pub(crate) fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn is_paused(t: &TorrentInfo) -> bool {
    t.state.starts_with("paused") || t.state.starts_with("stopped")
}

// ---- reading qBittorrent -----------------------------------------------------

/// File list and piece states of a torrent, kept until its progress changes
/// (finished downloads then cost nothing per poll).
pub(crate) struct FilesEntry {
    progress: f64,
    files: Vec<TorrentFile>,
    pieces: Vec<u8>,
}

/// Refresh the incremental qBittorrent state. On error, start over next time.
async fn sync(state: &AppState, c: &QbitClient) -> Result<(), QbitError> {
    let mut md = state.maindata.lock().await;
    match c.sync_maindata(md.rid).await {
        Ok(v) => {
            md.apply(&v);
            Ok(())
        }
        Err(e) => {
            md.reset();
            Err(e)
        }
    }
}

struct Snapshot {
    statuses: Vec<DownloadStatus>,
    disk: DiskSpace,
    connection: Option<String>,
}

/// Every launcher download with its files, as qBittorrent has it now. Also
/// keeps their file priorities right (movie file only / wanted episodes).
async fn collect(app: &AppHandle, state: &AppState, c: &QbitClient) -> Result<Snapshot, QbitError> {
    sync(state, c).await?;
    let mut metas = read_store(app, state, |s| s.clone()).await;
    let (all, default_free, connection) = {
        let md = state.maindata.lock().await;
        let ours = |hash: &str, tags: &str| metas.contains_key(hash) || tags.split(',').any(|t| t.trim() == TAG);
        (md.torrents_where(ours), md.free_space(), md.connection())
    };

    // Launcher downloads: tagged, or known by hash but the tag went missing
    // (changed in qBittorrent): tag those again.
    let mut torrents = Vec::new();
    for t in all {
        if t.tag_list().iter().any(|x| x == TAG) {
            torrents.push(t);
        } else if metas.contains_key(&t.hash) {
            let _ = c.add_tag(&t.hash, TAG).await;
            torrents.push(t);
        }
    }
    torrents.sort_by_key(|t| -t.added_on);

    // Resolve "tag:" placeholders now that qBittorrent knows the hash.
    let late: Vec<(String, String)> = torrents
        .iter()
        .flat_map(|t| t.tag_list().into_iter().filter(|x| x.starts_with("qbl-")).map(|tag| (t.hash.clone(), tag)))
        .collect();
    // Placeholders qBittorrent never turned into a torrent (bad link): drop after a day.
    if metas.iter().any(|(k, m)| k.starts_with("tag:") && now() - m.added_at > 86400) {
        with_store(app, state, |s| s.retain(|k, m| !(k.starts_with("tag:") && now() - m.added_at > 86400))).await;
    }
    if !late.is_empty() {
        with_store(app, state, |s| {
            for (h, tag) in &late {
                if let Some(m) = s.remove(&format!("tag:{tag}")) {
                    s.insert(h.clone(), m);
                }
            }
        })
        .await;
        for (h, tag) in &late {
            let _ = c.remove_tag(h, tag).await;
        }
        metas = read_store(app, state, |s| s.clone()).await;
    }

    // Files and pieces: only for downloads that changed since last time.
    let stale: Vec<&TorrentInfo> = {
        let cache = state.files_cache.lock().await;
        torrents
            .iter()
            .filter(|t| cache.get(&t.hash).is_none_or(|e| e.progress != t.progress || e.files.is_empty()))
            .collect()
    };
    let fetched = futures_util::future::join_all(stale.iter().map(|t| async move {
        let files = c.torrent_files(&t.hash).await.ok()?;
        let pieces = if t.progress < 1.0 { c.piece_states(&t.hash).await.unwrap_or_default() } else { Vec::new() };
        Some((t.hash.clone(), FilesEntry { progress: t.progress, files, pieces }))
    }))
    .await;
    let mut cache = state.files_cache.lock().await;
    for (h, e) in fetched.into_iter().flatten() {
        cache.insert(h, e);
    }
    cache.retain(|h, _| torrents.iter().any(|t| &t.hash == h));

    let mut out = Vec::new();
    let mut newly_focused = Vec::new();
    for t in &torrents {
        let (files, pieces) = cache.get(&t.hash).map(|e| (e.files.as_slice(), e.pieces.as_slice())).unwrap_or((&[], &[]));
        let meta = metas.get(&t.hash).cloned();
        let st = downloads::status(t, files, pieces, meta.clone());
        // Only download the movie file (skip samples/extras), once. Season
        // pack for single episodes: keep only the wanted episodes on, every
        // poll (a later episode can be added to the same torrent).
        if let Some(m) = &meta {
            let pack_mode = m.is_tv() && !m.wanted_episodes.is_empty();
            let mut changed = false;
            if (pack_mode || !m.focused) && files.len() > 1 && !st.other_file_ids.is_empty() {
                if let Ok(true) = c.set_file_priority(&t.hash, &st.other_file_ids, 0).await {
                    newly_focused.push(t.hash.clone());
                    changed = true;
                }
            }
            if pack_mode && !st.want_file_ids.is_empty() && c.set_file_priority(&t.hash, &st.want_file_ids, 1).await.is_ok() {
                changed = true;
            }
            if !st.subtitle_file_ids.is_empty() && st.progress < 1.0 && c.set_file_priority(&t.hash, &st.subtitle_file_ids, 7).await.is_ok() {
                changed = true;
            }
            if changed {
                // priorities changed: read the files again next time
                if let Some(e) = cache.get_mut(&t.hash) {
                    e.files.clear();
                }
            }
        }
        out.push(st);
    }
    drop(cache);
    if !newly_focused.is_empty() {
        with_store(app, state, |s| {
            for h in &newly_focused {
                if let Some(m) = s.get_mut(h) {
                    m.focused = true;
                }
            }
        })
        .await;
    }
    let save_path = current_settings(app, state).await.save_path;
    let disk = disk::space(state, c, &save_path, default_free).await;
    Ok(Snapshot { statuses: out, disk, connection })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadsSnapshot {
    items: Vec<DownloadStatus>,
    /// free space on the drives downloads use
    disk: DiskSpace,
    /// qBittorrent's connection: "connected", "firewalled", "disconnected"
    connection: Option<String>,
}

#[tauri::command]
pub async fn list_downloads(app: AppHandle, state: State<'_, AppState>) -> CmdResult<DownloadsSnapshot> {
    let c = client(&state).await?;
    match collect(&app, &state, &c).await {
        Ok(s) => Ok(DownloadsSnapshot { items: s.statuses, disk: s.disk, connection: s.connection }),
        Err(QbitError::Unreachable(_)) if now() - *state.qbt_restart_at.lock().await < 120 => {
            Err("qBittorrent closed: starting it again…".into())
        }
        Err(e) => Err(e.to_string()),
    }
}

// ---- background housekeeping ---------------------------------------------------

/// Runs every 10 s whether or not a window is polling: auto-delete, stop
/// seeding, start queued downloads, low-disk cleanup, and start qBittorrent
/// again if it was closed.
pub fn spawn_housekeeping(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // first round soon after start (catches up on what came due while the app was closed)
        let mut wait = 3;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
            let state = app.state::<AppState>();
            let Some(c) = state.client.read().await.clone() else {
                wait = 2; // not connected yet: look again shortly
                continue;
            };
            wait = 10;
            match collect(&app, &state, &c).await {
                Ok(snap) => {
                    housekeeping(&app, &state, &c, snap).await;
                    *state.housekeeping_at.lock().await = now();
                }
                Err(QbitError::Unreachable(_)) => restart_qbittorrent(&app, &state).await,
                Err(_) => {}
            }
        }
    });
}

/// Titles deleted by cleanup since the last call (the window shows one notification).
#[tauri::command]
pub async fn take_auto_deleted(state: State<'_, AppState>) -> CmdResult<Vec<String>> {
    Ok(std::mem::take(&mut *state.auto_deleted.lock().await))
}

/// Hash of the download our player has open right now.
async fn playing_hash(state: &AppState) -> Option<String> {
    let mut p = state.playing.lock().await;
    let (h, _, l) = p.as_mut()?;
    l.alive().then(|| h.clone())
}

/// Delete a download, its files and the subtitles we put next to them.
async fn delete_with_files(c: &QbitClient, hash: &str, meta: Option<&DownloadMeta>) -> Result<(), QbitError> {
    // first: qBittorrent only removes the folder when nothing else is in it
    for p in meta.map(downloads::own_subtitles).unwrap_or_default() {
        let _ = std::fs::remove_file(p);
    }
    c.delete(hash, true).await
}

async fn housekeeping(app: &AppHandle, state: &AppState, c: &QbitClient, snap: Snapshot) {
    let settings = current_settings(app, state).await;
    let playing = playing_hash(state).await;
    let mut deleted = Vec::new();
    let mut seed_stopped = Vec::new();
    for st in &snap.statuses {
        let Some(m) = &st.meta else { continue };
        let in_use = playing.as_deref() == Some(st.hash.as_str());
        // Auto-delete N days after the last Play, only once nothing is left
        // to watch (a half-watched movie or a season in progress stays).
        if settings.delete_after_days > 0 && !m.keep && st.fully_watched && !in_use {
            if let Some(w) = m.last_played() {
                if now() - w > settings.delete_after_days as i64 * 86400 && delete_with_files(c, &st.hash, Some(m)).await.is_ok() {
                    deleted.push(st.hash.clone());
                    continue;
                }
            }
        }
        // Stop seeding once complete.
        if settings.stop_seeding && st.complete_all && !st.paused && !m.seed_stopped && c.stop(&st.hash).await.is_ok() {
            seed_stopped.push(st.hash.clone());
        }
    }
    // Queued downloads (next episode, or paused by "Watch now"): start once
    // the download they wait for has its current file, or is gone.
    let mut released = Vec::new();
    for st in &snap.statuses {
        let Some(after) = st.meta.as_ref().and_then(|m| m.queued_after.clone()) else { continue };
        let done = snap.statuses.iter().find(|x| x.hash == after).is_none_or(|x| x.complete);
        if done && c.start(&st.hash).await.is_ok() {
            released.push(st.hash.clone());
        }
    }
    // Low disk space: delete fully watched downloads early, oldest Play first.
    if settings.cleanup_min_free_gb > 0 {
        let due = {
            let mut last = state.last_space_check.lock().await;
            let due = now() - *last >= 60;
            if due {
                *last = now();
            }
            due
        };
        if let (true, Some(free)) = (due, snap.disk.save.as_ref().map(|d| d.free)) {
            let items: Vec<downloads::CleanupItem> = snap
                .statuses
                .iter()
                .filter(|st| !deleted.contains(&st.hash))
                .filter_map(|st| {
                    let m = st.meta.as_ref()?;
                    Some(downloads::CleanupItem {
                        hash: st.hash.clone(),
                        watched_at: m.last_played(),
                        keep: m.keep || playing.as_deref() == Some(st.hash.as_str()),
                        fully_watched: st.fully_watched,
                        size: st.size,
                    })
                })
                .collect();
            for h in downloads::low_space_plan(&items, free, settings.cleanup_min_free_gb as i64 * 1_000_000_000) {
                let meta = snap.statuses.iter().find(|st| st.hash == h).and_then(|st| st.meta.as_ref());
                if delete_with_files(c, &h, meta).await.is_ok() {
                    deleted.push(h);
                }
            }
        }
    }
    // Tell the user what went (the frontend shows a notification).
    if !deleted.is_empty() {
        let titles: Vec<String> = deleted
            .iter()
            .filter_map(|h| snap.statuses.iter().find(|s| &s.hash == h))
            .map(|s| s.meta.as_ref().map(|m| m.title.clone()).filter(|t| !t.is_empty()).unwrap_or_else(|| s.name.clone()))
            .collect();
        // Kept until the window takes them: a notice isn't lost if the window
        // isn't listening yet (just started) or is hidden in the tray.
        state.auto_deleted.lock().await.extend(titles);
        let _ = app.emit("auto-deleted", ());
    }
    if deleted.is_empty() && seed_stopped.is_empty() && released.is_empty() {
        return;
    }
    with_store(app, state, |s| {
        for h in &released {
            if let Some(m) = s.get_mut(h) {
                m.queued_after = None;
            }
        }
        for h in &seed_stopped {
            if let Some(m) = s.get_mut(h) {
                m.seed_stopped = true;
            }
        }
        for h in &deleted {
            s.remove(h);
        }
    })
    .await;
}

/// qBittorrent stopped answering: start it again (on this PC only, at most
/// every 2 minutes, if "Start qBittorrent" is on).
async fn restart_qbittorrent(app: &AppHandle, state: &AppState) {
    let s = current_settings(app, state).await;
    if !s.auto_start_qbt || !is_local(&s.url) {
        return;
    }
    let mut last = state.qbt_restart_at.lock().await;
    if now() - *last < 120 || system::find_qbittorrent().is_none() {
        return;
    }
    // Running but not answering (busy, Web UI off): starting it again would
    // only bring its window to the front.
    if system::qbittorrent_running() == Some(true) {
        return;
    }
    if system::start_qbittorrent().is_ok() {
        *last = now();
    }
}

pub(crate) fn is_local(url: &str) -> bool {
    let u = if url.contains("://") { url.to_string() } else { format!("http://{url}") };
    url::Url::parse(&u)
        .ok()
        .and_then(|u| u.host_str().map(|h| matches!(h, "localhost" | "127.0.0.1" | "[::1]" | "::1")))
        .unwrap_or(false)
}

// ---- adding ----------------------------------------------------------------------

/// Add a release for streaming: sequential, first/last pieces first, tagged
/// so the launcher can find it. Returns the torrent hash, or "tag:..." if
/// qBittorrent is still fetching the .torrent.
#[tauri::command]
pub async fn start_download(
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
    let meta = DownloadMeta { added_at: now(), queued_after: after, ..meta };
    match c.add_url(&url, &opts).await {
        Ok(()) => {}
        // Already in qBittorrent (added there by hand, or removed from the
        // library but not from qBittorrent): use that one.
        Err(e @ QbitError::AddRejected(_)) => {
            return match adopt_existing(&app, &state, &c, &url, &meta, true).await {
                Some(hash) => Ok(hash),
                None => Err(e.to_string()),
            };
        }
        Err(e) => return Err(e.to_string()),
    }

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
    // Not there under our tag. A magnet qBittorrent already had is accepted
    // without adding anything: find it by hash and use it.
    if qbit::magnet_hash(&url).is_some() {
        if let Some(hash) = adopt_existing(&app, &state, &c, &url, &meta, false).await {
            return Ok(hash);
        }
    }
    // Still fetching the .torrent: the tag resolves it later (collect).
    let key = format!("tag:{unique}");
    with_store(&app, &state, |s| s.insert(key.clone(), meta)).await;
    Ok(key)
}

/// The torrent qBittorrent already has for this link (by magnet hash, else by
/// release name): tag it, turn on sequential download, start it.
async fn adopt_existing(app: &AppHandle, state: &AppState, c: &QbitClient, url: &str, meta: &DownloadMeta, by_name: bool) -> Option<String> {
    sync(state, c).await.ok()?;
    let hash = qbit::magnet_hash(url);
    let name = if by_name { meta.release_name.trim() } else { "" };
    let t = {
        let md = state.maindata.lock().await;
        md.torrents()
            .into_iter()
            .find(|t| hash.as_deref() == Some(t.hash.as_str()) || (!name.is_empty() && t.name.trim().eq_ignore_ascii_case(name)))?
    };
    let known = read_store(app, state, |s| s.contains_key(&t.hash)).await;
    if !known {
        with_store(app, state, |s| s.insert(t.hash.clone(), meta.clone())).await;
    }
    c.add_tag(&t.hash, TAG).await.ok()?;
    if !t.seq_dl {
        let _ = c.toggle_sequential(&t.hash).await;
    }
    if !t.f_l_piece_prio {
        let _ = c.toggle_first_last(&t.hash).await;
    }
    if meta.queued_after.is_none() && is_paused(&t) && t.progress < 1.0 {
        let _ = c.start(&t.hash).await;
    }
    Some(t.hash)
}

// ---- files and playing -----------------------------------------------------------

async fn find_torrent(c: &QbitClient, hash: &str) -> CmdResult<TorrentInfo> {
    c.torrents_by_hashes(&[hash.to_string()])
        .await
        .map_err(err)?
        .into_iter()
        .next()
        .ok_or_else(|| "Download not found in qBittorrent".to_string())
}

/// Path of the main file (what Play opens).
async fn main_path(state: &AppState, hash: &str) -> CmdResult<String> {
    file_path(state, hash, None).await.map(|f| f.path)
}

struct Chosen {
    path: String,
    /// name inside the torrent
    name: String,
    torrent: TorrentInfo,
    files: Vec<TorrentFile>,
}

/// `file`: an index (TV episode), or None for the main file.
async fn file_path(state: &AppState, hash: &str, file: Option<i64>) -> CmdResult<Chosen> {
    let c = client(state).await?;
    let t = find_torrent(&c, hash).await?;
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
        Some(path) => Ok(Chosen { path, name: chosen, torrent: t, files }),
        None => Err(format!(
            "File not found on this PC (qBittorrent save path: {}). Is qBittorrent on another machine?",
            t.save_path
        )),
    }
}

/// Audio/subtitle languages for playing this download: the show's
/// remembered languages (TV), else the download's, else the preferences.
fn play_langs(app: &AppHandle, meta: Option<&DownloadMeta>, prefs: &settings::Prefs) -> (String, String) {
    let show = meta.filter(|m| m.is_tv()).and_then(|m| m.tmdb_id).and_then(|id| show_langs(app, id));
    let audio = show
        .as_ref()
        .and_then(|s| s.0.clone())
        .or_else(|| meta.and_then(|m| m.audio_language.clone()))
        .unwrap_or_else(|| prefs.audio_language.clone());
    let subs = show
        .as_ref()
        .and_then(|s| s.1.clone())
        .or_else(|| meta.and_then(|m| m.subtitle_language.clone()))
        .unwrap_or_else(|| prefs.subtitle_language.clone());
    (audio, subs)
}

/// The download was stopped before this file was complete: playing it would
/// run into the missing part.
fn stopped_unfinished(t: &TorrentInfo, files: &[TorrentFile], name: &str) -> bool {
    is_paused(t) && files.iter().any(|f| f.name == name && f.progress < 1.0)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayResult {
    /// "vlc", "mpv" or "default"
    player: String,
    /// audio/subtitle language passed to the player
    language_forced: bool,
    /// resumed from this position (seconds)
    resumed_at: Option<f64>,
}

#[tauri::command]
pub async fn play_download(
    app: AppHandle,
    state: State<'_, AppState>,
    hash: String,
    file: Option<i64>,
    from_start: Option<bool>,
    fullscreen: Option<bool>,
) -> CmdResult<PlayResult> {
    let chosen = file_path(&state, &hash, file).await?;
    let (path, name) = (chosen.path.clone(), chosen.name.clone());
    // Paused halfway: download the rest while you watch. If qBittorrent
    // refuses, still play what's there.
    if stopped_unfinished(&chosen.torrent, &chosen.files, &name) {
        let _ = resume_download(app.clone(), state.clone(), hash.clone()).await;
    }
    let settings::Settings { prefs, player_screen, .. } = current_settings(&app, &state).await;
    let meta = read_store(&app, &state, |s| s.get(&hash).cloned()).await;
    let (audio, subs) = play_langs(&app, meta.as_ref(), &prefs);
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
    // Subtitle: the one downloaded for this exact video (Movie.it.srt /
    // Show.S01E02.it.srt), else one that came inside the torrent.
    let sub_file = Some(opensubs::subtitle_path(std::path::Path::new(&path), &subs))
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|p| subs != "none" && std::path::Path::new(p).is_file())
        .or_else(|| meta.as_ref().and_then(|m| m.subtitle_path.clone()).filter(|p| episode.is_none() && std::path::Path::new(p).is_file()))
        .or_else(|| {
            let f = downloads::bundled_subtitle(&chosen.files, &name, &subs, true)?;
            downloads::resolve_path(&chosen.torrent, &f.name, false)
        });
    with_store(&app, &state, |s| {
        if let Some(m) = s.get_mut(&hash) {
            m.watched_at.get_or_insert(now());
            m.last_played_at = Some(now());
            if let Some(e) = &episode {
                if !m.watched_episodes.contains(e) {
                    m.watched_episodes.push(e.clone());
                }
            }
        }
    })
    .await;
    let play_id = state.play_gen.fetch_add(1, Ordering::SeqCst) + 1;
    // One player at a time: close the one we started before.
    if let Some((_, _, mut old)) = state.playing.lock().await.take() {
        old.close();
    }
    if let Some(p) = player::detect() {
        let fullscreen = fullscreen == Some(true);
        // the screen chosen on the phone page, if it's on now
        let screen = Some(player_screen).filter(|s| fullscreen && !s.is_empty() && screens::list().iter().any(|x| x.id == *s));
        let l = player::launch(&p, &path, &name, &audio, &subs, sub_file.as_deref(), resume, fullscreen && screen.is_none()).map_err(|e| format!("Couldn't start {}: {e}", p.path))?;
        if let Some(ctl) = l.control.clone() {
            // from now on "watched" for this file means "played to the end"
            with_store(&app, &state, |s| {
                if let Some(m) = s.get_mut(&hash) {
                    if !m.tracked.contains(&name) {
                        m.tracked.push(name.clone());
                    }
                }
            })
            .await;
            track_playback(app.clone(), play_id, hash.clone(), name.clone(), ctl.clone());
            if let Some(screen) = screen {
                let (app, child) = (app.clone(), l.child.id());
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    let _one = state.moving.lock().await;
                    player::move_to_screen(&ctl, child, &screen, true).await;
                });
            }
        }
        *state.playing.lock().await = Some((hash.clone(), file, l));
        let kind = if p.kind == player::Kind::Vlc { "vlc" } else { "mpv" };
        return Ok(PlayResult { player: kind.into(), language_forced: audio != "any" || subs != "none", resumed_at: resume });
    }
    tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| format!("Couldn't open {path}: {e}"))?;
    Ok(PlayResult { player: "default".into(), language_forced: false, resumed_at: None })
}

/// Every few seconds, save where the player is in the file (for "Continue
/// watching"). Stops when the player closes or another Play starts.
fn track_playback(app: AppHandle, play_id: u64, hash: String, file: String, ctl: player::Control) {
    tauri::async_runtime::spawn(async move {
        let mut misses = 0;
        // mpv needs a moment to open its IPC pipe
        let mut started = false;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            let state = app.state::<AppState>();
            if state.play_gen.load(Ordering::SeqCst) != play_id {
                break;
            }
            match player::status(&ctl).await {
                Some(st) => {
                    misses = 0;
                    started = true;
                    if st.stopped || st.time <= 0.0 {
                        continue;
                    }
                    let keep = downloads::position_to_keep(st.time, st.length);
                    if keep.is_none() && st.time < 60.0 {
                        continue; // just started: keep the old position for now
                    }
                    with_store(&app, &state, |s| {
                        if let Some(m) = s.get_mut(&hash) {
                            m.last_played_at = Some(now());
                            match keep {
                                Some((sec, len)) => {
                                    m.positions.insert(file.clone(), downloads::Position { sec, len, at: now() });
                                }
                                // in the credits: watched to the end
                                None => {
                                    m.positions.remove(&file);
                                    if !m.finished.contains(&file) {
                                        m.finished.push(file.clone());
                                    }
                                }
                            }
                        }
                    })
                    .await;
                }
                None => {
                    misses += 1;
                    if misses >= if started { 3 } else { 6 } {
                        break;
                    }
                }
            }
        }
    });
}

// ---- remote control (phone page) ---------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    hash: String,
    /// file name inside the torrent
    name: String,
    /// null: just started, or the player isn't answering
    status: Option<player::RemoteStatus>,
    /// id of the screen its window is on, if known
    screen: Option<String>,
}

/// What our player has open; None when it's closed.
pub async fn now_playing(state: &AppState) -> Option<NowPlaying> {
    let (hash, name, control, child) = {
        let mut p = state.playing.lock().await;
        let (h, _, l) = p.as_mut()?;
        if !l.alive() {
            return None;
        }
        (h.clone(), l.name.clone(), l.control.clone()?, l.child.id())
    };
    let (mut status, pid) = tokio::join!(player::remote_status(&control), player::window_pid(&control, child));
    if let Some(s) = &mut status {
        s.volume = volume::shown(s.volume).await;
    }
    Some(NowPlaying { hash, name, status, screen: screens::screen_of(pid) })
}

/// Choose the screen for Play on the phone page ("" = wherever Windows opens
/// it). What's playing now moves there too.
pub async fn set_player_screen(app: &AppHandle, state: &AppState, screen: String) -> CmdResult<()> {
    let mut s = current_settings(app, state).await;
    if s.player_screen != screen {
        s.player_screen = screen.clone();
        settings::save(app, &s)?;
        *state.settings.write().await = Some(s);
    }
    if screen.is_empty() {
        return Ok(());
    }
    let running = match state.playing.lock().await.as_mut() {
        Some((_, _, l)) => l.control.clone().filter(|_| l.alive()).map(|c| (c, l.child.id())),
        None => None,
    };
    let Some((control, child)) = running else { return Ok(()) };
    let _one = state.moving.lock().await;
    if player::move_to_screen(&control, child, &screen, false).await { Ok(()) } else { Err("The player didn't move to that screen".into()) }
}

/// Close the player in this many minutes (0 = turn the timer off). It stays on
/// when another episode starts meanwhile.
pub async fn set_sleep_timer(app: &AppHandle, state: &AppState, minutes: u32) {
    let at = (minutes > 0).then(|| now() + minutes as i64 * 60);
    *state.sleep_at.lock().await = at;
    let Some(at) = at else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(minutes as u64 * 60)).await;
        let state = app.state::<AppState>();
        let mut timer = state.sleep_at.lock().await;
        if *timer != Some(at) {
            return; // changed or turned off
        }
        *timer = None;
        if let Some((_, _, l)) = state.playing.lock().await.as_mut() {
            l.close();
        }
    });
}

pub async fn player_command(app: &AppHandle, state: &AppState, cmd: crate::phone::Remote) -> CmdResult<()> {
    let mut p = state.playing.lock().await;
    let Some((_, _, l)) = p.as_mut() else { return Err("Nothing is playing".into()) };
    if !l.alive() {
        return Err("Nothing is playing".into());
    }
    let Some(cmd) = cmd.to_player() else {
        l.close();
        return Ok(());
    };
    let control = l.control.clone().ok_or("The player doesn't answer")?;
    drop(p);
    let ok = match cmd {
        player::Cmd::Volume(v) => volume::set(app, &control, v).await,
        _ => player::command(&control, cmd).await,
    };
    if ok { Ok(()) } else { Err("The player doesn't answer".into()) }
}

/// Audio/subtitle languages remembered for a TV show: (audio, subtitles).
fn show_langs(app: &AppHandle, show_id: i64) -> Option<(Option<String>, Option<String>)> {
    let v = config_json(app, "show_prefs.json")?;
    let e = v.get(show_id.to_string())?;
    let get = |k: &str| e.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(String::from);
    Some((get("audioLanguage"), get("subtitleLanguage")))
}

#[tauri::command]
pub fn is_portable() -> bool {
    settings::portable_dir().is_some()
}

#[tauri::command]
pub fn detect_player() -> Option<player::Player> {
    player::detect()
}

#[tauri::command]
pub async fn show_in_folder(state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    let path = main_path(&state, &hash).await?;
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(err)
}

// ---- download actions ------------------------------------------------------------

#[tauri::command]
pub async fn pause_download(state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    client(&state).await?.stop(&hash).await.map_err(err)
}

/// Download one more episode from a season pack that's already in the library
/// (only some of its episodes were downloaded). Restarts the torrent if it was
/// stopped after finishing.
#[tauri::command]
pub async fn want_episode(app: AppHandle, state: State<'_, AppState>, hash: String, episode: String) -> CmdResult<()> {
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
    state.files_cache.lock().await.remove(&hash);
    let c = client(&state).await?;
    c.start(&hash).await.map_err(err)?;
    Ok(())
}

#[tauri::command]
pub async fn resume_download(app: AppHandle, state: State<'_, AppState>, hash: String) -> CmdResult<()> {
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
pub async fn remove_download(app: AppHandle, state: State<'_, AppState>, hash: String, delete_files: bool) -> CmdResult<()> {
    let c = client(&state).await?;
    // Windows locks a file the player has open, and qBittorrent would then
    // drop the torrent but leave the video on disk: close our player first.
    if delete_files {
        let mut playing = state.playing.lock().await;
        if playing.as_ref().is_some_and(|(h, _, _)| *h == hash) {
            if let Some((_, _, mut l)) = playing.take() {
                l.close();
                state.play_gen.fetch_add(1, Ordering::SeqCst);
                drop(playing);
                tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            }
        }
    }
    if delete_files {
        let meta = read_store(&app, &state, |s| s.get(&hash).cloned()).await;
        delete_with_files(&c, &hash, meta.as_ref()).await.map_err(err)?;
    } else {
        c.delete(&hash, false).await.map_err(err)?;
    }
    with_store(&app, &state, |s| s.remove(&hash)).await;
    state.files_cache.lock().await.remove(&hash);
    Ok(())
}

#[tauri::command]
pub async fn set_keep(app: AppHandle, state: State<'_, AppState>, hash: String, keep: bool) -> CmdResult<()> {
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
pub async fn fill_meta(app: AppHandle, state: State<'_, AppState>, hash: String, info: DownloadMeta) -> CmdResult<()> {
    with_store(&app, &state, |s| {
        let m = s.entry(hash.clone()).or_insert_with(|| DownloadMeta { added_at: now(), ..Default::default() });
        if m.tmdb_id.is_none() {
            m.tmdb_id = info.tmdb_id;
        }
        if m.title.is_empty() {
            m.title = info.title;
        }
        if m.media.is_none() {
            m.media = info.media;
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

// ---- subtitles -------------------------------------------------------------

pub(crate) async fn opensubs_client(app: &AppHandle, state: &AppState) -> CmdResult<opensubs::OpenSubs> {
    let s = current_settings(app, state).await;
    let pw = settings::os_password(&s.os_username).unwrap_or_default();
    opensubs::OpenSubs::new(&s.os_api_key, &s.os_username, &pw).map_err(err)
}

/// Download the subtitle for a launcher download in its chosen language.
#[tauri::command]
pub async fn fetch_subtitle(app: AppHandle, state: State<'_, AppState>, hash: String, file: Option<i64>) -> CmdResult<opensubs::Fetched> {
    let meta = read_store(&app, &state, |s| s.get(&hash).cloned()).await.ok_or("Not a launcher download")?;
    let lang = meta
        .subtitle_language
        .clone()
        .filter(|l| l != "none")
        .ok_or("No subtitle language chosen for this movie")?;
    let tmdb_id = meta.tmdb_id.ok_or("No TMDB id for this download")?;
    let Chosen { path, name, .. } = file_path(&state, &hash, file).await?;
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
pub struct NextSubtitle {
    #[serde(flatten)]
    fetched: opensubs::Fetched,
    /// the player was restarted at the same position with the new subtitle
    reloaded: bool,
}

/// Subtitle out of sync: download the next-best match (one not tried yet for
/// this file) over the current one and, if our player is playing it, restart
/// it at the same position with the new subtitle.
#[tauri::command]
pub async fn next_subtitle(app: AppHandle, state: State<'_, AppState>, hash: String, file: Option<i64>) -> CmdResult<NextSubtitle> {
    let meta = read_store(&app, &state, |s| s.get(&hash).cloned()).await.ok_or("Not a launcher download")?;
    let lang = meta.subtitle_language.clone().filter(|l| l != "none").ok_or("No subtitle language chosen for this download")?;
    let tmdb_id = meta.tmdb_id.ok_or("No TMDB id for this download")?;
    let Chosen { path, name, .. } = file_path(&state, &hash, file).await?;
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

    // Reload in the player at the same point, with the same audio language Play used.
    let prefs = current_settings(&app, &state).await.prefs;
    let (audio, _) = play_langs(&app, Some(&meta), &prefs);
    let mut playing = state.playing.lock().await;
    let mut reloaded = false;
    if let Some((h, fi, l)) = playing.as_mut() {
        // Load it into the running player first (no restart); else restart
        // the player at the same point with the new subtitle.
        if l.alive() && *h == hash && *fi == file {
            if let Some(ctl) = &l.control {
                if player::add_subtitle(ctl, &f.path).await {
                    return Ok(NextSubtitle { fetched: f, reloaded: true });
                }
            }
            let pos = match &l.control {
                Some(ctl) => player::position(ctl).await,
                None => None,
            };
            if let (Some(pos), Some(p)) = (pos, player::detect()) {
                l.close();
                let start = (pos - 3.0).max(0.0);
                let nl = player::launch(&p, &path, &name, &audio, &lang, Some(&f.path), Some(start), false).map_err(err)?;
                let play_id = state.play_gen.fetch_add(1, Ordering::SeqCst) + 1;
                if let Some(ctl) = nl.control.clone() {
                    track_playback(app.clone(), play_id, hash.clone(), name.clone(), ctl);
                }
                *playing = Some((hash.clone(), file, nl));
                reloaded = true;
            }
        }
    }
    Ok(NextSubtitle { fetched: f, reloaded })
}

// ---- queue -----------------------------------------------------------------

/// Put these downloads first in qBittorrent's queue, in this order. false:
/// qBittorrent's torrent queueing is off, so the order changes nothing.
#[tauri::command]
pub async fn queue_order(state: State<'_, AppState>, hashes: Vec<String>) -> CmdResult<bool> {
    client(&state).await?.top_prio(&hashes).await.map_err(err)
}

/// Turn on qBittorrent's queue, so the Downloading order counts (asked in the UI).
/// Limit one download's speed (bytes/s, 0 = no limit).
#[tauri::command]
pub async fn set_download_limit(state: State<'_, AppState>, hash: String, limit: i64) -> CmdResult<()> {
    client(&state).await?.set_download_limit(&hash, limit).await.map_err(err)
}

#[tauri::command]
pub async fn enable_queueing(state: State<'_, AppState>) -> CmdResult<()> {
    client(&state).await?.enable_queueing().await.map_err(err)
}

/// "Watch now": this download gets the whole connection. The other running
/// launcher downloads are stopped and start again once its file is done.
#[tauri::command]
pub async fn watch_now(app: AppHandle, state: State<'_, AppState>, hash: String) -> CmdResult<()> {
    let c = client(&state).await?;
    let _ = c.top_prio(std::slice::from_ref(&hash)).await;
    c.start(&hash).await.map_err(err)?;
    let torrents = c.torrents_by_tag(TAG).await.map_err(err)?;
    let mut paused = Vec::new();
    for t in torrents.iter().filter(|t| t.hash != hash && t.progress < 1.0) {
        if is_paused(t) {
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

#[cfg(test)]
mod tests {
    use super::{TorrentFile, TorrentInfo, is_local, stopped_unfinished};

    #[test]
    fn play_restarts_only_a_stopped_unfinished_file() {
        let t = |state: &str| -> TorrentInfo { serde_json::from_value(serde_json::json!({ "hash": "h", "name": "A", "state": state, "progress": 0.6, "dlspeed": 0, "eta": 0, "size": 20 })).unwrap() };
        let files: Vec<TorrentFile> = serde_json::from_value(serde_json::json!([
            { "index": 0, "name": "A/e1.mkv", "size": 10, "progress": 1, "priority": 1 },
            { "index": 1, "name": "A/e2.mkv", "size": 10, "progress": 0.2, "priority": 1 },
        ]))
        .unwrap();
        // qBittorrent 5 and 4 names
        assert!(stopped_unfinished(&t("stoppedDL"), &files, "A/e2.mkv"));
        assert!(stopped_unfinished(&t("pausedDL"), &files, "A/e2.mkv"));
        // this file is complete, or the download is already running
        assert!(!stopped_unfinished(&t("stoppedDL"), &files, "A/e1.mkv"));
        assert!(!stopped_unfinished(&t("downloading"), &files, "A/e2.mkv"));
    }

    #[test]
    fn local_urls() {
        assert!(is_local("http://localhost:8080"));
        assert!(is_local("127.0.0.1:8080"));
        assert!(!is_local("http://192.168.1.5:8080"));
        assert!(!is_local("https://box.example/qbt"));
    }
}
