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
    /// Other known titles (other countries/languages), used to match release names.
    pub alt_titles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MovieHit {
    pub id: i64,
    pub title: String,
    pub original_title: String,
    pub year: Option<i32>,
    pub poster_url: Option<String>,
    pub overview: String,
    pub popularity: f64,
    pub vote_count: i64,
}

#[derive(Deserialize)]
struct MovieSearchPage {
    results: Vec<MovieSearchHit>,
}

#[derive(Deserialize)]
struct MovieSearchHit {
    id: i64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    original_title: String,
    release_date: Option<String>,
    poster_path: Option<String>,
    #[serde(default)]
    overview: String,
    #[serde(default)]
    popularity: f64,
    #[serde(default)]
    vote_count: i64,
}

#[derive(Deserialize, Default)]
struct AltTitle {
    title: String,
}

#[derive(Deserialize, Default)]
struct AltTitles {
    // movies use "titles", tv uses "results"
    #[serde(default)]
    titles: Vec<AltTitle>,
    #[serde(default)]
    results: Vec<AltTitle>,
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
    #[serde(default)]
    alternative_titles: AltTitles,
}

fn hits(page: MovieSearchPage, n: usize) -> Vec<MovieHit> {
    page.results
        .into_iter()
        .take(n)
        .map(|h| MovieHit {
            id: h.id,
            year: h.release_date.as_deref().and_then(|d| d.get(0..4)).and_then(|y| y.parse().ok()),
            title: h.title,
            original_title: h.original_title,
            poster_url: h.poster_path.map(|p| format!("https://image.tmdb.org/t/p/w342{p}")),
            overview: h.overview,
            popularity: h.popularity,
            vote_count: h.vote_count,
        })
        .collect()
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

    /// Movie candidates for what the user typed, most relevant first.
    pub async fn search_movies(&self, query: &str, year: Option<i32>) -> Result<Vec<MovieHit>> {
        let mut rb = self
            .get("search/movie")
            .query(&[("query", query), ("language", &self.language), ("include_adult", "false")]);
        if let Some(y) = year {
            rb = rb.query(&[("year", y.to_string())]);
        }
        let page: MovieSearchPage = self.json(rb).await?;
        Ok(hits(page, 10))
    }

    /// Movies already out digitally or on disc (TMDB release types 4 and 5)
    /// in `region`, between the given dates (YYYY-MM-DD), most popular first.
    pub async fn discover_released(&self, region: &str, from: Option<&str>, to: &str, min_votes: u32) -> Result<Vec<MovieHit>> {
        let mut rb = self.get("discover/movie").query(&[
            ("language", self.language.as_str()),
            ("region", region),
            ("with_release_type", "4|5"),
            ("release_date.lte", to),
            ("sort_by", "popularity.desc"),
            ("include_adult", "false"),
            ("vote_count.gte", &min_votes.to_string()),
        ]);
        if let Some(f) = from {
            rb = rb.query(&[("release_date.gte", f)]);
        }
        let page: MovieSearchPage = self.json(rb).await?;
        Ok(hits(page, 20))
    }

    pub async fn movie(&self, id: i64) -> Result<TmdbItem> {
        self.details("movie", id).await
    }

    async fn details(&self, kind: &str, id: i64) -> Result<TmdbItem> {
        let lang_short = self.language.split('-').next().unwrap_or("en").to_string();
        let videos_langs = format!("{lang_short},en,null");
        let rb = self.get(&format!("{kind}/{id}")).query(&[
            ("language", self.language.as_str()),
            ("append_to_response", "videos,external_ids,alternative_titles"),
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
            alt_titles: d
                .alternative_titles
                .titles
                .into_iter()
                .chain(d.alternative_titles.results)
                .map(|t| t.title)
                .collect(),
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

    #[tokio::test]
    async fn search_movies_and_alt_titles() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .and(query_param("query", "dune"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"results":[{"id":693134,"title":"Dune - Parte due","original_title":"Dune: Part Two","release_date":"2024-02-27","poster_path":"/p.jpg","popularity":300,"vote_count":6000},
                               {"id":438631,"title":"Dune","original_title":"Dune","release_date":"","popularity":100}]}"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/693134"))
            .and(query_param("append_to_response", "videos,external_ids,alternative_titles"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"id":693134,"title":"Dune - Parte due","overview":"o","alternative_titles":{"titles":[{"iso_3166_1":"IT","title":"Dune: Parte Due"},{"iso_3166_1":"US","title":"Dune 2"}]}}"#,
            ))
            .mount(&server)
            .await;
        let c = client(&server, "k");
        let hits = c.search_movies("dune", None).await.unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].year, Some(2024));
        assert_eq!(hits[1].year, None);
        let m = c.movie(693134).await.unwrap();
        assert_eq!(m.alt_titles, vec!["Dune: Parte Due", "Dune 2"]);
    }

    #[tokio::test]
    async fn discover_filters_release_types() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/discover/movie"))
            .and(query_param("with_release_type", "4|5"))
            .and(query_param("region", "IT"))
            .and(query_param("release_date.lte", "2026-12-08"))
            .and(query_param("release_date.gte", "2026-09-08"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"results":[{"id":1,"title":"A","release_date":"2026-10-01","poster_path":"/a.jpg"}]}"#,
            ))
            .mount(&server)
            .await;
        let r = client(&server, "k").discover_released("IT", Some("2026-09-08"), "2026-12-08", 0).await.unwrap();
        assert_eq!(r[0].title, "A");
    }

    #[test]
    fn empty_key_rejected() {
        assert!(matches!(Tmdb::new("  ", "it-IT"), Err(TmdbError::NoKey)));
    }

    #[tokio::test]
    async fn movie_details_v3_key_trailer_and_poster() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/movie/693134"))
            .and(query_param("api_key", "abc123"))
            .and(query_param("language", "it-IT"))
            .respond_with(ResponseTemplate::new(200).set_body_string(DUNE_DETAILS))
            .mount(&server)
            .await;
        let item = client(&server, "abc123").movie(693134).await.unwrap();
        assert_eq!(item.title, "Dune - Parte due");
        assert_eq!(item.year, Some(2024));
        assert_eq!(item.runtime, Some(167));
        assert_eq!(item.trailer_key.as_deref(), Some("it_trailer"));
        assert_eq!(item.poster_url.as_deref(), Some("https://image.tmdb.org/t/p/w342/p.jpg"));
        assert_eq!(item.genres, vec!["Fantascienza"]);
        assert_eq!(item.imdb_id.as_deref(), Some("tt15239678"));
        assert_eq!(item.tmdb_url, "https://www.themoviedb.org/movie/693134");
    }

    #[tokio::test]
    async fn bearer_token_and_overview_fallback() {
        let server = MockServer::start().await;
        let token = "eyJ".to_string() + &"x".repeat(100);
        Mock::given(method("GET"))
            .and(path("/3/movie/5"))
            .and(query_param("language", "it-IT"))
            .and(header("authorization", format!("Bearer {token}").as_str()))
            .and(query_param_is_missing("api_key"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"id":5,"title":"X","overview":""}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/5"))
            .and(query_param("language", "en-US"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"id":5,"overview":"English plot"}"#))
            .mount(&server)
            .await;
        let item = client(&server, &token).movie(5).await.unwrap();
        assert_eq!(item.overview, "English plot");
        assert_eq!(item.trailer_key, None);
    }

    #[tokio::test]
    async fn bad_key_and_rate_limit() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/configuration"))
            .respond_with(ResponseTemplate::new(401))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .respond_with(ResponseTemplate::new(429))
            .mount(&server)
            .await;
        let c = client(&server, "k");
        assert!(matches!(c.check().await, Err(TmdbError::BadKey)));
        assert!(matches!(c.search_movies("x", None).await, Err(TmdbError::RateLimited)));
    }
}
