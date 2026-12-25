//! TMDB lookup: match a parsed release title to a movie or show and fetch
//! poster, plot, rating, genres and the YouTube trailer.
//! API docs: https://developer.themoviedb.org/reference

use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use tokio::sync::Semaphore;

/// One HTTP client for the whole app, so TLS connections to TMDB are reused
/// across commands instead of a new handshake per call.
fn shared_http() -> Client {
    static HTTP: OnceLock<Client> = OnceLock::new();
    HTTP.get_or_init(|| {
        Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .pool_max_idle_per_host(16)
            .build()
            .expect("http client")
    })
    .clone()
}

/// At most this many TMDB requests in flight: the home page fires dozens at
/// once and TMDB answers bursts with 429.
const MAX_IN_FLIGHT: usize = 12;
fn limiter() -> &'static Semaphore {
    static S: OnceLock<Semaphore> = OnceLock::new();
    S.get_or_init(|| Semaphore::new(MAX_IN_FLIGHT))
}

/// 20 titles a page.
const FAMOUS_MOVIE_PAGES: u32 = 150;
const FAMOUS_TV_PAGES: u32 = 50;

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
    Http(reqwest::Error),
}

impl From<reqwest::Error> for TmdbError {
    /// Without the URL: it contains the API key, and errors end up on screen.
    fn from(e: reqwest::Error) -> Self {
        TmdbError::Http(e.without_url())
    }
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
    /// TMDB collection (film series) this movie belongs to
    pub collection_id: Option<i64>,
    pub collection_name: Option<String>,
    pub genre_refs: Vec<NamedRef>,
    pub keywords: Vec<NamedRef>,
    /// Age rating for the TMDB language's country (else US), e.g. "VM14", "PG-13"
    pub certification: Option<String>,
    pub cast: Vec<CastMember>,
    pub crew: Vec<CrewMember>,
    /// TMDB recommendations for this movie ("similar movies")
    pub similar: Vec<MovieHit>,
    /// TV only: seasons (specials, season 0, last)
    pub seasons: Vec<SeasonInfo>,
    /// TV only: the latest episode that has aired, and the next one scheduled
    pub last_aired: Option<AiredEpisode>,
    pub next_air: Option<AiredEpisode>,
    /// Movies only
    pub releases: Option<ReleaseInfo>,
}

