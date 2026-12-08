//! OpenSubtitles.com REST API (v1): search by TMDB id + file hash, download.
//! Needs an API key (free "API consumer" in an opensubtitles.com account)
//! and the account's username/password: downloads require a login, and free
//! accounts have a small daily download quota.
//! Docs: https://opensubtitles.stoplight.io/docs/opensubtitles-api

use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const DEFAULT_BASE: &str = "https://api.opensubtitles.com/api/v1/";
const USER_AGENT: &str = concat!("qBitLauncher v", env!("CARGO_PKG_VERSION"));

#[derive(Debug, thiserror::Error)]
pub enum OsError {
    #[error("OpenSubtitles API key or account missing (Settings)")]
    NotConfigured,
    #[error("OpenSubtitles rejected the API key or login")]
    Unauthorized,
    #[error("OpenSubtitles daily download limit reached{0}")]
    Quota(String),
    #[error("No {0} subtitles found on OpenSubtitles for this movie")]
    NoneFound(String),
    #[error("OpenSubtitles error: HTTP {0}: {1}")]
    Status(u16, String),
    #[error("OpenSubtitles request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("File error: {0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, OsError>;

/// OpenSubtitles "moviehash": file size + sum of the first and last 64 KiB
/// as little-endian u64s (wrapping). Both ends are downloaded early thanks
/// to first/last-piece priority.
pub fn movie_hash(path: &Path) -> std::io::Result<String> {
    const CHUNK: u64 = 65536;
    let mut f = std::fs::File::open(path)?;
    let size = f.metadata()?.len();
    if size < CHUNK * 2 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "file too small"));
    }
    let mut hash = size;
    let mut buf = vec![0u8; CHUNK as usize];
    for pos in [SeekFrom::Start(0), SeekFrom::End(-(CHUNK as i64))] {
        f.seek(pos)?;
        f.read_exact(&mut buf)?;
        for c in buf.chunks_exact(8) {
            hash = hash.wrapping_add(u64::from_le_bytes(c.try_into().unwrap()));
        }
    }
    Ok(format!("{hash:016x}"))
}

#[derive(Debug, Deserialize)]
struct SearchResp {
    #[serde(default)]
    data: Vec<SubItem>,
}

#[derive(Debug, Deserialize)]
struct SubItem {
    attributes: SubAttrs,
}

#[derive(Debug, Deserialize)]
struct SubAttrs {
    #[serde(default)]
    language: String,
    #[serde(default)]
    download_count: i64,
    #[serde(default)]
    release: String,
    #[serde(default)]
    moviehash_match: bool,
    #[serde(default)]
    machine_translated: bool,
    #[serde(default)]
    ai_translated: bool,
    #[serde(default)]
    hearing_impaired: bool,
    #[serde(default)]
    files: Vec<SubFile>,
}

#[derive(Debug, Deserialize)]
struct SubFile {
    file_id: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub file_id: i64,
    pub release: String,
    pub language: String,
    pub hash_match: bool,
    pub score: f64,
}

#[derive(Deserialize)]
struct LoginResp {
    token: String,
    #[serde(default)]
    base_url: Option<String>,
}

#[derive(Deserialize)]
struct DownloadResp {
    link: Option<String>,
    #[serde(default)]
    remaining: Option<i64>,
    #[serde(default)]
    reset_time: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fetched {
    pub path: String,
    pub release: String,
    pub hash_match: bool,
    /// downloads left today, as reported by OpenSubtitles
    pub remaining: Option<i64>,
    pub file_id: i64,
    /// 1-based position of this subtitle among the matches, and how many there are
    pub rank: usize,
    pub total: usize,
}

pub struct OpenSubs {
    http: Client,
    base: String,
    api_key: String,
    username: String,
    password: String,
}

/// Word overlap between two release names (0..1).
fn similarity(a: &str, b: &str) -> f64 {
    let words = |s: &str| -> std::collections::HashSet<String> {
        s.to_lowercase()
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|w| w.len() > 1)
            .map(String::from)
            .collect()
    };
    let (wa, wb) = (words(a), words(b));
    if wa.is_empty() || wb.is_empty() {
        return 0.0;
    }
    wa.intersection(&wb).count() as f64 / wa.len().max(wb.len()) as f64
}

