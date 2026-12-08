//! TMDB lookup: match a parsed release title to a movie or show and fetch
//! poster, plot, rating, genres and the YouTube trailer.
//! API docs: https://developer.themoviedb.org/reference

use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};

const DEFAULT_BASE: &str = "https://api.themoviedb.org/3/";

#[derive(Debug, thiserror::Error)]
pub enum TmdbError {
    #[error("No TMDB API key set (Settings)")]
    NoKey,
    #[error("TMDB rejected the API key")]
    BadKey,
    #[error("TMDB rate limit hit, try again in a few seconds")]
    RateLimited,
    #[error("TMDB error: HTTP {0}")]
    Status(u16),
    #[error("TMDB request failed: {0}")]
    Http(#[from] reqwest::Error),
}

pub type Result<T> = std::result::Result<T, TmdbError>;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TmdbItem {
    pub id: i64,
    /// "movie" or "tv"
    pub media_type: String,
    pub title: String,
    pub original_title: String,
    pub year: Option<i32>,
    pub overview: String,
    /// Full https URL (w342) or None
    pub poster_url: Option<String>,
    pub backdrop_url: Option<String>,
    pub vote_average: f64,
    pub vote_count: i64,
    pub genres: Vec<String>,
    /// Minutes (movies; episode runtime for TV)
    pub runtime: Option<i64>,
    /// YouTube video key; watch URL is https://www.youtube.com/watch?v=KEY
    pub trailer_key: Option<String>,
    pub imdb_id: Option<String>,
    pub tmdb_url: String,
}

#[derive(Deserialize)]
struct SearchPage {
    results: Vec<SearchHit>,
}

#[derive(Deserialize)]
struct SearchHit {
    id: i64,
    #[serde(default)]
    popularity: f64,
}

#[derive(Deserialize, Default)]
struct Genre {
    name: String,
}

#[derive(Deserialize, Default)]
struct Video {
    key: String,
    site: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    official: bool,
    #[serde(default)]
    iso_639_1: Option<String>,
}

#[derive(Deserialize, Default)]
struct Videos {
    #[serde(default)]
    results: Vec<Video>,
}

#[derive(Deserialize, Default)]
struct ExternalIds {
    imdb_id: Option<String>,
}

#[derive(Deserialize)]
struct Details {
    id: i64,
    // movie
    title: Option<String>,
    original_title: Option<String>,
    release_date: Option<String>,
    runtime: Option<i64>,
    imdb_id: Option<String>,
    // tv
    name: Option<String>,
    original_name: Option<String>,
    first_air_date: Option<String>,
    #[serde(default)]
    episode_run_time: Vec<i64>,
    // both
    #[serde(default)]
    overview: String,
    poster_path: Option<String>,
    backdrop_path: Option<String>,
    #[serde(default)]
    vote_average: f64,
    #[serde(default)]
    vote_count: i64,
    #[serde(default)]
    genres: Vec<Genre>,
    #[serde(default)]
    videos: Videos,
    #[serde(default)]
    external_ids: ExternalIds,
}

#[derive(Clone)]
pub struct Tmdb {
    http: Client,
    base: String,
    key: String,
    language: String,
}

impl Tmdb {
    pub fn new(key: &str, language: &str) -> Result<Self> {
        // Override only for local testing against a mock server.
        let base = std::env::var("QBL_TMDB_BASE").unwrap_or_else(|_| DEFAULT_BASE.into());
        Self::with_base(&base, key, language)
    }

    pub fn with_base(base: &str, key: &str, language: &str) -> Result<Self> {
        let key = key.trim();
        if key.is_empty() {
            return Err(TmdbError::NoKey);
        }
        let http = Client::builder().timeout(std::time::Duration::from_secs(15)).build()?;
        let language = if language.trim().is_empty() { "en-US" } else { language.trim() };
        Ok(Self { http, base: base.into(), key: key.into(), language: language.into() })
    }

    /// v3 API keys are 32 hex chars and go in the query; v4 read tokens are
    /// JWTs and go in the Authorization header. Accept either.
    fn get(&self, path: &str) -> RequestBuilder {
        let rb = self.http.get(format!("{}{}", self.base, path));
        if self.key.len() > 40 {
            rb.bearer_auth(&self.key)
        } else {
            rb.query(&[("api_key", self.key.as_str())])
        }
    }

    async fn json<T: for<'de> Deserialize<'de>>(&self, rb: RequestBuilder) -> Result<T> {
        let resp = rb.send().await?;
        match resp.status() {
            s if s.is_success() => Ok(resp.json().await?),
            StatusCode::UNAUTHORIZED => Err(TmdbError::BadKey),
            StatusCode::TOO_MANY_REQUESTS => Err(TmdbError::RateLimited),
            s => Err(TmdbError::Status(s.as_u16())),
        }
    }