/// Earliest release dates in any country (YYYY-MM-DD).
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    /// TMDB's main release date
    pub first: Option<String>,
    pub cinema: Option<String>,
    /// Digital, or shown on TV
    pub digital: Option<String>,
    pub physical: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiredEpisode {
    #[serde(alias = "season_number")]
    pub season: i32,
    #[serde(alias = "episode_number")]
    pub episode: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default, alias = "air_date")]
    pub air_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SeasonInfo {
    #[serde(alias = "season_number")]
    pub number: i32,
    #[serde(default)]
    pub name: String,
    #[serde(default, alias = "episode_count")]
    pub episode_count: i32,
    #[serde(default, alias = "air_date")]
    pub air_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Episode {
    pub season: i32,
    pub episode: i32,
    pub name: String,
    pub overview: String,
    pub air_date: Option<String>,
    pub runtime: Option<i64>,
    pub still_url: Option<String>,
}

#[derive(Deserialize)]
struct RawSeason {
    #[serde(default)]
    episodes: Vec<RawEpisode>,
}

#[derive(Deserialize)]
struct RawEpisode {
    #[serde(default)]
    season_number: i32,
    #[serde(default)]
    episode_number: i32,
    #[serde(default)]
    name: String,
    #[serde(default)]
    overview: String,
    air_date: Option<String>,
    runtime: Option<i64>,
    still_path: Option<String>,
}

#[derive(Deserialize, Default)]
struct ContentRatings {
    #[serde(default)]
    results: Vec<ContentRating>,
}

#[derive(Deserialize)]
struct ContentRating {
    #[serde(default)]
    iso_3166_1: String,
    #[serde(default)]
    rating: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct NamedRef {
    #[serde(default)]
    pub id: i64,
    #[serde(default, alias = "title")]
    pub name: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CastMember {
    pub id: i64,
    pub name: String,
    pub character: String,
    pub profile_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CrewMember {
    pub id: i64,
    pub name: String,
    pub job: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: i64,
    pub name: String,
    pub biography: String,
    pub profile_url: Option<String>,
    pub known_for: String,
    pub birthday: Option<String>,
    pub deathday: Option<String>,
    /// Movies, newest first; `role` is the character or the job(s)
    pub movies: Vec<PersonCredit>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonCredit {
    #[serde(flatten)]
    pub hit: MovieHit,
    pub role: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowsePage {
    pub results: Vec<MovieHit>,
    pub total_pages: i64,
}

/// What TMDB finds for a text, in its own order; the app ranks it.
#[derive(Debug, Clone, Serialize)]
pub struct SearchFound {
    pub titles: Vec<MovieHit>,
    pub people: Vec<PersonHit>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonHit {
    pub id: i64,
    pub name: String,
    pub profile_url: Option<String>,
    /// the movies and shows they're known for
    pub titles: Vec<MovieHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MovieHit {
    pub id: i64,
    /// "movie" (default) or "tv"
    pub media: String,
    pub title: String,
    pub original_title: String,
    pub year: Option<i32>,
    /// "2021-09-15"
    pub release_date: Option<String>,
    pub poster_url: Option<String>,
    pub overview: String,
    pub popularity: f64,
    pub vote_count: i64,
    pub vote_average: f64,
}

#[derive(Deserialize)]
struct MovieSearchPage {
    results: Vec<MovieSearchHit>,
}

#[derive(Deserialize)]
struct MovieSearchHit {
    id: i64,
    #[serde(default, alias = "name")]
    title: String,
    #[serde(default, alias = "original_name")]
    original_title: String,
    #[serde(alias = "first_air_date")]
    release_date: Option<String>,
    poster_path: Option<String>,
    #[serde(default)]
    overview: String,
    #[serde(default)]
    popularity: f64,
    #[serde(default)]
    vote_count: i64,
    #[serde(default)]
    vote_average: f64,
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
    #[serde(default)]
    id: i64,
    name: String,
}

#[derive(Deserialize, Default)]
struct Credits {
    #[serde(default)]
    cast: Vec<RawCast>,
    #[serde(default)]
    crew: Vec<RawCrew>,
}

#[derive(Deserialize)]
struct RawCast {
    id: i64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    character: String,
    profile_path: Option<String>,
}

#[derive(Deserialize)]
struct RawCrew {
    id: i64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    job: String,
}

#[derive(Deserialize, Default)]
struct Keywords {
    // movies: "keywords", tv: "results"
    #[serde(default, alias = "results")]
    keywords: Vec<NamedRef>,
}

#[derive(Deserialize, Default)]
struct Images {
    #[serde(default)]
    posters: Vec<Image>,
}

#[derive(Deserialize)]
struct Image {
    file_path: String,
    iso_639_1: Option<String>,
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
    last_episode_to_air: Option<AiredEpisode>,
    next_episode_to_air: Option<AiredEpisode>,
    belongs_to_collection: Option<CollectionRef>,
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
    #[serde(default)]
    original_language: String,
    #[serde(default)]
    credits: Credits,
    #[serde(default)]
    keywords: Keywords,
    #[serde(default)]
    images: Images,
    recommendations: Option<MovieSearchPage>,
    release_dates: Option<ReleaseDates>,
    // tv
    #[serde(default)]
    seasons: Vec<SeasonInfo>,
    #[serde(default)]
    content_ratings: ContentRatings,
}

#[derive(Deserialize)]
struct CollectionRef {
    id: i64,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct CollectionPage {
    #[serde(default)]
    name: String,
    #[serde(default)]
    parts: Vec<MovieSearchHit>,
}

/// The parts of a movie the taste profile uses, plus its series.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FilmFacts {
    pub collection: Option<i64>,
    pub year: Option<i32>,
    pub genre_refs: Vec<NamedRef>,
    pub keywords: Vec<NamedRef>,
    /// directors only
    pub crew: Vec<CrewMember>,
    /// top 5
    pub cast: Vec<NamedRef>,
}

/// A film series: its name and parts ordered by release date (undated last).
#[derive(Debug, Clone)]
pub struct Collection {
    pub name: String,
    pub parts: Vec<(MovieHit, Option<String>)>,
}

#[derive(Deserialize)]
struct ReleaseDates {
    #[serde(default)]
    results: Vec<CountryReleases>,
}

#[derive(Deserialize)]
struct CountryReleases {
    #[serde(default)]
    iso_3166_1: String,
    #[serde(default)]
    release_dates: Vec<ReleaseDate>,
}

#[derive(Deserialize)]
struct ReleaseDate {
    #[serde(rename = "type")]
    kind: u8,
    #[serde(default)]
    release_date: String,
    #[serde(default)]
    certification: String,
}

fn release_info(first: Option<&str>, r: Option<&ReleaseDates>) -> ReleaseInfo {
    let day = |s: &str| s.get(0..10).map(String::from);
    let earliest = |kinds: &[u8]| {
        r.iter()
            .flat_map(|r| &r.results)
            .flat_map(|c| &c.release_dates)
            .filter(|d| kinds.contains(&d.kind))
            .filter_map(|d| day(&d.release_date))
            .min()
    };
    ReleaseInfo { first: first.and_then(day), cinema: earliest(&[2, 3]), digital: earliest(&[4, 6]), physical: earliest(&[5]) }
}

fn certification(r: &ReleaseDates, country: &str) -> Option<String> {
    let pick = |c: &str| {
        r.results
            .iter()
            .filter(|x| x.iso_3166_1 == c)
            .flat_map(|x| &x.release_dates)
            .map(|d| d.certification.trim())
            .find(|s| !s.is_empty())
            .map(String::from)
    };
    pick(country).or_else(|| pick("US"))
}

const CREW_JOBS: [&str; 6] = ["Director", "Screenplay", "Writer", "Novel", "Original Music Composer", "Director of Photography"];

#[derive(Deserialize)]
struct RawPerson {
    id: i64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    biography: String,
    profile_path: Option<String>,
    #[serde(default)]
    known_for_department: String,
    birthday: Option<String>,
    deathday: Option<String>,
    #[serde(default)]
    movie_credits: RawPersonCredits,
}

#[derive(Deserialize, Default)]
struct RawPersonCredits {
    #[serde(default)]
    cast: Vec<PersonMovie>,
    #[serde(default)]
    crew: Vec<PersonMovie>,
}

#[derive(Deserialize)]
struct PersonMovie {
    #[serde(flatten)]
    hit: MovieSearchHit,
    #[serde(default)]
    character: String,
    #[serde(default)]
    job: String,
}

#[derive(Deserialize)]
struct GenreList {
    #[serde(default)]
    genres: Vec<NamedRef>,
}

#[derive(Deserialize)]
struct PersonPage {
    #[serde(default)]
    results: Vec<PersonSearchHit>,
}

#[derive(Deserialize)]
struct PersonSearchHit {
    id: i64,
    #[serde(default)]
    name: String,
    profile_path: Option<String>,
    #[serde(default)]
    known_for: Vec<KnownFor>,
}

#[derive(Deserialize)]
struct KnownFor {
    #[serde(flatten)]
    hit: MovieSearchHit,
    #[serde(default)]
    media_type: String,
}

#[derive(Deserialize)]
struct PagedHits {
    #[serde(default)]
    results: Vec<MovieSearchHit>,
    #[serde(default)]
    total_pages: i64,
}

/// One seed of the recommender: a movie the user watched/kept/liked
/// (positive weight) or rejected (negative weight).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seed {
    pub id: i64,
    pub title: String,
    pub weight: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendation {
    #[serde(flatten)]
    pub hit: MovieHit,
    pub score: f64,
    /// title of the seed that contributed most
    pub because: String,
}

/// The strongest liked seeds first, then the strongest dislikes.
pub fn order_seeds(seeds: Vec<Seed>, liked: usize, disliked: usize) -> Vec<Seed> {
    let (mut pos, mut neg): (Vec<Seed>, Vec<Seed>) = seeds.into_iter().partition(|s| s.weight > 0.0);
    pos.sort_by(|a, b| b.weight.total_cmp(&a.weight));
    neg.sort_by(|a, b| a.weight.total_cmp(&b.weight));
    pos.truncate(liked);
    neg.truncate(disliked);
    pos.extend(neg);
    pos
}

/// Merges per-seed recommendation lists. A movie earns `weight * (1 - rank/25)`
/// from every seed that recommends it, so movies recommended by several
/// recent favourites rise to the top; negative seeds push theirs down.
pub fn aggregate(lists: &[(Seed, Vec<MovieHit>)], exclude: &std::collections::HashSet<i64>) -> Vec<Recommendation> {
    let mut by_id: std::collections::HashMap<i64, (MovieHit, f64, f64, String)> = Default::default();
    for (seed, hits) in lists {
        for (rank, h) in hits.iter().enumerate() {
            if exclude.contains(&h.id) {
                continue;
            }
            let pts = seed.weight * (1.0 - rank as f64 / 25.0);
            let e = by_id.entry(h.id).or_insert_with(|| (h.clone(), 0.0, f64::MIN, String::new()));
            e.1 += pts;
            if pts > e.2 {
                e.2 = pts;
                e.3 = seed.title.clone();
            }
        }
    }
    let mut out: Vec<Recommendation> = by_id
        .into_values()
        .filter(|(_, score, best, _)| *score > 0.0 && *best > 0.0)
        // small tie-breaker for well-known movies
        .map(|(hit, score, _, because)| {
            let score = score + (hit.vote_count.max(1) as f64).log10() * 0.02;
            Recommendation { hit, score, because }
        })
        .collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score));
    out
}

fn hits(page: MovieSearchPage, n: usize) -> Vec<MovieHit> {
    page.results.into_iter().take(n).map(to_hit).collect()
}

fn tv_hit(h: MovieSearchHit) -> MovieHit {
    MovieHit { media: "tv".into(), ..to_hit(h) }
}

fn profile(p: Option<String>) -> Option<String> {
    p.map(|p| format!("https://image.tmdb.org/t/p/w185{p}"))
}

fn to_hit(h: MovieSearchHit) -> MovieHit {
    {
        MovieHit {
            id: h.id,
            media: "movie".into(),
            year: h.release_date.as_deref().and_then(|d| d.get(0..4)).and_then(|y| y.parse().ok()),
            release_date: h.release_date.filter(|d| !d.is_empty()),
            title: h.title,
            original_title: h.original_title,
            poster_url: h.poster_path.map(|p| format!("https://image.tmdb.org/t/p/w342{p}")),
            overview: h.overview,
            popularity: h.popularity,
            vote_count: h.vote_count,
            vote_average: h.vote_average,
        }
    }
}

/// Lowercase letters and digits only, "&" read as "and": "Crazy, Stupid, Love." = "crazy stupid love".
pub fn norm_title(s: &str) -> String {
    let s = s.to_lowercase().replace('&', " and ");
    let mut out = String::new();
    for c in s.chars() {
        if c.is_alphanumeric() {
            out.push(c);
        } else if !out.ends_with(' ') && !out.is_empty() {
            out.push(' ');
        }
    }
    out.trim_end().to_string()
}

/// Best search hit for a title + year. `year_filtered`: TMDB already kept
/// only that year, so the top hit is trusted even if its title differs
/// (translated titles). Otherwise the title must match and the year be ±1.
pub fn pick_match(hits: &[MovieHit], title: &str, year: Option<i32>, year_filtered: bool) -> Option<MovieHit> {
    let want = norm_title(title);
    let same = |h: &MovieHit| norm_title(&h.title) == want || norm_title(&h.original_title) == want;
    let near = |h: &MovieHit| match (year, h.year) {
        (Some(a), Some(b)) => (a - b).abs() <= 1,
        (None, _) => true,
        _ => false,
    };
    let exact_year = |h: &MovieHit| year.is_some() && h.year == year;
    hits.iter()
        .find(|h| same(h) && exact_year(h))
        .or_else(|| hits.iter().find(|h| same(h) && near(h)))
        .or_else(|| if year_filtered { hits.first() } else { None })
        .cloned()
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
        let http = shared_http();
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

    /// Sends with the shared in-flight limit; on 429 waits (Retry-After,
    /// capped) and retries twice before giving up.
    async fn json<T: for<'de> Deserialize<'de>>(&self, rb: RequestBuilder) -> Result<T> {
        let mut attempt = 0;
        loop {
            // GETs have no body, so they always clone.
            let req = rb.try_clone().expect("GET request clones");
            let resp = {
                let _permit = limiter().acquire().await.expect("limiter open");
                req.send().await?
            };
            match resp.status() {
                s if s.is_success() => return Ok(resp.json().await?),
                StatusCode::UNAUTHORIZED => return Err(TmdbError::BadKey),
                StatusCode::TOO_MANY_REQUESTS if attempt < 2 => {
                    attempt += 1;
                    let secs = resp
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.trim().parse::<f64>().ok())
                        .unwrap_or(0.5)
                        .clamp(0.1, 3.0);
                    tokio::time::sleep(std::time::Duration::from_secs_f64(secs * attempt as f64)).await;
                }
                StatusCode::TOO_MANY_REQUESTS => return Err(TmdbError::RateLimited),
                s => return Err(TmdbError::Status(s.as_u16())),
            }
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

    /// The TMDB movie for a title + year from another service (Letterboxd
    /// export). Searches with the year first, then without it (allowing ±1
    /// year, since release years differ between sites). None when nothing
    /// fits well enough: a wrong match is worse than none.
    pub async fn match_film(&self, title: &str, year: Option<i32>) -> Result<Option<MovieHit>> {
        if let Some(y) = year {
            let hits = self.search_movies(title, Some(y)).await?;
            if let Some(h) = pick_match(&hits, title, year, true) {
                return Ok(Some(h));
            }
        }
        let hits = self.search_movies(title, None).await?;
        Ok(pick_match(&hits, title, year, false))
    }

    /// Movies already out digitally or on disc (TMDB release types 4 and 5)
    /// in `region`, between the given dates (YYYY-MM-DD), most popular first.
    #[allow(dead_code)] // tests; the app reads pages
    pub async fn discover_released(&self, region: &str, from: Option<&str>, to: &str, min_votes: u32) -> Result<Vec<MovieHit>> {
        self.discover_released_page(region, from, to, min_votes, 1).await
    }

    /// One page of `discover_released` (pages hold 20; later pages fill rows
    /// when you've already seen most of the first ones).
    pub async fn discover_released_page(&self, region: &str, from: Option<&str>, to: &str, min_votes: u32, page: u32) -> Result<Vec<MovieHit>> {
        let mut rb = self.get("discover/movie").query(&[
            ("page", page.max(1).to_string().as_str()),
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

    /// TMDB's "if you liked this" list for one movie (first page, up to 20).
    #[allow(dead_code)] // tests; the app reads pages
    pub async fn recommendations(&self, id: i64) -> Result<Vec<MovieHit>> {
        self.recommendations_page(id, 1).await
    }

    pub async fn recommendations_page(&self, id: i64, page: u32) -> Result<Vec<MovieHit>> {
        let rb = self
            .get(&format!("movie/{id}/recommendations"))
            .query(&[("language", self.language.as_str()), ("page", page.max(1).to_string().as_str())]);
        let page: MovieSearchPage = self.json(rb).await?;
        Ok(hits(page, 20))
    }

    /// True if the movie has a digital (4) or physical (5) release dated on or
    /// before `today` (YYYY-MM-DD) in any country.
    pub async fn released_at_home(&self, id: i64, today: &str) -> Result<bool> {
        let r: ReleaseDates = self.json(self.get(&format!("movie/{id}/release_dates"))).await?;
        Ok(r.results.iter().flat_map(|c| &c.release_dates).any(|d| {
            (d.kind == 4 || d.kind == 5) && d.release_date.get(0..10).is_some_and(|day| day <= today)
        }))
    }

    /// What the taste profile needs about a movie (and its series), in one
    /// call without videos/images/recommendations. Cached on disk by the app.
    pub async fn film_facts(&self, id: i64) -> Result<FilmFacts> {
        #[derive(Deserialize)]
        struct Raw {
            #[serde(default)]
            release_date: Option<String>,
            #[serde(default)]
            belongs_to_collection: Option<IdOnly>,
            #[serde(default)]
            genres: Vec<NamedRef>,
            #[serde(default)]
            keywords: Option<Kw>,
            #[serde(default)]
            credits: Option<Credits>,
        }
        #[derive(Deserialize)]
        struct IdOnly {
            id: i64,
        }
        #[derive(Deserialize, Default)]
        struct Kw {
            #[serde(default)]
            keywords: Vec<NamedRef>,
        }
        #[derive(Deserialize, Default)]
        struct Credits {
            #[serde(default)]
            cast: Vec<NamedRef>,
            #[serde(default)]
            crew: Vec<Job>,
        }
        #[derive(Deserialize)]
        struct Job {
            id: i64,
            #[serde(default)]
            name: String,
            #[serde(default)]
            job: String,
        }
        let rb = self
            .get(&format!("movie/{id}"))
            .query(&[("language", self.language.as_str()), ("append_to_response", "credits,keywords")]);
        let r: Raw = self.json(rb).await?;
        let credits = r.credits.unwrap_or_default();
        Ok(FilmFacts {
            collection: r.belongs_to_collection.map(|c| c.id),
            year: r.release_date.as_deref().and_then(|d| d.get(0..4)).and_then(|y| y.parse().ok()),
            genre_refs: r.genres,
            keywords: r.keywords.unwrap_or_default().keywords.into_iter().take(15).collect(),
            crew: credits
                .crew
                .into_iter()
                .filter(|c| c.job == "Director")
                .map(|c| CrewMember { id: c.id, name: c.name, job: c.job })
                .collect(),
            cast: credits.cast.into_iter().take(5).collect(),
        })
    }

    pub async fn collection(&self, id: i64) -> Result<Collection> {
        let rb = self.get(&format!("collection/{id}")).query(&[("language", self.language.as_str())]);
        let page: CollectionPage = self.json(rb).await?;
        let dates: Vec<Option<String>> = page.parts.iter().map(|p| p.release_date.clone().filter(|d| !d.is_empty())).collect();
        let n = page.parts.len();
        let hits = hits(MovieSearchPage { results: page.parts }, n);
        let mut parts: Vec<_> = hits.into_iter().zip(dates).collect();
        parts.sort_by(|a, b| match (&a.1, &b.1) {
            (Some(x), Some(y)) => x.cmp(y),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => std::cmp::Ordering::Equal,
        });
        Ok(Collection { name: page.name, parts })
    }

    pub async fn person(&self, id: i64) -> Result<Person> {
        let rb = self
            .get(&format!("person/{id}"))
            .query(&[("language", self.language.as_str()), ("append_to_response", "movie_credits")]);
        let mut p: RawPerson = self.json(rb).await?;
        if p.biography.trim().is_empty() && !self.language.starts_with("en") {
            if let Ok(en) = self.json::<RawPerson>(self.get(&format!("person/{id}")).query(&[("language", "en-US")])).await {
                p.biography = en.biography;
            }
        }
        // Merge acting + crew credits per movie: "Paul Atreides", "Director, Writer".
        let mut by_id: std::collections::HashMap<i64, (MovieHit, Option<String>, Vec<String>)> = Default::default();
        let credits = p.movie_credits;
        for (m, acting) in credits.cast.into_iter().map(|m| (m, true)).chain(credits.crew.into_iter().map(|m| (m, false))) {
            let role = if acting { if m.character.is_empty() { "Actor".to_string() } else { m.character.clone() } } else { m.job.clone() };
            let date = m.hit.release_date.clone().filter(|d| !d.is_empty());
            let e = by_id.entry(m.hit.id).or_insert_with(|| (to_hit(m.hit), date, Vec::new()));
            if !role.is_empty() && !e.2.contains(&role) {
                e.2.push(role);
            }
        }
        let mut movies: Vec<_> = by_id.into_values().collect();
        // newest first, undated (announced) at the top
        movies.sort_by(|a, b| match (&a.1, &b.1) {
            (Some(x), Some(y)) => y.cmp(x),
            (None, Some(_)) => std::cmp::Ordering::Less,
            (Some(_), None) => std::cmp::Ordering::Greater,
            _ => b.0.popularity.total_cmp(&a.0.popularity),
        });
        Ok(Person {
            id: p.id,
            name: p.name,
            biography: p.biography,
            profile_url: profile(p.profile_path),
            known_for: p.known_for_department,
            birthday: p.birthday,
            deathday: p.deathday,
            movies: movies.into_iter().map(|(hit, _, roles)| PersonCredit { hit, role: roles.join(", ") }).collect(),
        })
    }

    pub async fn genres(&self) -> Result<Vec<NamedRef>> {
        let g: GenreList = self.json(self.get("genre/movie/list").query(&[("language", self.language.as_str())])).await?;
        Ok(g.genres)
    }

    /// TMDB keywords matching a word ("christmas" -> its id), best match first.
    pub async fn search_keyword(&self, query: &str) -> Result<Vec<NamedRef>> {
        #[derive(Deserialize)]
        struct Page {
            #[serde(default)]
            results: Vec<NamedRef>,
        }
        let p: Page = self.json(self.get("search/keyword").query(&[("query", query)])).await?;
        Ok(p.results)
    }

    /// Movies out on digital/disc (any country) with a genre and/or keyword
    /// and/or anyone of `crew` ("1|2|3", any crew job), most popular first.
    pub async fn browse(&self, genre: Option<i64>, keyword: Option<i64>, crew: Option<&str>, today: &str, page: u32) -> Result<BrowsePage> {
        let mut rb = self.get("discover/movie").query(&[
            ("language", self.language.as_str()),
            ("with_release_type", "4|5"),
            ("release_date.lte", today),
            ("sort_by", "popularity.desc"),
            ("include_adult", "false"),
            ("vote_count.gte", "30"),
            ("page", &page.max(1).to_string()),
        ]);
        if let Some(g) = genre {
            rb = rb.query(&[("with_genres", g.to_string())]);
        }
        if let Some(k) = keyword {
            rb = rb.query(&[("with_keywords", k.to_string())]);
        }
        if let Some(c) = crew.filter(|c| !c.is_empty()) {
            rb = rb.query(&[("with_crew", c)]);
        }
        let p: PagedHits = self.json(rb).await?;
        Ok(BrowsePage { results: p.results.into_iter().map(to_hit).collect(), total_pages: p.total_pages.min(500) })
    }

    /// "Tonight" picks: well-rated movies out on digital/Blu-ray, in any of
    /// `genres` ("28|12", empty = all), no longer than `max_runtime` minutes.
    pub async fn tonight(&self, genres: &str, max_runtime: Option<u32>, today: &str, page: u32, opts: &TonightOpts) -> Result<BrowsePage> {
        let mut rb = self.get("discover/movie").query(&tonight_query(&self.language, today, page, opts));
        if !genres.is_empty() {
            rb = rb.query(&[("with_genres", genres)]);
        }
        if let Some(m) = max_runtime {
            rb = rb.query(&[("with_runtime.lte", m.to_string())]);
        }
        let p: PagedHits = self.json(rb).await?;
        Ok(BrowsePage { results: p.results.into_iter().map(to_hit).collect(), total_pages: p.total_pages.min(500) })
    }

    /// One page of a movie or TV list (search, discover, popular).
    async fn list(&self, kind: &str, path: &str, page: u32, query: &[(&str, String)]) -> Result<Vec<MovieHit>> {
        let rb = self
            .get(path)
            .query(&[("language", self.language.as_str()), ("include_adult", "false"), ("page", &page.to_string())])
            .query(query);
        let p: PagedHits = self.json(rb).await?;
        let tv = kind == "tv";
        Ok(p.results.into_iter().map(|h| if tv { tv_hit(h) } else { to_hit(h) }).collect())
    }

    /// Movies, shows and people for a text. Two pages of titles: TMDB doesn't
    /// put the famous ones first. Fails only if the movie search does.
    pub async fn search(&self, query: &str, year: Option<i32>) -> Result<SearchFound> {
        let q = |year_key: &'static str| {
            let mut v = vec![("query", query.to_string())];
            v.extend(year.map(|y| (year_key, y.to_string())));
            v
        };
        let (mq, tq) = (q("year"), q("first_air_date_year"));
        let people = async {
            if year.is_some() {
                return Vec::new();
            }
            let rb = self.get("search/person").query(&[("query", query), ("language", &self.language), ("include_adult", "false")]);
            self.json::<PersonPage>(rb).await.map(|p| p.results).unwrap_or_default()
        };
        let (m1, m2, t1, t2, people) = futures_util::future::join5(
            self.list("movie", "search/movie", 1, &mq),
            self.list("movie", "search/movie", 2, &mq),
            self.list("tv", "search/tv", 1, &tq),
            self.list("tv", "search/tv", 2, &tq),
            people,
        )
        .await;
        // page by page, so a title's place says how well TMDB thinks it fits
        let mut titles = Vec::new();
        let (m1, t1) = (m1?, t1.unwrap_or_default());
        for (a, b) in [(m1, t1), (m2.unwrap_or_default(), t2.unwrap_or_default())] {
            let (mut a, mut b) = (a.into_iter(), b.into_iter());
            loop {
                let pair = [a.next(), b.next()];
                if pair.iter().all(Option::is_none) {
                    break;
                }
                titles.extend(pair.into_iter().flatten());
            }
        }
        let people = people
            .into_iter()
            .take(10)
            .map(|p| PersonHit {
                id: p.id,
                name: p.name,
                profile_url: profile(p.profile_path),
                titles: p.known_for.into_iter().map(|k| if k.media_type == "tv" { tv_hit(k.hit) } else { to_hit(k.hit) }).collect(),
            })
            .collect();
        Ok(SearchFound { titles, people })
    }

    /// The most voted movies and shows of all time, and today's popular ones:
    /// what people usually look for. About 200 requests, a few at a time so
    /// the rest of the app isn't held up.
    pub async fn famous_titles(&self) -> Result<Vec<MovieHit>> {
        let voted = vec![("sort_by", "vote_count.desc".to_string())];
        let lists = [
            ("movie", "discover/movie", FAMOUS_MOVIE_PAGES, voted.clone()),
            ("tv", "discover/tv", FAMOUS_TV_PAGES, voted),
            ("movie", "movie/popular", 5, vec![]),
            ("tv", "tv/popular", 5, vec![]),
        ];
        let jobs: Vec<_> = lists.iter().flat_map(|(kind, path, pages, q)| (1..=*pages).map(move |p| (*kind, *path, p, q))).collect();
        let mut pages = Vec::with_capacity(jobs.len());
        for few in jobs.chunks(4) {
            pages.extend(futures_util::future::join_all(few.iter().map(|(kind, path, p, q)| self.list(kind, path, *p, q))).await);
        }
        let total = pages.len();
        let mut failed = None;
        let mut ok = 0;
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for page in pages {
            match page {
                Ok(hits) => {
                    ok += 1;
                    for mut h in hits {
                        if seen.insert((h.media.clone(), h.id)) {
                            h.overview = String::new(); // half the file, never shown
                            out.push(h);
                        }
                    }
                }
                Err(e) => failed = Some(e),
            }
        }
        match failed {
            // a hole of a few pages is fine until the next refresh
            Some(e) if ok * 10 < total * 9 => Err(e),
            _ => Ok(out),
        }
    }

    pub async fn tv(&self, id: i64) -> Result<TmdbItem> {
        self.details("tv", id).await
    }

    pub async fn season(&self, tv_id: i64, season: i32) -> Result<Vec<Episode>> {
        let rb = self.get(&format!("tv/{tv_id}/season/{season}")).query(&[("language", self.language.as_str())]);
        let s: RawSeason = self.json(rb).await?;
        Ok(s
            .episodes
            .into_iter()
            .map(|e| Episode {
                season: e.season_number,
                episode: e.episode_number,
                name: e.name,
                overview: e.overview,
                air_date: e.air_date.filter(|d| !d.is_empty()),
                runtime: e.runtime,
                still_url: e.still_path.map(|p| format!("https://image.tmdb.org/t/p/w300{p}")),
            })
            .collect())
    }

    pub async fn movie(&self, id: i64) -> Result<TmdbItem> {
        self.details("movie", id).await
    }

    async fn details(&self, kind: &str, id: i64) -> Result<TmdbItem> {
        let lang_short = self.language.split('-').next().unwrap_or("en").to_string();
        let videos_langs = format!("{lang_short},en,null");
        let rb = self.get(&format!("{kind}/{id}")).query(&[
            ("language", self.language.as_str()),
            (
                "append_to_response",
                if kind == "tv" {
                    "videos,external_ids,alternative_titles,credits,keywords,images,recommendations,content_ratings"
                } else {
                    "videos,external_ids,alternative_titles,credits,keywords,images,recommendations,release_dates"
                },
            ),
            ("include_video_language", videos_langs.as_str()),
            ("include_image_language", videos_langs.as_str()),
        ]);
        let mut d: Details = self.json(rb).await?;

        // No plot, or no translated title, in the chosen language: fall back to English.
        let untranslated_title =
            d.title.is_some() && d.title == d.original_title && d.original_language != lang_short && d.original_language != "en";
        if lang_short != "en" && (d.overview.trim().is_empty() || untranslated_title) {
            if let Ok(en) = self.json::<Details>(self.get(&format!("{kind}/{id}")).query(&[("language", "en-US")])).await {
                if d.overview.trim().is_empty() {
                    d.overview = en.overview;
                }
                if untranslated_title && en.title.as_deref().is_some_and(|t| !t.is_empty()) {
                    d.title = en.title;
                }
            }
        }
        // Poster in the chosen language if TMDB has one, else English, else the default.
        let poster = d
            .images
            .posters
            .iter()
            .find(|i| i.iso_639_1.as_deref() == Some(lang_short.as_str()))
            .or_else(|| if d.poster_path.is_none() { d.images.posters.iter().find(|i| i.iso_639_1.as_deref() == Some("en")) } else { None })
            .map(|i| i.file_path.clone())
            .or(d.poster_path.clone());
        let country = self.language.split('-').nth(1).unwrap_or("US").to_uppercase();
        let certification = d.release_dates.as_ref().and_then(|r| certification(r, &country)).or_else(|| {
            let pick = |c: &str| {
                d.content_ratings.results.iter().find(|r| r.iso_3166_1 == c && !r.rating.is_empty()).map(|r| r.rating.clone())
            };
            pick(&country).or_else(|| pick("US"))
        });

        let trailer_key = pick_trailer(&d.videos.results, &lang_short);
        let is_tv = kind == "tv";
        let date = if is_tv { d.first_air_date.as_deref() } else { d.release_date.as_deref() };
        let releases = (!is_tv).then(|| release_info(date, d.release_dates.as_ref()));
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
            poster_url: poster.map(|p| format!("https://image.tmdb.org/t/p/w342{p}")),
            backdrop_url: d.backdrop_path.map(|p| format!("https://image.tmdb.org/t/p/w780{p}")),
            vote_average: d.vote_average,
            vote_count: d.vote_count,
            genres: d.genres.iter().map(|g| g.name.clone()).collect(),
            genre_refs: d.genres.into_iter().map(|g| NamedRef { id: g.id, name: g.name }).collect(),
            keywords: d.keywords.keywords.into_iter().take(12).collect(),
            certification,
            cast: d
                .credits
                .cast
                .into_iter()
                .take(15)
                .map(|c| CastMember { id: c.id, name: c.name, character: c.character, profile_url: profile(c.profile_path) })
                .collect(),
            crew: {
                let mut v: Vec<CrewMember> = Vec::new();
                for job in CREW_JOBS {
                    for c in d.credits.crew.iter().filter(|c| c.job == job) {
                        if v.len() < 8 && !v.iter().any(|x| x.id == c.id && x.job == c.job) {
                            v.push(CrewMember { id: c.id, name: c.name.clone(), job: c.job.clone() });
                        }
                    }
                }
                v
            },
            similar: d.recommendations.map(|p| hits(p, 20)).unwrap_or_default(),
            seasons: {
                let mut s = d.seasons;
                s.sort_by_key(|x| if x.number == 0 { i32::MAX } else { x.number });
                s
            },
            runtime: if is_tv { d.episode_run_time.first().copied() } else { d.runtime },
            last_aired: d.last_episode_to_air,
            next_air: d.next_episode_to_air,
            releases,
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
            collection_id: d.belongs_to_collection.as_ref().map(|c| c.id),
            collection_name: d.belongs_to_collection.map(|c| c.name),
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
            .and(query_param("append_to_response", "videos,external_ids,alternative_titles,credits,keywords,images,recommendations,release_dates"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"id":693134,"title":"Dune - Parte due","overview":"o","alternative_titles":{"titles":[{"iso_3166_1":"IT","title":"Dune: Parte Due"},{"iso_3166_1":"US","title":"Dune 2"}]}}"#,
            ))
            .mount(&server)
            .await;
        let c = client(&server, "k");
        let hits = c.search_movies("dune", None).await.unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].year, Some(2024));
        assert_eq!(hits[0].release_date.as_deref(), Some("2024-02-27"));
        assert_eq!(hits[1].year, None);
        assert_eq!(hits[1].release_date, None);
        let m = c.movie(693134).await.unwrap();
        assert_eq!(m.alt_titles, vec!["Dune: Parte Due", "Dune 2"]);
    }

    #[tokio::test]
    async fn search_mixes_movies_shows_and_people() {
        let server = MockServer::start().await;
        let on = |p: &str, page: &str, body: &str| {
            Mock::given(method("GET")).and(path(format!("/3/search/{p}"))).and(query_param("page", page)).respond_with(ResponseTemplate::new(200).set_body_string(body.to_string()))
        };
        on("movie", "1", r#"{"results":[{"id":1,"title":"A","original_title":"A"},{"id":2,"title":"B","original_title":"B"}]}"#).mount(&server).await;
        on("movie", "2", r#"{"results":[{"id":3,"title":"C","original_title":"C"}]}"#).mount(&server).await;
        on("tv", "1", r#"{"results":[{"id":1,"name":"T","original_name":"T","first_air_date":"2011-04-17"}]}"#).mount(&server).await;
        // page 2 of shows fails: the rest still counts
        Mock::given(method("GET"))
            .and(path("/3/search/person"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"results":[{"id":525,"name":"Christopher Nolan","profile_path":"/n.jpg","known_for":[
                    {"id":27205,"media_type":"movie","title":"Inception","original_title":"Inception","vote_count":37000},
                    {"id":9,"media_type":"tv","name":"Show","original_name":"Show"}]}]}"#,
            ))
            .mount(&server)
            .await;
        let f = client(&server, "k").search("x", None).await.unwrap();
        let got: Vec<_> = f.titles.iter().map(|h| (h.media.as_str(), h.id)).collect();
        assert_eq!(got, [("movie", 1), ("tv", 1), ("movie", 2), ("movie", 3)]);
        assert_eq!(f.titles[1].year, Some(2011));
        assert_eq!(f.people[0].name, "Christopher Nolan");
        assert_eq!(f.people[0].titles.iter().map(|h| h.media.as_str()).collect::<Vec<_>>(), ["movie", "tv"]);
    }

    #[tokio::test]
    async fn famous_titles_without_repeats() {
        let server = MockServer::start().await;
        let body = |kind: &str| if kind == "movie" { r#"{"results":[{"id":1,"title":"A","original_title":"A","overview":"o"}]}"# } else { r#"{"results":[{"id":1,"name":"T","original_name":"T"}]}"# };
        for (p, kind) in [("discover/movie", "movie"), ("discover/tv", "tv"), ("movie/popular", "movie"), ("tv/popular", "tv")] {
            Mock::given(method("GET")).and(path(format!("/3/{p}"))).respond_with(ResponseTemplate::new(200).set_body_string(body(kind))).mount(&server).await;
        }
        let f = client(&server, "k").famous_titles().await.unwrap();
        assert_eq!(f.iter().map(|h| (h.media.as_str(), h.id)).collect::<Vec<_>>(), [("movie", 1), ("tv", 1)]);
        assert_eq!(f[0].overview, "");
        // TMDB down: an error, not an empty list that would replace a good one
        assert!(client(&MockServer::start().await, "k").famous_titles().await.is_err());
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

    #[tokio::test]
    async fn recommendations_and_release_check() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/movie/7/recommendations"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[{"id":8,"title":"B","release_date":"2020-01-01"}]}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/8/release_dates"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"results":[{"iso_3166_1":"US","release_dates":[{"type":3,"release_date":"2026-11-01T00:00:00.000Z"},{"type":4,"release_date":"2027-01-10T00:00:00.000Z"}]},
                               {"iso_3166_1":"IT","release_dates":[{"type":5,"release_date":"2026-12-01T00:00:00.000Z"}]}]}"#,
            ))
            .mount(&server)
            .await;
        let c = client(&server, "k");
        assert_eq!(c.recommendations(7).await.unwrap()[0].id, 8);
        assert!(c.released_at_home(8, "2026-12-08").await.unwrap());
        assert!(!c.released_at_home(8, "2026-11-30").await.unwrap()); // only cinema by then
    }

    #[test]
    fn release_info_takes_the_earliest_of_each_kind() {
        let r: ReleaseDates = serde_json::from_str(
            r#"{"results":[{"iso_3166_1":"US","release_dates":[{"type":1,"release_date":"2026-09-01T00:00:00.000Z"},{"type":3,"release_date":"2026-11-01T00:00:00.000Z"},{"type":4,"release_date":"2027-01-10T00:00:00.000Z"}]},
                           {"iso_3166_1":"IT","release_dates":[{"type":3,"release_date":"2026-10-20T00:00:00.000Z"},{"type":4,"release_date":"2027-02-01T00:00:00.000Z"},{"type":5,"release_date":""}]}]}"#,
        )
        .unwrap();
        let i = release_info(Some("2026-09-01"), Some(&r));
        assert_eq!(i.first.as_deref(), Some("2026-09-01"));
        assert_eq!(i.cinema.as_deref(), Some("2026-10-20")); // the premiere (type 1) doesn't count
        assert_eq!(i.digital.as_deref(), Some("2027-01-10"));
        assert_eq!(i.physical, None);
        assert_eq!(release_info(Some(""), None), ReleaseInfo::default());
    }

    fn titled(id: i64, title: &str, orig: &str, year: i32) -> MovieHit {
        MovieHit { title: title.into(), original_title: orig.into(), year: Some(year), ..hit(id) }
    }

    #[test]
    fn norm_title_ignores_punctuation() {
        assert_eq!(norm_title("Crazy, Stupid, Love."), "crazy stupid love");
        assert_eq!(norm_title("Fast & Furious"), "fast and furious");
        assert_eq!(norm_title("Star Wars: The Force Awakens"), "star wars the force awakens");
    }

    #[test]
    fn pick_match_rules() {
        let hits = vec![titled(1, "Il risveglio", "Star Wars: The Force Awakens", 2015), titled(2, "Other", "Other", 2015)];
        assert_eq!(pick_match(&hits, "Star Wars: The Force Awakens", Some(2015), true).unwrap().id, 1);
        // translated title, year already filtered by TMDB: top hit
        let hits = vec![titled(3, "Parasite", "기생충", 2019)];
        assert_eq!(pick_match(&hits, "Parasite", Some(2019), true).unwrap().id, 3);
        assert_eq!(pick_match(&[titled(4, "Gisaengchung", "기생충", 2019)], "Parasite", Some(2019), false), None);
        // unfiltered search: title must match and year be within 1
        let hits = vec![titled(5, "Dune", "Dune", 1984), titled(6, "Dune", "Dune", 2021)];
        assert_eq!(pick_match(&hits, "Dune", Some(2020), false).unwrap().id, 6);
        assert_eq!(pick_match(&hits, "Dune", Some(2000), false), None);
    }

    #[tokio::test]
    async fn match_film_falls_back_to_no_year() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .and(query_param("year", "2016"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"results":[]}"#))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/search/movie"))
            .and(query_param_is_missing("year"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"results":[{"id":9,"title":"La La Land","original_title":"La La Land","release_date":"2017-01-26"}]}"#,
            ))
            .mount(&server)
            .await;
        let c = client(&server, "k");
        assert_eq!(c.match_film("La La Land", Some(2016)).await.unwrap().unwrap().id, 9);
    }

    #[tokio::test]
    async fn film_facts_keeps_what_taste_needs() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/movie/5"))
            .and(query_param("append_to_response", "credits,keywords"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"release_date":"1999-03-31","belongs_to_collection":{"id":2344},"genres":[{"id":28,"name":"Azione"}],
                    "keywords":{"keywords":[{"id":1,"name":"hacker"}]},
                    "credits":{"cast":[{"id":6384,"name":"Keanu Reeves","character":"Neo"}],
                               "crew":[{"id":9339,"name":"Lana Wachowski","job":"Director"},{"id":1,"name":"X","job":"Editor"}]}}"#,
            ))
            .mount(&server)
            .await;
        let f = client(&server, "k").film_facts(5).await.unwrap();
        assert_eq!(f.collection, Some(2344));
        assert_eq!(f.year, Some(1999));
        assert_eq!(f.genre_refs[0].id, 28);
        assert_eq!(f.keywords[0].name, "hacker");
        assert_eq!(f.crew.len(), 1);
        assert_eq!(f.cast[0].name, "Keanu Reeves");
    }

    fn hit(id: i64) -> MovieHit {
        MovieHit { id, media: "movie".into(), title: id.to_string(), original_title: String::new(), year: None, release_date: None, poster_url: None, overview: String::new(), popularity: 0.0, vote_count: 10, vote_average: 0.0 }
    }

    #[test]
    fn aggregate_weights_seeds() {
        let seed = |id, w: f64| Seed { id, title: format!("S{id}"), weight: w };
        let lists = vec![
            (seed(1, 1.0), vec![hit(10), hit(11), hit(12)]),
            (seed(2, 0.5), vec![hit(11), hit(13)]),
            (seed(3, -0.8), vec![hit(12)]),
        ];
        let exclude = [13].into_iter().collect();
        let r = aggregate(&lists, &exclude);
        let ids: Vec<i64> = r.iter().map(|x| x.hit.id).collect();
        assert_eq!(ids, vec![11, 10, 12]); // 11 from two seeds; 13 excluded; 12 pushed down
        assert_eq!(r[0].because, "S1");
        // a movie only recommended by a disliked seed never shows
        let r = aggregate(&[(seed(3, -0.8), vec![hit(20)])], &Default::default());
        assert!(r.is_empty());
    }

    #[test]
    fn liked_seeds_come_before_dislikes() {
        let s = |id, weight| Seed { id, title: String::new(), weight };
        let out = order_seeds(vec![s(1, -1.25), s(2, 0.75), s(3, 1.0), s(4, -0.5), s(5, 0.2)], 2, 1);
        assert_eq!(out.iter().map(|x| x.id).collect::<Vec<_>>(), [3, 2, 1]);
    }

    #[tokio::test]
    async fn collection_parts_in_release_order() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/collection/9"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"name":"Dune Collection","parts":[{"id":3,"title":"Dune: Part Three","release_date":""},
                   {"id":2,"title":"Dune: Part Two","release_date":"2024-02-27"},{"id":1,"title":"Dune","release_date":"2021-09-15"}]}"#,
            ))
            .mount(&server)
            .await;
        let c = client(&server, "k").collection(9).await.unwrap();
        assert_eq!(c.name, "Dune Collection");
        let ids: Vec<i64> = c.parts.iter().map(|p| p.0.id).collect();
        assert_eq!(ids, vec![1, 2, 3]);
    }

    #[tokio::test]
    async fn details_credits_rating_localized_poster() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/movie/5"))
            .and(query_param("language", "it-IT"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"id":5,"title":"Parasite","original_title":"기생충","original_language":"ko","overview":"Trama.","poster_path":"/default.jpg",
                   "genres":[{"id":18,"name":"Dramma"}],"keywords":{"keywords":[{"id":1,"name":"class"}]},
                   "images":{"posters":[{"file_path":"/en.jpg","iso_639_1":"en"},{"file_path":"/it.jpg","iso_639_1":"it"}]},
                   "credits":{"cast":[{"id":10,"name":"Song Kang-ho","character":"Ki-taek","profile_path":"/p.jpg"}],
                              "crew":[{"id":11,"name":"Bong Joon-ho","job":"Writer"},{"id":11,"name":"Bong Joon-ho","job":"Director"},{"id":12,"name":"X","job":"Grip"}]},
                   "recommendations":{"results":[{"id":6,"title":"Memories of Murder"}]},
                   "release_dates":{"results":[{"iso_3166_1":"US","release_dates":[{"type":3,"certification":"R"}]},{"iso_3166_1":"IT","release_dates":[{"type":3,"certification":"VM14"}]}]}}"#,
            ))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/5"))
            .and(query_param("language", "en-US"))
            .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"id":5,"title":"Parasite EN","original_title":"기생충","overview":"Plot."}"#))
            .mount(&server)
            .await;
        let m = client(&server, "k").movie(5).await.unwrap();
        assert_eq!(m.poster_url.as_deref(), Some("https://image.tmdb.org/t/p/w342/it.jpg"));
        assert_eq!(m.certification.as_deref(), Some("VM14"));
        assert_eq!(m.cast[0].character, "Ki-taek");
        assert_eq!(m.crew.iter().map(|c| c.job.as_str()).collect::<Vec<_>>(), vec!["Director", "Writer"]);
        assert_eq!(m.similar[0].id, 6);
        assert_eq!(m.genre_refs[0], NamedRef { id: 18, name: "Dramma".into() });
        assert_eq!(m.keywords[0].name, "class");
        assert_eq!(m.overview, "Trama.");
    }

    #[tokio::test]
    async fn person_merges_credits_newest_first() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/person/11"))
            .respond_with(ResponseTemplate::new(200).set_body_string(
                r#"{"id":11,"name":"Bong Joon-ho","biography":"Bio","known_for_department":"Directing",
                   "movie_credits":{"cast":[{"id":1,"title":"Old","release_date":"2003-01-01","character":"Himself"}],
                   "crew":[{"id":2,"title":"New","release_date":"2019-05-30","job":"Director"},{"id":2,"title":"New","release_date":"2019-05-30","job":"Writer"},
                           {"id":3,"title":"Next","release_date":"","job":"Director"}]}}"#,
            ))
            .mount(&server)
            .await;
        let p = client(&server, "k").person(11).await.unwrap();
        let ids: Vec<i64> = p.movies.iter().map(|m| m.hit.id).collect();
        assert_eq!(ids, vec![3, 2, 1]);
        assert_eq!(p.movies[1].role, "Director, Writer");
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

    #[tokio::test]
    async fn rate_limit_is_retried() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/movie/1/recommendations"))
            .respond_with(ResponseTemplate::new(429).insert_header("retry-after", "0.1"))
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/movie/1/recommendations"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({"results": [{"id": 7, "title": "X"}]})))
            .mount(&server)
            .await;
        let c = client(&server, "k");
        let r = c.recommendations(1).await.expect("retried");
        assert_eq!(r[0].id, 7);
    }
}