/// Best first: exact file-hash match, same release name, human-made,
/// popular, not hearing-impaired.
fn rank(items: Vec<SubItem>, release: &str) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = items
        .into_iter()
        .filter_map(|i| {
            let a = i.attributes;
            let file_id = a.files.first()?.file_id;
            let mut score = 0.0;
            if a.moviehash_match {
                score += 100.0;
            }
            score += 40.0 * similarity(&a.release, release);
            if a.machine_translated || a.ai_translated {
                score -= 30.0;
            }
            if a.hearing_impaired {
                score -= 3.0;
            }
            score += 5.0 * ((1 + a.download_count.max(0)) as f64).log10();
            Some(Candidate { file_id, release: a.release, language: a.language, hash_match: a.moviehash_match, score })
        })
        .collect();
    out.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    out
}

impl OpenSubs {
    pub fn new(api_key: &str, username: &str, password: &str) -> Result<Self> {
        let base = std::env::var("QBL_OS_BASE").unwrap_or_else(|_| DEFAULT_BASE.into());
        Self::with_base(&base, api_key, username, password)
    }

    pub fn with_base(base: &str, api_key: &str, username: &str, password: &str) -> Result<Self> {
        if api_key.trim().is_empty() || username.trim().is_empty() || password.is_empty() {
            return Err(OsError::NotConfigured);
        }
        let http = Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .user_agent(USER_AGENT)
            .build()?;
        Ok(Self {
            http,
            base: base.into(),
            api_key: api_key.trim().into(),
            username: username.trim().into(),
            password: password.into(),
        })
    }

    fn req(&self, method: reqwest::Method, base: &str, path: &str) -> RequestBuilder {
        self.http
            .request(method, format!("{base}{path}"))
            .header("Api-Key", &self.api_key)
            .header("Accept", "application/json")
    }

    async fn check(resp: reqwest::Response) -> Result<reqwest::Response> {
        match resp.status() {
            s if s.is_success() => Ok(resp),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(OsError::Unauthorized),
            StatusCode::NOT_ACCEPTABLE | StatusCode::TOO_MANY_REQUESTS => {
                let body = resp.text().await.unwrap_or_default();
                Err(OsError::Quota(if body.is_empty() { String::new() } else { format!(": {body}") }))
            }
            s => Err(OsError::Status(s.as_u16(), resp.text().await.unwrap_or_default())),
        }
    }

    /// Returns (token, base url to use for downloads).
    pub async fn login(&self) -> Result<(String, String)> {
        let resp = self
            .req(reqwest::Method::POST, &self.base, "login")
            .json(&serde_json::json!({ "username": self.username, "password": self.password }))
            .send()
            .await?;
        let l: LoginResp = Self::check(resp).await?.json().await?;
        // Accounts can be pinned to another host (e.g. VIP); keep our base in tests.
        let base = match l.base_url {
            Some(h) if !h.is_empty() && self.base == DEFAULT_BASE => format!("https://{h}/api/v1/"),
            _ => self.base.clone(),
        };
        Ok((l.token, base))
    }

    /// `episode` = (season, episode) when `tmdb_id` is a TV show.
    pub async fn search(
        &self,
        tmdb_id: i64,
        episode: Option<(i32, i32)>,
        language: &str,
        moviehash: Option<&str>,
        release: &str,
    ) -> Result<Vec<Candidate>> {
        let mut q: Vec<(&str, String)> = match episode {
            Some((s, e)) => vec![
                ("parent_tmdb_id", tmdb_id.to_string()),
                ("season_number", s.to_string()),
                ("episode_number", e.to_string()),
            ],
            None => vec![("tmdb_id", tmdb_id.to_string())],
        };
        q.push(("languages", language.to_string()));
        if let Some(h) = moviehash {
            q.push(("moviehash", h.to_string()));
        }
        let resp = self.req(reqwest::Method::GET, &self.base, "subtitles").query(&q).send().await?;
        let r: SearchResp = Self::check(resp).await?.json().await?;
        Ok(rank(r.data, release))
    }