    /// Cheap call to validate the key.
    pub async fn check(&self) -> Result<()> {
        let _: serde_json::Value = self.json(self.get("configuration")).await?;
        Ok(())
    }

    /// Find the best match for a title. `year` narrows movie searches and
    /// is retried without if nothing matches (release years are often off by one).
    pub async fn lookup(&self, title: &str, year: Option<i32>, is_tv: bool) -> Result<Option<TmdbItem>> {
        let kind = if is_tv { "tv" } else { "movie" };
        let mut id = self.search(kind, title, year).await?;
        if id.is_none() && year.is_some() {
            id = self.search(kind, title, None).await?;
        }
        // Movie names sometimes turn out to be shows and vice versa.
        let (kind, id) = match id {
            Some(id) => (kind, Some(id)),
            None => {
                let other = if is_tv { "movie" } else { "tv" };
                (other, self.search(other, title, year).await?)
            }
        };
        match id {
            Some(id) => self.details(kind, id).await.map(Some),
            None => Ok(None),
        }
    }

    async fn search(&self, kind: &str, title: &str, year: Option<i32>) -> Result<Option<i64>> {
        let mut rb = self
            .get(&format!("search/{kind}"))
            .query(&[("query", title), ("language", &self.language), ("include_adult", "false")]);
        if let Some(y) = year {
            let param = if kind == "tv" { "first_air_date_year" } else { "year" };
            rb = rb.query(&[(param, y.to_string())]);
        }
        let page: SearchPage = self.json(rb).await?;
        // TMDB's ordering is relevance; take the first hit, but prefer a much
        // more popular one in the top 3 (avoids obscure same-name entries).
        let top: Vec<&SearchHit> = page.results.iter().take(3).collect();
        let best = top.iter().copied().fold(None::<&SearchHit>, |acc, h| match acc {
            None => Some(h),
            Some(a) if h.popularity > a.popularity * 5.0 => Some(h),
            a => a,
        });
        Ok(best.map(|h| h.id))
    }