/// Extra filters for the Tonight picker's moods.
#[derive(Default)]
pub struct TonightOpts {
    /// only movies released on or after this date (YYYY-MM-DD): "Something new"
    pub since: Option<String>,
    /// well rated but little known: "Hidden gem"
    pub gem: bool,
    /// never these genres (comma-separated ids)
    pub without: Option<String>,
}

/// discover/movie parameters for Tonight: digital/Blu-ray out, decent rating.
pub fn tonight_query(language: &str, today: &str, page: u32, opts: &TonightOpts) -> Vec<(&'static str, String)> {
    let mut q: Vec<(&'static str, String)> = vec![
        ("language", language.to_string()),
        ("with_release_type", "4|5".into()),
        ("release_date.lte", today.to_string()),
        ("include_adult", "false".into()),
        ("with_runtime.gte", "60".into()),
        ("page", page.max(1).to_string()),
    ];
    if opts.gem {
        q.push(("sort_by", "vote_average.desc".into()));
        q.push(("vote_count.gte", "150".into()));
        q.push(("vote_count.lte", "2500".into()));
        q.push(("vote_average.gte", "7.2".into()));
    } else {
        q.push(("sort_by", "popularity.desc".into()));
        q.push(("vote_count.gte", if opts.since.is_some() { "80" } else { "300" }.into()));
        q.push(("vote_average.gte", "6.3".into()));
    }
    if let Some(s) = &opts.since {
        q.push(("release_date.gte", s.clone()));
    }
    if let Some(w) = opts.without.as_ref().filter(|w| !w.is_empty()) {
        q.push(("without_genres", w.clone()));
    }
    q
}