    /// Search, pick the best, download it next to the video as
    /// "<video name>.<lang>.srt".
    /// `skip`: subtitles already tried (file ids); the best one not in it is
    /// taken, or the best overall once all were tried.
    pub async fn fetch(
        &self,
        tmdb_id: i64,
        episode: Option<(i32, i32)>,
        language: &str,
        video: &Path,
        release: &str,
        skip: &[i64],
    ) -> Result<Fetched> {
        let hash = movie_hash(video).ok();
        let cands = self.search(tmdb_id, episode, language, hash.as_deref(), release).await?;
        let pos = cands.iter().position(|c| !skip.contains(&c.file_id)).unwrap_or(0);
        let best = cands.get(pos).ok_or_else(|| OsError::NoneFound(language.to_string()))?;
        let (token, base) = self.login().await?;
        let resp = self
            .req(reqwest::Method::POST, &base, "download")
            .bearer_auth(&token)
            .json(&serde_json::json!({ "file_id": best.file_id }))
            .send()
            .await?;
        let d: DownloadResp = Self::check(resp).await?.json().await?;
        let link = d.link.ok_or_else(|| {
            OsError::Quota(format!(
                "{}{}",
                d.message.map(|m| format!(": {m}")).unwrap_or_default(),
                d.reset_time.map(|t| format!(" (resets in {t})")).unwrap_or_default()
            ))
        })?;
        let bytes = self.http.get(&link).send().await?.error_for_status()?.bytes().await?;
        let out = subtitle_path(video, language);
        std::fs::write(&out, &bytes)?;
        Ok(Fetched {
            path: out.to_string_lossy().into_owned(),
            release: best.release.clone(),
            hash_match: best.hash_match,
            remaining: d.remaining,
            file_id: best.file_id,
            rank: pos + 1,
            total: cands.len(),
        })
    }
}

