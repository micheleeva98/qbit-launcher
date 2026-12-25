//! Minimal qBittorrent Web API (v2) client.
//!
//! Requests go out from Rust rather than the webview, so there is no CORS
//! problem and the session cookie stays out of the frontend.
//! API reference: https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-(qBittorrent-5.0)

use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, thiserror::Error)]
pub enum QbitError {
    #[error("Invalid qBittorrent address: {0}")]
    BadUrl(String),
    #[error("Can't reach qBittorrent at {0}. Is it running with the Web UI enabled?")]
    Unreachable(String),
    #[error("qBittorrent at {0} didn't answer in time (busy?)")]
    Timeout(String),
    #[error("Wrong username or password")]
    BadCredentials,
    #[error("qBittorrent banned this IP after too many failed logins. Wait or restart qBittorrent.")]
    Banned,
    #[error("Not logged in, or the session expired")]
    Unauthorized,
    #[error("qBittorrent allows at most 5 running searches. Stop one first.")]
    TooManySearches,
    #[error("Search job not found")]
    SearchNotFound,
    #[error("qBittorrent rejected the torrent: {0}")]
    AddRejected(String),
    #[error("Unexpected response from qBittorrent: HTTP {status}: {body}")]
    Unexpected { status: u16, body: String },
    #[error("HTTP error: {0}")]
    Http(#[from] reqwest::Error),
}

pub type Result<T> = std::result::Result<T, QbitError>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchCategory {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchPlugin {
    pub enabled: bool,
    pub full_name: String,
    pub name: String,
    #[serde(default)]
    pub supported_categories: Vec<SearchCategory>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    #[serde(default)]
    pub descr_link: String,
    pub file_name: String,
    /// Bytes; -1 when the plugin doesn't know.
    #[serde(default = "minus_one")]
    pub file_size: i64,
    pub file_url: String,
    #[serde(default = "minus_one")]
    pub nb_leechers: i64,
    #[serde(default = "minus_one")]
    pub nb_seeders: i64,
    #[serde(default)]
    pub site_url: String,
    /// Plugin that produced the result (newer qBittorrent versions only).
    #[serde(default)]
    pub engine_name: Option<String>,
    /// Unix timestamp (newer qBittorrent versions only).
    #[serde(default)]
    pub pub_date: Option<i64>,
}

fn minus_one() -> i64 {
    -1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub results: Vec<SearchResult>,
    /// "Running" or "Stopped"
    pub status: String,
    pub total: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddOptions {
    pub save_path: Option<String>,
    pub category: Option<String>,
    pub stopped: Option<bool>,
    /// Search plugin name that should download plugin-page URLs (API 2.13.1+;
    /// older versions ignore it).
    pub downloader: Option<String>,
    pub sequential: bool,
    pub first_last_piece: bool,
    /// Comma-separated
    pub tags: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct TorrentInfo {
    pub hash: String,
    pub name: String,
    pub state: String,
    pub progress: f64,
    /// bytes/s
    pub dlspeed: i64,
    /// seconds; 8640000 = infinite
    pub eta: i64,
    pub size: i64,
    #[serde(default)]
    pub amount_left: i64,
    #[serde(default)]
    pub save_path: String,
    #[serde(default)]
    pub download_path: String,
    #[serde(default)]
    pub content_path: String,
    #[serde(default)]
    pub tags: String,
    #[serde(default)]
    pub num_seeds: i64,
    #[serde(default)]
    pub added_on: i64,
    /// queue position (1 = first); 0 or -1 when qBittorrent's queueing is off
    #[serde(default)]
    pub priority: i64,
    /// this torrent's own download limit in bytes/s; 0 or less = none
    #[serde(default)]
    pub dl_limit: i64,
    /// sequential download on
    #[serde(default)]
    pub seq_dl: bool,
    /// first/last piece priority on
    #[serde(default)]
    pub f_l_piece_prio: bool,
}

impl TorrentInfo {
    pub fn tag_list(&self) -> Vec<String> {
        self.tags.split(',').map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TorrentFile {
    /// Missing on old versions: position in the list is the id then.
    pub index: Option<i64>,
    pub name: String,
    pub size: i64,
    pub progress: f64,
    pub priority: i64,
    #[serde(default)]
    pub piece_range: Vec<i64>,
}

/// Info-hash (lowercase hex) of a v1 magnet link, if it is one.
pub fn magnet_hash(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    let start = lower.find("xt=urn:btih:")? + "xt=urn:btih:".len();
    let v: String = lower[start..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    match v.len() {
        40 if v.chars().all(|c| c.is_ascii_hexdigit()) => Some(v),
        32 => base32_hex(&v),
        _ => None,
    }
}

fn base32_hex(s: &str) -> Option<String> {
    let (mut bits, mut n, mut out) = (0u64, 0u32, String::new());
    for c in s.chars() {
        let v = match c {
            'a'..='z' => c as u64 - 'a' as u64,
            '2'..='7' => c as u64 - '2' as u64 + 26,
            _ => return None,
        };
        bits = (bits << 5) | v;
        n += 5;
        if n >= 8 {
            n -= 8;
            out.push_str(&format!("{:02x}", (bits >> n) & 0xff));
        }
        bits &= (1 << n) - 1;
    }
    Some(out)
}

#[derive(Debug, Clone)]
struct Credentials {
    username: String,
    password: String,
}

/// Where qBittorrent puts files (part of `app/preferences`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct FolderPrefs {
    pub save_path: String,
    /// keep unfinished downloads in `temp_path`
    pub temp_path_enabled: bool,
    pub temp_path: String,
}

#[derive(Debug, Clone)]
pub struct QbitClient {
    base: Url,
    http: Client,
    creds: Option<Credentials>,
}

impl QbitClient {
    /// `base_url` like `http://localhost:8080`. A trailing path is kept, so
    /// reverse-proxy setups like `https://host/qbt/` work too.
    pub fn new(base_url: &str) -> Result<Self> {
        let trimmed = base_url.trim();
        let with_scheme = if trimmed.contains("://") {
            trimmed.to_string()
        } else {
            format!("http://{trimmed}")
        };
        let mut base = Url::parse(&with_scheme).map_err(|e| QbitError::BadUrl(e.to_string()))?;
        if !matches!(base.scheme(), "http" | "https") {
            return Err(QbitError::BadUrl(format!("unsupported scheme {}", base.scheme())));
        }
        if !base.path().ends_with('/') {
            let p = format!("{}/", base.path());
            base.set_path(&p);
        }
        let http = Client::builder()
            .cookie_store(true)
            .timeout(std::time::Duration::from_secs(20))
            .build()?;
        Ok(Self { base, http, creds: None })
    }

    pub fn base_url(&self) -> &str {
        self.base.as_str()
    }

    fn endpoint(&self, path: &str) -> Url {
        self.base.join(&format!("api/v2/{path}")).expect("static path joins")
    }

    /// qBittorrent's CSRF check wants Referer/Origin to match the Host.
    fn origin(&self) -> String {
        self.base.origin().ascii_serialization()
    }

    fn get(&self, path: &str) -> RequestBuilder {
        self.http.get(self.endpoint(path)).header("Referer", self.origin())
    }

    fn post(&self, path: &str) -> RequestBuilder {
        self.http
            .post(self.endpoint(path))
            .header("Referer", self.origin())
            .header("Origin", self.origin())
    }

    async fn send(&self, rb: RequestBuilder) -> Result<Response> {
        rb.send().await.map_err(|e| {
            if e.is_connect() {
                QbitError::Unreachable(self.base.to_string())
            } else if e.is_timeout() {
                QbitError::Timeout(self.base.to_string())
            } else {
                QbitError::Http(e)
            }
        })
    }

    /// Log in. Empty username skips login (for "Bypass authentication for
    /// clients on localhost") and only checks that the API answers.
    pub async fn login(&mut self, username: &str, password: &str) -> Result<String> {
        if username.is_empty() {
            self.creds = None;
            return self.version().await;
        }
        self.do_login(username, password).await?;
        self.creds = Some(Credentials { username: username.into(), password: password.into() });
        self.version().await
    }

    async fn do_login(&self, username: &str, password: &str) -> Result<()> {
        let resp = self
            .send(self.post("auth/login").form(&[("username", username), ("password", password)]))
            .await?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        match status {
            // v5.2.0+ returns 204 on success, older versions 200 + "Ok."
            StatusCode::NO_CONTENT => Ok(()),
            StatusCode::OK if body.trim() == "Ok." || body.trim().is_empty() => Ok(()),
            StatusCode::OK | StatusCode::UNAUTHORIZED => Err(QbitError::BadCredentials),
            StatusCode::FORBIDDEN => Err(QbitError::Banned),
            s => Err(QbitError::Unexpected { status: s.as_u16(), body }),
        }
    }

    /// Send a request; on 403 (expired session) log in again once and retry.
    async fn authed<F>(&self, build: F) -> Result<Response>
    where
        F: Fn() -> RequestBuilder,
    {
        let resp = self.send(build()).await?;
        if resp.status() != StatusCode::FORBIDDEN {
            return Ok(resp);
        }
        let Some(c) = &self.creds else { return Err(QbitError::Unauthorized) };
        self.do_login(&c.username, &c.password).await?;
        let resp = self.send(build()).await?;
        if resp.status() == StatusCode::FORBIDDEN {
            return Err(QbitError::Unauthorized);
        }
        Ok(resp)
    }

    async fn expect_ok(resp: Response) -> Result<Response> {
        if resp.status().is_success() {
            Ok(resp)
        } else {
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            Err(QbitError::Unexpected { status, body })
        }
    }

    pub async fn version(&self) -> Result<String> {
        let resp = Self::expect_ok(self.authed(|| self.get("app/version")).await?).await?;
        Ok(resp.text().await?.trim().to_string())
    }

    pub async fn search_plugins(&self) -> Result<Vec<SearchPlugin>> {
        let resp = Self::expect_ok(self.authed(|| self.get("search/plugins")).await?).await?;
        Ok(resp.json().await?)
    }

    /// `plugins`: "enabled", "all", or names joined with `|`.
    pub async fn search_start(&self, pattern: &str, plugins: &str, category: &str) -> Result<i64> {
        #[derive(Deserialize)]
        struct Id {
            id: i64,
        }
        let resp = self
            .authed(|| {
                self.post("search/start").form(&[
                    ("pattern", pattern),
                    ("plugins", plugins),
                    ("category", category),
                ])
            })
            .await?;
        if resp.status() == StatusCode::CONFLICT {
            return Err(QbitError::TooManySearches);
        }
        Ok(Self::expect_ok(resp).await?.json::<Id>().await?.id)
    }

    pub async fn search_results(&self, id: i64, offset: i64, limit: i64) -> Result<SearchResults> {
        let resp = self
            .authed(|| {
                self.post("search/results").form(&[
                    ("id", id.to_string()),
                    ("offset", offset.to_string()),
                    ("limit", limit.to_string()),
                ])
            })
            .await?;
        if resp.status() == StatusCode::NOT_FOUND {
            return Err(QbitError::SearchNotFound);
        }
        Ok(Self::expect_ok(resp).await?.json().await?)
    }

    pub async fn search_stop(&self, id: i64) -> Result<()> {
        let resp = self.authed(|| self.post("search/stop").form(&[("id", id.to_string())])).await?;
        match resp.status() {
            StatusCode::NOT_FOUND => Ok(()), // already gone: fine
            _ => Self::expect_ok(resp).await.map(|_| ()),
        }
    }

    pub async fn search_delete(&self, id: i64) -> Result<()> {
        let resp = self.authed(|| self.post("search/delete").form(&[("id", id.to_string())])).await?;
        match resp.status() {
            StatusCode::NOT_FOUND => Ok(()),
            _ => Self::expect_ok(resp).await.map(|_| ()),
        }
    }

    /// Add a torrent by URL or magnet link.
    pub async fn add_url(&self, url: &str, opts: &AddOptions) -> Result<()> {
        let build = || {
            let mut form = reqwest::multipart::Form::new().text("urls", url.to_string());
            if let Some(v) = opts.save_path.as_deref().filter(|s| !s.is_empty()) {
                form = form.text("savepath", v.to_string());
            }
            if let Some(v) = opts.category.as_deref().filter(|s| !s.is_empty()) {
                form = form.text("category", v.to_string());
            }
            if let Some(v) = opts.stopped {
                // `paused` for qBittorrent < 5.0, `stopped` for 5.0+
                form = form.text("stopped", v.to_string()).text("paused", v.to_string());
            }
            if let Some(v) = opts.downloader.as_deref().filter(|s| !s.is_empty()) {
                form = form.text("downloader", v.to_string());
            }
            if opts.sequential {
                form = form.text("sequentialDownload", "true");
            }
            if opts.first_last_piece {
                form = form.text("firstLastPiecePrio", "true");
            }
            if let Some(v) = opts.tags.as_deref().filter(|s| !s.is_empty()) {
                form = form.text("tags", v.to_string());
            }
            self.post("torrents/add").multipart(form)
        };
        let resp = self.authed(build).await?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        match status {
            // 202 = accepted, still fetching (5.2+)
            StatusCode::OK | StatusCode::ACCEPTED if body.trim() != "Fails." => Ok(()),
            StatusCode::OK | StatusCode::CONFLICT => Err(QbitError::AddRejected(
                "nothing was added (duplicate or invalid link?)".into(),
            )),
            StatusCode::UNSUPPORTED_MEDIA_TYPE => Err(QbitError::AddRejected("invalid torrent file".into())),
            s => Err(QbitError::Unexpected { status: s.as_u16(), body }),
        }
    }

    pub async fn torrents_by_tag(&self, tag: &str) -> Result<Vec<TorrentInfo>> {
        let resp = self.authed(|| self.get("torrents/info").query(&[("tag", tag)])).await?;
        let list: Vec<TorrentInfo> = Self::expect_ok(resp).await?.json().await?;
        // Old versions ignore `tag`: filter here too.
        Ok(list.into_iter().filter(|t| t.tag_list().iter().any(|x| x == tag)).collect())
    }

    pub async fn torrents_by_hashes(&self, hashes: &[String]) -> Result<Vec<TorrentInfo>> {
        let h = hashes.join("|");
        let resp = self.authed(|| self.get("torrents/info").query(&[("hashes", h.as_str())])).await?;
        let list: Vec<TorrentInfo> = Self::expect_ok(resp).await?.json().await?;
        Ok(list.into_iter().filter(|t| hashes.contains(&t.hash)).collect())
    }

    pub async fn add_tag(&self, hash: &str, tag: &str) -> Result<()> {
        let resp = self.authed(|| self.post("torrents/addTags").form(&[("hashes", hash), ("tags", tag)])).await?;
        Self::expect_ok(resp).await.map(|_| ())
    }

    pub async fn torrent_files(&self, hash: &str) -> Result<Vec<TorrentFile>> {
        let resp = self.authed(|| self.get("torrents/files").query(&[("hash", hash)])).await?;
        let mut files: Vec<TorrentFile> = Self::expect_ok(resp).await?.json().await?;
        for (i, f) in files.iter_mut().enumerate() {
            f.index.get_or_insert(i as i64);
        }
        Ok(files)
    }

    pub async fn piece_states(&self, hash: &str) -> Result<Vec<u8>> {
        let resp = self.authed(|| self.get("torrents/pieceStates").query(&[("hash", hash)])).await?;
        Ok(Self::expect_ok(resp).await?.json().await?)
    }

    /// 409 = metadata not there yet; reported as Ok(false).
    pub async fn set_file_priority(&self, hash: &str, ids: &[i64], priority: i64) -> Result<bool> {
        let id = ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join("|");
        let resp = self
            .authed(|| {
                self.post("torrents/filePrio").form(&[
                    ("hash", hash.to_string()),
                    ("id", id.clone()),
                    ("priority", priority.to_string()),
                ])
            })
            .await?;
        if resp.status() == StatusCode::CONFLICT {
            return Ok(false);
        }
        Self::expect_ok(resp).await.map(|_| true)
    }

    pub async fn remove_tag(&self, hash: &str, tag: &str) -> Result<()> {
        let resp = self
            .authed(|| self.post("torrents/removeTags").form(&[("hashes", hash), ("tags", tag)]))
            .await?;
        Self::expect_ok(resp).await?;
        // Drop the now-unused tag from qBittorrent's tag list too.
        let _ = self.authed(|| self.post("torrents/deleteTags").form(&[("tags", tag)])).await;
        Ok(())
    }

    /// v5 renamed pause/resume to stop/start; try the new name first.
    async fn post_renamed(&self, new: &str, old: &str, hash: &str) -> Result<()> {
        let resp = self.authed(|| self.post(&format!("torrents/{new}")).form(&[("hashes", hash)])).await?;
        if resp.status() == StatusCode::NOT_FOUND {
            let resp = self.authed(|| self.post(&format!("torrents/{old}")).form(&[("hashes", hash)])).await?;
            return Self::expect_ok(resp).await.map(|_| ());
        }
        Self::expect_ok(resp).await.map(|_| ())
    }

    /// Move these torrents to the top of qBittorrent's queue, keeping their
    /// order ("a|b|c": a first). 409 = queueing is off in qBittorrent.
    pub async fn top_prio(&self, hashes: &[String]) -> Result<bool> {
        // topPrio on each, last first, so the first ends up on top
        for h in hashes.iter().rev() {
            let resp = self.authed(|| self.post("torrents/topPrio").form(&[("hashes", h.as_str())])).await?;
            if resp.status() == StatusCode::CONFLICT {
                return Ok(false);
            }
            Self::expect_ok(resp).await?;
        }
        Ok(true)
    }

    /// Turn on qBittorrent's torrent queue (Options → BitTorrent → Torrent
    /// queueing), so queue order decides what downloads first.
    pub async fn enable_queueing(&self) -> Result<()> {
        let json = r#"{"queueing_enabled":true}"#;
        let resp = self.authed(|| self.post("app/setPreferences").form(&[("json", json)])).await?;
        Self::expect_ok(resp).await.map(|_| ())
    }

    pub async fn folder_prefs(&self) -> Result<FolderPrefs> {
        let resp = self.authed(|| self.get("app/preferences")).await?;
        Ok(Self::expect_ok(resp).await?.json().await?)
    }

    /// One torrent's own download limit in bytes/s (0 = none).
    pub async fn set_download_limit(&self, hash: &str, limit: i64) -> Result<()> {
        let resp = self
            .authed(|| self.post("torrents/setDownloadLimit").form(&[("hashes", hash.to_string()), ("limit", limit.max(0).to_string())]))
            .await?;
        Self::expect_ok(resp).await.map(|_| ())
    }

    /// Global speed limits in bytes/s (0 = unlimited).
    pub async fn set_speed_limits(&self, download: i64, upload: i64) -> Result<()> {
        let resp = self.authed(|| self.post("transfer/setDownloadLimit").form(&[("limit", download.to_string())])).await?;
        Self::expect_ok(resp).await?;
        let resp = self.authed(|| self.post("transfer/setUploadLimit").form(&[("limit", upload.to_string())])).await?;
        Self::expect_ok(resp).await?;
        Ok(())
    }

    pub async fn stop(&self, hash: &str) -> Result<()> {
        self.post_renamed("stop", "pause", hash).await
    }

    pub async fn start(&self, hash: &str) -> Result<()> {
        self.post_renamed("start", "resume", hash).await
    }

    pub async fn delete(&self, hash: &str, delete_files: bool) -> Result<()> {
        let resp = self
            .authed(|| {
                self.post("torrents/delete")
                    .form(&[("hashes", hash.to_string()), ("deleteFiles", delete_files.to_string())])
            })
            .await?;
        Self::expect_ok(resp).await.map(|_| ())
    }


    /// Incremental state (`rid` from the previous answer, 0 = everything).
    pub async fn sync_maindata(&self, rid: i64) -> Result<serde_json::Value> {
        let rid = rid.to_string();
        let resp = self.authed(|| self.get("sync/maindata").query(&[("rid", rid.as_str())])).await?;
        Ok(Self::expect_ok(resp).await?.json().await?)
    }

    pub async fn toggle_sequential(&self, hash: &str) -> Result<()> {
        let resp = self.authed(|| self.post("torrents/toggleSequentialDownload").form(&[("hashes", hash)])).await?;
        Self::expect_ok(resp).await.map(|_| ())
    }

    pub async fn toggle_first_last(&self, hash: &str) -> Result<()> {
        let resp = self.authed(|| self.post("torrents/toggleFirstLastPiecePrio").form(&[("hashes", hash)])).await?;
        Self::expect_ok(resp).await.map(|_| ())
    }

    /// Free space on qBittorrent's default save disk, in bytes (None if unknown).
    pub async fn free_space(&self) -> Result<Option<i64>> {
        let resp = self.authed(|| self.get("sync/maindata").query(&[("rid", "0")])).await?;
        let v: serde_json::Value = Self::expect_ok(resp).await?.json().await?;
        Ok(v.get("server_state").and_then(|s| s.get("free_space_on_disk")).and_then(|x| x.as_i64()))
    }

}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{body_string_contains, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    async fn logged_in(server: &MockServer) -> QbitClient {
        Mock::given(method("POST"))
            .and(path("/api/v2/auth/login"))
            .respond_with(ResponseTemplate::new(204).insert_header("Set-Cookie", "SID=abc; path=/"))
            .mount(server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v2/app/version"))
            .respond_with(ResponseTemplate::new(200).set_body_string("v5.1.2"))
            .mount(server)
            .await;
        let mut c = QbitClient::new(&server.uri()).unwrap();
        assert_eq!(c.login("admin", "pw").await.unwrap(), "v5.1.2");
        c
    }

    #[test]
    fn magnet_hashes() {
        let hex = "c9e15763f722f23e98a29decdfae341b98d53056";
        assert_eq!(magnet_hash(&format!("magnet:?xt=urn:btih:{}&dn=x", hex.to_uppercase())).as_deref(), Some(hex));
        // same hash in base32
        assert_eq!(magnet_hash("magnet:?xt=urn:btih:ZHQVOY7XELZD5GFCTXWN7LRUDOMNKMCW&dn=x").as_deref(), Some(hex));
        assert_eq!(magnet_hash("https://site/file.torrent"), None);
    }

    #[test]
    fn url_normalisation() {
        let c = QbitClient::new("localhost:8080").unwrap();
        assert_eq!(c.base_url(), "http://localhost:8080/");
        assert_eq!(c.endpoint("app/version").as_str(), "http://localhost:8080/api/v2/app/version");
        let c = QbitClient::new("https://box/qbt").unwrap();
        assert_eq!(c.endpoint("app/version").as_str(), "https://box/qbt/api/v2/app/version");
        assert!(QbitClient::new("ftp://x").is_err());
    }

    #[tokio::test]
    async fn login_sends_referer_and_cookie_is_reused() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("GET"))
            .and(path("/api/v2/search/plugins"))
            .and(header("cookie", "SID=abc"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"[{"enabled":true,"fullName":"Legit Torrents","name":"legittorrents","supportedCategories":[{"id":"all","name":"All categories"}],"url":"http://x","version":"2.3"}]"#,
            ))
            .mount(&server)
            .await;
        let plugins = c.search_plugins().await.unwrap();
        assert_eq!(plugins[0].name, "legittorrents");
        let reqs = server.received_requests().await.unwrap();
        let login = reqs.iter().find(|r| r.url.path() == "/api/v2/auth/login").unwrap();
        assert_eq!(login.headers.get("referer").unwrap(), server.uri().as_str());
    }

    #[tokio::test]
    async fn old_style_login_failure() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/v2/auth/login"))
            .respond_with(ResponseTemplate::new(200).set_body_string("Fails."))
            .mount(&server)
            .await;
        let mut c = QbitClient::new(&server.uri()).unwrap();
        assert!(matches!(c.login("a", "b").await, Err(QbitError::BadCredentials)));
    }

    #[tokio::test]
    async fn new_style_login_failure_and_ban() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/v2/auth/login"))
            .and(body_string_contains("username=a"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v2/auth/login"))
            .and(body_string_contains("username=banned"))
            .respond_with(ResponseTemplate::new(403))
            .mount(&server)
            .await;
        let mut c = QbitClient::new(&server.uri()).unwrap();
        assert!(matches!(c.login("a", "b").await, Err(QbitError::BadCredentials)));
        assert!(matches!(c.login("banned", "b").await, Err(QbitError::Banned)));
    }

    #[tokio::test]
    async fn unreachable_server() {
        let mut c = QbitClient::new("http://127.0.0.1:1").unwrap();
        assert!(matches!(c.login("a", "b").await, Err(QbitError::Unreachable(_))));
    }

    #[tokio::test]
    async fn search_flow() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("POST"))
            .and(path("/api/v2/search/start"))
            .and(body_string_contains("pattern=big+buck+bunny"))
            .and(body_string_contains("plugins=enabled"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"id":42}"#))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v2/search/results"))
            .and(body_string_contains("id=42"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"results":[{"descrLink":"d","fileName":"Big.Buck.Bunny.2008.1080p","fileSize":-1,"fileUrl":"magnet:?xt=urn:btih:abc","nbLeechers":1,"nbSeeders":10,"siteUrl":"s","engineName":"legittorrents"}],"status":"Stopped","total":1}"#,
            ))
            .mount(&server)
            .await;
        let id = c.search_start("big buck bunny", "enabled", "all").await.unwrap();
        assert_eq!(id, 42);
        let r = c.search_results(id, 0, 100).await.unwrap();
        assert_eq!(r.status, "Stopped");
        assert_eq!(r.results[0].nb_seeders, 10);
        assert_eq!(r.results[0].engine_name.as_deref(), Some("legittorrents"));
        assert_eq!(r.results[0].pub_date, None);
    }

    #[tokio::test]
    async fn too_many_searches() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("POST"))
            .and(path("/api/v2/search/start"))
            .respond_with(ResponseTemplate::new(409))
            .mount(&server)
            .await;
        assert!(matches!(c.search_start("x", "enabled", "all").await, Err(QbitError::TooManySearches)));
    }

    #[tokio::test]
    async fn expired_session_relogs_once() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        // First call 403s, second succeeds.
        Mock::given(method("GET"))
            .and(path("/api/v2/search/plugins"))
            .respond_with(ResponseTemplate::new(403))
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v2/search/plugins"))
            .respond_with(ResponseTemplate::new(200).set_body_string("[]"))
            .mount(&server)
            .await;
        assert!(c.search_plugins().await.unwrap().is_empty());
        let logins = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|r| r.url.path() == "/api/v2/auth/login")
            .count();
        assert_eq!(logins, 2);
    }

    #[tokio::test]
    async fn add_torrent() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("POST"))
            .and(path("/api/v2/torrents/add"))
            .and(body_string_contains("magnet:?xt=urn:btih:abc"))
            .and(body_string_contains("legittorrents"))
            .respond_with(ResponseTemplate::new(202).set_body_string(r#"{"pending_count":1}"#))
            .mount(&server)
            .await;
        let opts = AddOptions { downloader: Some("legittorrents".into()), ..Default::default() };
        c.add_url("magnet:?xt=urn:btih:abc", &opts).await.unwrap();
    }

    #[tokio::test]
    async fn add_sequential_with_tags() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("POST"))
            .and(path("/api/v2/torrents/add"))
            .and(body_string_contains("sequentialDownload"))
            .and(body_string_contains("firstLastPiecePrio"))
            .and(body_string_contains("qbit-launcher,qbl-1"))
            .respond_with(ResponseTemplate::new(200).set_body_string("Ok."))
            .mount(&server)
            .await;
        let o = AddOptions {
            sequential: true,
            first_last_piece: true,
            tags: Some("qbit-launcher,qbl-1".into()),
            ..Default::default()
        };
        c.add_url("magnet:?xt=urn:btih:abc", &o).await.unwrap();
    }

    #[tokio::test]
    async fn torrents_files_pieces() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("GET"))
            .and(path("/api/v2/torrents/info"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"[{"hash":"h1","name":"A","state":"downloading","progress":0.1,"dlspeed":1000,"eta":60,"size":100,"tags":"qbit-launcher, qbl-1"},
                    {"hash":"h2","name":"B","state":"downloading","progress":0.1,"dlspeed":1000,"eta":60,"size":100,"tags":"other"}]"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v2/torrents/files"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"[{"name":"A/a.mkv","size":90,"progress":0.1,"priority":1,"piece_range":[0,8]},{"name":"A/sample.mkv","size":10,"progress":0,"priority":1,"piece_range":[9,9]}]"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/v2/torrents/pieceStates"))
            .respond_with(ResponseTemplate::new(200).set_body_string("[2,2,1,0,0,0,0,0,2,0]"))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v2/torrents/stop"))
            .respond_with(ResponseTemplate::new(404))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v2/torrents/pause"))
            .respond_with(ResponseTemplate::new(200))
            .mount(&server)
            .await;
        let list = c.torrents_by_tag("qbit-launcher").await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].tag_list(), vec!["qbit-launcher", "qbl-1"]);
        let files = c.torrent_files("h1").await.unwrap();
        assert_eq!(files[1].index, Some(1));
        assert_eq!(c.piece_states("h1").await.unwrap()[0], 2);
        c.stop("h1").await.unwrap(); // falls back to v4 "pause"
    }

    #[tokio::test]
    async fn limits_one_download() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("POST"))
            .and(path("/api/v2/torrents/setDownloadLimit"))
            .and(body_string_contains("hashes=h1"))
            .and(body_string_contains("limit=2000000"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        c.set_download_limit("h1", 2_000_000).await.unwrap();
    }

    #[tokio::test]
    async fn add_torrent_rejected_old_and_new() {
        let server = MockServer::start().await;
        let c = logged_in(&server).await;
        Mock::given(method("POST"))
            .and(path("/api/v2/torrents/add"))
            .and(body_string_contains("old"))
            .respond_with(ResponseTemplate::new(200).set_body_string("Fails."))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v2/torrents/add"))
            .and(body_string_contains("new"))
            .respond_with(ResponseTemplate::new(409))
            .mount(&server)
            .await;
        let o = AddOptions::default();
        assert!(matches!(c.add_url("magnet:old", &o).await, Err(QbitError::AddRejected(_))));
        assert!(matches!(c.add_url("magnet:new", &o).await, Err(QbitError::AddRejected(_))));
    }
}