#[cfg(test)]
mod tonight_tests {
    use super::*;
    fn get<'a>(q: &'a [(&str, String)], k: &str) -> Option<&'a str> {
        q.iter().find(|(x, _)| *x == k).map(|(_, v)| v.as_str())
    }
    #[test]
    fn default_is_popular() {
        let q = tonight_query("it-IT", "2026-12-09", 1, &TonightOpts::default());
        assert_eq!(get(&q, "sort_by"), Some("popularity.desc"));
        assert_eq!(get(&q, "vote_count.gte"), Some("300"));
        assert_eq!(get(&q, "release_date.gte"), None);
    }
    #[test]
    fn gem_and_new() {
        let q = tonight_query("it-IT", "2026-12-09", 2, &TonightOpts { gem: true, ..Default::default() });
        assert_eq!(get(&q, "sort_by"), Some("vote_average.desc"));
        assert_eq!(get(&q, "vote_count.lte"), Some("2500"));
        let q = tonight_query("it-IT", "2026-12-09", 1, &TonightOpts { since: Some("2024-12-09".into()), ..Default::default() });
        assert_eq!(get(&q, "release_date.gte"), Some("2024-12-09"));
        assert_eq!(get(&q, "vote_count.gte"), Some("80"));
        assert_eq!(get(&q, "without_genres"), None);
        // "Laugh": comedies, no animation
        let q = tonight_query("it-IT", "2026-12-09", 1, &TonightOpts { without: Some("16".into()), ..Default::default() });
        assert_eq!(get(&q, "without_genres"), Some("16"));
    }
}