/// "Movie.mkv" or "Movie.mkv.!qB" -> "Movie.it.srt" in the same folder, so
/// VLC also finds it by itself.
pub fn subtitle_path(video: &Path, language: &str) -> std::path::PathBuf {
    let name = video.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let name = name.strip_suffix(".!qB").unwrap_or(&name);
    let stem = Path::new(name).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.to_string());
    video.with_file_name(format!("{stem}.{language}.srt"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{body_json, header, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn hash_matches_reference_algorithm() {
        // 131072 bytes of value i%256 -> known sum computed independently below
        let dir = std::env::temp_dir().join(format!("qbl-os-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("v.mkv");
        let data: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&p, &data).unwrap();
        let mut expect = data.len() as u64;
        for chunk in [&data[..65536], &data[data.len() - 65536..]] {
            for c in chunk.chunks_exact(8) {
                expect = expect.wrapping_add(u64::from_le_bytes(c.try_into().unwrap()));
            }
        }
        assert_eq!(movie_hash(&p).unwrap(), format!("{expect:016x}"));
        std::fs::write(&p, b"tiny").unwrap();
        assert!(movie_hash(&p).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn subtitle_names() {
        assert_eq!(subtitle_path(Path::new("/m/Dune.mkv"), "it"), Path::new("/m/Dune.it.srt"));
        assert_eq!(subtitle_path(Path::new("/m/Dune.mkv.!qB"), "en"), Path::new("/m/Dune.en.srt"));
    }

    #[test]
    fn ranking_prefers_hash_then_release_then_humans() {
        let item = |id, rel: &str, hash, mt, dl| SubItem {
            attributes: SubAttrs {
                language: "it".into(),
                download_count: dl,
                release: rel.into(),
                moviehash_match: hash,
                machine_translated: mt,
                ai_translated: false,
                hearing_impaired: false,
                files: vec![SubFile { file_id: id }],
            },
        };
        let rel = "Dune.Part.Two.2024.1080p.WEB-DL.x265-GRP";
        let r = rank(
            vec![
                item(1, "Dune Part Two 2024 720p BluRay", false, false, 50_000),
                item(2, "Dune.Part.Two.2024.1080p.WEB-DL.x265-GRP", false, false, 100),
                item(3, "whatever", true, false, 10),
                item(4, "Dune.Part.Two.2024.1080p.WEB-DL.x265-GRP", false, true, 100_000),
            ],
            rel,
        );
        assert_eq!(r.iter().map(|c| c.file_id).collect::<Vec<_>>(), vec![3, 2, 1, 4]);
    }

    #[tokio::test]
    async fn full_fetch_flow() {
        let server = MockServer::start().await;
        let base = format!("{}/api/v1/", server.uri());
        Mock::given(method("GET"))
            .and(path("/api/v1/subtitles"))
            .and(header("Api-Key", "KEY"))
            .and(query_param("tmdb_id", "693134"))
            .and(query_param("languages", "it"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"data":[{"attributes":{"language":"it","download_count":10,"release":"Dune.Part.Two.2024.1080p.WEB-DL","files":[{"file_id":77}]}}]}"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/login"))
            .and(body_json(serde_json::json!({"username":"u","password":"p"})))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"token":"TOK","base_url":"api.opensubtitles.com"}"#))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/download"))
            .and(header("authorization", "Bearer TOK"))
            .and(body_json(serde_json::json!({"file_id":77})))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_string(format!(r#"{{"link":"{}/file.srt","remaining":19}}"#, server.uri())),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/file.srt"))
            .respond_with(ResponseTemplate::new(200).set_body_string("1\n00:00:01,000 --> 00:00:02,000\nCiao\n"))
            .mount(&server)
            .await;

        let dir = std::env::temp_dir().join(format!("qbl-osf-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let video = dir.join("Dune.mkv.!qB");
        std::fs::write(&video, vec![0u8; 200_000]).unwrap();
        let os = OpenSubs::with_base(&base, "KEY", "u", "p").unwrap();
        let f = os.fetch(693134, None, "it", &video, "Dune.Part.Two.2024.1080p.WEB-DL.x265", &[]).await.unwrap();
        assert!(f.path.ends_with("Dune.it.srt"));
        assert_eq!(f.remaining, Some(19));
        assert!(std::fs::read_to_string(&f.path).unwrap().contains("Ciao"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn next_subtitle_skips_tried_ones() {
        let server = MockServer::start().await;
        let base = format!("{}/api/v1/", server.uri());
        Mock::given(method("GET"))
            .and(path("/api/v1/subtitles"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"data":[{"attributes":{"language":"it","download_count":50,"release":"Dune.Part.Two.2024.1080p.WEB-DL","files":[{"file_id":1}]}},{"attributes":{"language":"it","download_count":5,"release":"Dune.Part.Two.2024.720p","files":[{"file_id":2}]}}]}"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/login"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"token":"TOK"}"#))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/download"))
            .and(body_json(serde_json::json!({"file_id":2})))
            .respond_with(ResponseTemplate::new(200).set_body_string(format!(r#"{{"link":"{}/two.srt"}}"#, server.uri())))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/two.srt"))
            .respond_with(ResponseTemplate::new(200).set_body_string("second"))
            .mount(&server)
            .await;
        let dir = std::env::temp_dir().join(format!("qbl-osn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let video = dir.join("Dune.mkv");
        std::fs::write(&video, vec![0u8; 200_000]).unwrap();
        let os = OpenSubs::with_base(&base, "KEY", "u", "p").unwrap();
        let f = os.fetch(693134, None, "it", &video, "Dune.Part.Two.2024.1080p.WEB-DL", &[1]).await.unwrap();
        assert_eq!((f.file_id, f.rank, f.total), (2, 2, 2));
        assert_eq!(std::fs::read_to_string(&f.path).unwrap(), "second");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn quota_and_none_found() {
        let server = MockServer::start().await;
        let base = format!("{}/api/v1/", server.uri());
        Mock::given(method("GET"))
            .and(path("/api/v1/subtitles"))
            .and(query_param("languages", "ko"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"data":[]}"#))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/v1/login"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        let os = OpenSubs::with_base(&base, "KEY", "u", "p").unwrap();
        let dir = std::env::temp_dir();
        assert!(matches!(os.fetch(1, None, "ko", &dir.join("nope.mkv"), "x", &[]).await, Err(OsError::NoneFound(_))));
        assert!(matches!(os.login().await, Err(OsError::Unauthorized)));
        assert!(matches!(OpenSubs::with_base(&base, "", "u", "p"), Err(OsError::NotConfigured)));
    }
}