    async fn details(&self, kind: &str, id: i64) -> Result<TmdbItem> {
        let lang_short = self.language.split('-').next().unwrap_or("en").to_string();
        let videos_langs = format!("{lang_short},en,null");
        let rb = self.get(&format!("{kind}/{id}")).query(&[
            ("language", self.language.as_str()),
            ("append_to_response", "videos,external_ids"),
            ("include_video_language", videos_langs.as_str()),
        ]);
        let mut d: Details = self.json(rb).await?;

        // No plot in the chosen language: fall back to English.
        if d.overview.trim().is_empty() && lang_short != "en" {
            let en: Details = self
                .json(self.get(&format!("{kind}/{id}")).query(&[("language", "en-US")]))
                .await?;
            d.overview = en.overview;
        }

        let trailer_key = pick_trailer(&d.videos.results, &lang_short);
        let is_tv = kind == "tv";
        let date = if is_tv { d.first_air_date.as_deref() } else { d.release_date.as_deref() };
        let year = date.and_then(|s| s.get(0..4)).and_then(|y| y.parse().ok());
        let title = if is_tv { d.name.clone() } else { d.title.clone() }.unwrap_or_default();
        let original_title =
            if is_tv { d.original_name.clone() } else { d.original_title.clone() }.unwrap_or_default();
        Ok(TmdbItem {
            id: d.id,
            media_type: kind.into(),
            title,
            original_title,
            year,
            overview: d.overview,
            poster_url: d.poster_path.map(|p| format!("https://image.tmdb.org/t/p/w342{p}")),
            backdrop_url: d.backdrop_path.map(|p| format!("https://image.tmdb.org/t/p/w780{p}")),
            vote_average: d.vote_average,
            vote_count: d.vote_count,
            genres: d.genres.into_iter().map(|g| g.name).collect(),
            runtime: if is_tv { d.episode_run_time.first().copied() } else { d.runtime },
            trailer_key,
            imdb_id: d.imdb_id.or(d.external_ids.imdb_id),
            tmdb_url: format!("https://www.themoviedb.org/{kind}/{id}"),
        })
    }
}

/// Prefer: YouTube, Trailer, user's language, official. Then teasers.
fn pick_trailer(videos: &[Video], lang: &str) -> Option<String> {
    videos
        .iter()
        .filter(|v| v.site == "YouTube" && (v.kind == "Trailer" || v.kind == "Teaser"))
        .max_by_key(|v| {
            (
                v.kind == "Trailer",
                v.iso_639_1.as_deref() == Some(lang),
                v.official,
            )
        })
        .map(|v| v.key.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{header, method, path, query_param, query_param_is_missing};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client(server: &MockServer, key: &str) -> Tmdb {
        Tmdb::with_base(&format!("{}/3/", server.uri()), key, "it-IT").unwrap()
    }

    const DUNE_DETAILS: &str = r#"{
        "id": 693134, "title": "Dune - Parte due", "original_title": "Dune: Part Two",
        "release_date": "2024-02-27", "runtime": 167, "imdb_id": "tt15239678",
        "overview": "Paul Atreides si unisce ai Fremen.", "poster_path": "/p.jpg", "backdrop_path": "/b.jpg",
        "vote_average": 8.1, "vote_count": 6000, "genres": [{"id":1,"name":"Fantascienza"}],
        "videos": {"results": [
            {"key":"teaser","site":"YouTube","type":"Teaser","official":true,"iso_639_1":"it"},
            {"key":"en_trailer","site":"YouTube","type":"Trailer","official":true,"iso_639_1":"en"},
            {"key":"it_trailer","site":"YouTube","type":"Trailer","official":true,"iso_639_1":"it"},
            {"key":"vimeo","site":"Vimeo","type":"Trailer","official":true,"iso_639_1":"it"}
        ]},
        "external_ids": {"imdb_id": "tt15239678"}
    }"#;

    #[test]
    fn empty_key_rejected() {
        assert!(matches!(Tmdb::new("  ", "it-IT"), Err(TmdbError::NoKey)));
    }

    #[tokio::test]
    async fn movie_lookup_with_v3_key() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .and(query_param("api_key", "abc123"))
            .and(query_param("query", "Dune Part Two"))
            .and(query_param("year", "2024"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"results":[{"id":693134,"popularity":300.0},{"id":1,"popularity":1.0}]}"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/693134"))
            .and(query_param("language", "it-IT"))
            .respond_with(ResponseTemplate::new(200).set_body_string(DUNE_DETAILS))
            .mount(&server)
            .await;
        let item = client(&server, "abc123").lookup("Dune Part Two", Some(2024), false).await.unwrap().unwrap();
        assert_eq!(item.title, "Dune - Parte due");
        assert_eq!(item.year, Some(2024));
        assert_eq!(item.runtime, Some(167));
        assert_eq!(item.trailer_key.as_deref(), Some("it_trailer"));
        assert_eq!(item.poster_url.as_deref(), Some("https://image.tmdb.org/t/p/w342/p.jpg"));
        assert_eq!(item.genres, vec!["Fantascienza"]);
        assert_eq!(item.tmdb_url, "https://www.themoviedb.org/movie/693134");
    }

    #[tokio::test]
    async fn bearer_token_and_year_retry_and_overview_fallback() {
        let server = MockServer::start().await;
        let token = "eyJ".to_string() + &"x".repeat(100);
        // With year: nothing. Without year: hit.
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .and(query_param("year", "2023"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[]}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .and(query_param_is_missing("year"))
            .and(header("authorization", format!("Bearer {token}").as_str()))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[{"id":5,"popularity":1.0}]}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/5"))
            .and(query_param("language", "it-IT"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"id":5,"title":"X","original_title":"X","overview":"","videos":{"results":[]}}"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/5"))
            .and(query_param("language", "en-US"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"id":5,"overview":"English plot"}"#))
            .mount(&server)
            .await;
        let item = client(&server, &token).lookup("X", Some(2023), false).await.unwrap().unwrap();
        assert_eq!(item.overview, "English plot");
        assert_eq!(item.trailer_key, None);
    }

    #[tokio::test]
    async fn tv_lookup_falls_back_to_movie() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/search/tv"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[]}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[{"id":7}]}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/7"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"id":7,"title":"M","overview":"o"}"#))
            .mount(&server)
            .await;
        let item = client(&server, "k").lookup("M", None, true).await.unwrap().unwrap();
        assert_eq!(item.media_type, "movie");
    }

    #[tokio::test]
    async fn tv_details() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/search/tv"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[{"id":9,"popularity":2}]}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/tv/9"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"id":9,"name":"The Bear","original_name":"The Bear","first_air_date":"2022-06-23","episode_run_time":[30],"overview":"o","external_ids":{"imdb_id":"tt14452776"}}"#,
            ))
            .mount(&server)
            .await;
        let item = client(&server, "k").lookup("The Bear", None, true).await.unwrap().unwrap();
        assert_eq!((item.title.as_str(), item.year, item.runtime), ("The Bear", Some(2022), Some(30)));
        assert_eq!(item.imdb_id.as_deref(), Some("tt14452776"));
        assert_eq!(item.tmdb_url, "https://www.themoviedb.org/tv/9");
    }

    #[tokio::test]
    async fn no_match_and_bad_key() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/configuration"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path_regex_search())
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[]}"#))
            .mount(&server)
            .await;
        let c = client(&server, "k");
        assert!(matches!(c.check().await, Err(TmdbError::BadKey)));
        assert_eq!(c.lookup("nothing", Some(2000), false).await.unwrap(), None);
    }

    fn path_regex_search() -> wiremock::matchers::PathRegexMatcher {
        wiremock::matchers::path_regex(r"^/3/search/")
    }
}
