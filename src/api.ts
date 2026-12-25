import type { ReleaseInfo } from "./homeRelease";
import { invoke as rawInvoke, type InvokeArgs } from "@tauri-apps/api/core";
import { translateError } from "./errors";

/** Tauri invoke; backend error messages come back in the UI language. */
function invoke<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  return rawInvoke<T>(cmd, args).catch((e) => {
    throw typeof e === "string" ? translateError(e) : e;
  });
}
import type { Prefs } from "./rank";
import { openUrl } from "@tauri-apps/plugin-opener";

export const open = (url: string) => openUrl(url).catch(() => window.open(url, "_blank"));

export interface Settings {
  url: string;
  username: string;
  rememberPassword: boolean;
  tmdbKey: string;
  tmdbLanguage: string;
  savePath: string;
  category: string;
  prefs: Prefs;
  osApiKey: string;
  osUsername: string;
  stopSeeding: boolean;
  deleteAfterDays: number;
  /** delete watched downloads early when less than this many GB are free; 0 = off */
  cleanupMinFreeGb: number;
  /** replace a download with no seeds and no progress for this many minutes; 0 = off */
  rescueAfterMin: number;
  /** qBittorrent global limits, KB/s (1000 bytes); 0 = unlimited */
  maxDownloadKbs: number;
  maxUploadKbs: number;
  autoStartQbt: boolean;
  /** closing the window hides it to the tray */
  closeToTray: boolean;
  startWithWindows: boolean;
  setupDone: boolean;
  /** TV: start downloading the next episode when you play one */
  autoNextEpisode: boolean;
  /** "en", "it" or "" = system */
  uiLanguage: string;
  /** "auto" (by date), "off", or a theme key from seasons.ts */
  backgroundTheme: string;
  /** move the background even when Windows "Show animations" is off */
  animateBackdrop: boolean;
  /** changed only through phoneSet */
  phonePage?: boolean;
}

export interface SubtitleFetched {
  path: string;
  release: string;
  hashMatch: boolean;
  remaining: number | null;
  fileId: number;
  rank: number;
  total: number;
}

export interface SetupStatus {
  qbittorrentPath: string | null;
  pythonPath: string | null;
  player: Player | null;
}

export interface WatchItem {
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  addedAt: number;
  runtime?: number | null;
  certification?: string | null;
  lastChecked?: number;
  /** best release found by the last check */
  found?: { name: string; seeds: number; size: number; at: number } | null;
}

export interface StoredSettings extends Settings {
  hasSavedPassword: boolean;
}

export interface TmdbItem {
  id: number;
  mediaType: "movie" | "tv";
  title: string;
  originalTitle: string;
  year: number | null;
  overview: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  voteAverage: number;
  voteCount: number;
  genres: string[];
  runtime: number | null;
  trailerKey: string | null;
  imdbId: string | null;
  tmdbUrl: string;
  altTitles: string[];
  collectionId: number | null;
  collectionName: string | null;
  genreRefs: NamedRef[];
  keywords: NamedRef[];
  certification: string | null;
  cast: { id: number; name: string; character: string; profileUrl: string | null }[];
  crew: { id: number; name: string; job: string }[];
  similar: MovieHit[];
  /** TV only */
  seasons: SeasonInfo[];
  /** TV only: latest aired episode and the next scheduled one */
  lastAired?: AiredEpisode | null;
  nextAir?: AiredEpisode | null;
  /** movies only */
  releases?: ReleaseInfo | null;
}

export interface AiredEpisode {
  season: number;
  episode: number;
  name: string;
  airDate: string | null;
}

export interface FilmFacts {
  collection: number | null;
  year: number | null;
  genreRefs: NamedRef[];
  keywords: NamedRef[];
  crew: { id: number; name: string; job: string }[];
  cast: NamedRef[];
}

export interface NamedRef {
  id: number;
  name: string;
}

export interface Recommendation extends MovieHit {
  score: number;
  because: string;
}

export interface NextPart extends MovieHit {
  collectionName: string;
  after: string;
}

export interface Person {
  id: number;
  name: string;
  biography: string;
  profileUrl: string | null;
  knownFor: string;
  birthday: string | null;
  deathday: string | null;
  movies: (MovieHit & { role: string })[];
}

export interface BrowsePage {
  results: MovieHit[];
  totalPages: number;
}

export interface Feedback {
  liked: { id: number; title: string; at: number }[];
  disliked: { id: number; title: string; at: number }[];
}

export interface MovieHit {
  id: number;
  /** "movie" or "tv" (missing = movie) */
  media?: string;
  title: string;
  originalTitle: string;
  year: number | null;
  /** "2021-09-15"; missing on hits not read from TMDB lists */
  releaseDate?: string | null;
  posterUrl: string | null;
  overview: string;
  popularity: number;
  voteCount: number;
  /** missing on hits not read from TMDB lists */
  voteAverage?: number;
}

export interface PersonHit {
  id: number;
  name: string;
  profileUrl: string | null;
  /** what they're known for */
  titles: MovieHit[];
}

export interface DownloadMeta {
  tmdbId: number | null;
  title: string;
  year: number | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  runtime: number | null;
  releaseName: string;
  addedAt?: number;
  focused?: boolean;
  audioLanguage?: string;
  subtitleLanguage?: string;
  /** first Play (unix s) */
  watchedAt?: number | null;
  /** last Play, or last position saved while playing (unix s) */
  lastPlayedAt?: number | null;
  keep?: boolean;
  /** files played to the end in VLC/mpv */
  finished?: string[];
  /** files opened in VLC/mpv (position followed) */
  tracked?: string[];
  seedStopped?: boolean;
  subtitlePath?: string | null;
  certification?: string | null;
  /** TV: "tv"; tmdbId is the show */
  media?: string | null;
  season?: number | null;
  /** null = season pack */
  episode?: number | null;
  watchedEpisodes?: string[];
  /** season pack used for single episodes: only these ("S01E05") download */
  wantedEpisodes?: string[];
  /** file name in the torrent -> where playback stopped */
  positions?: Record<string, PlayPosition>;
  /** waits (stopped) until this download's current file is done */
  queuedAfter?: string | null;
}

export interface PlayPosition {
  /** seconds */
  sec: number;
  /** seconds, 0 = unknown */
  len: number;
  /** unix seconds */
  at: number;
}

export interface PlayResult {
  player: "vlc" | "mpv" | "default";
  languageForced: boolean;
  /** resumed from here (seconds) */
  resumedAt: number | null;
}

export interface HealthItem {
  id: "qbittorrent" | "plugins" | "python" | "tmdb" | "opensubtitles" | "player" | "disk" | "data" | "background";
  status: "ok" | "warn" | "error" | "off";
  detail: string;
}

export interface Player {
  kind: "vlc" | "mpv";
  path: string;
}

export interface MainFile {
  index: number;
  name: string;
  size: number;
  progress: number;
  contiguousBytes: number;
  tailDone: boolean;
  path: string | null;
}

export interface DownloadStatus {
  hash: string;
  name: string;
  state: string;
  progress: number;
  dlspeed: number;
  eta: number;
  size: number;
  numSeeds: number;
  /** qBittorrent queue position (1 = first; 0 or less = queueing off) */
  queuePos: number;
  /** this download's own speed limit in bytes/s (0 = none) */
  dlLimit: number;
  paused: boolean;
  complete: boolean;
  meta: DownloadMeta | null;
  mainFile: MainFile | null;
  /** whole torrent done (TV packs: every episode) */
  completeAll: boolean;
  /** TV: episode files being downloaded (or done), in order */
  episodes: (MainFile & { season: number; episode: number })[];
  /** TV: every episode in the torrent, including skipped ones ("S01E05") */
  packEpisodes: string[];
  /** played to the end, complete (TV: every episode): the only kind ever auto-deleted */
  fullyWatched: boolean;
  /** a subtitle in the download's subtitle language came inside the torrent */
  hasBundledSubtitle: boolean;
  /** one downloaded earlier is on disk next to the main file */
  hasSubtitleFile: boolean;
}

export interface Drive {
  /** "D:", or the whole folder when the path has no drive letter */
  name: string;
  /** bytes */
  free: number;
}

export interface DiskSpace {
  /** where finished downloads go; null = unknown */
  save: Drive | null;
  /** where qBittorrent keeps unfinished downloads, if that's another drive */
  unfinished: Drive | null;
}

export interface DownloadsSnapshot {
  items: DownloadStatus[];
  /** free space on the drives downloads use */
  disk: DiskSpace;
  /** qBittorrent's connection: "connected" | "firewalled" | "disconnected" */
  connection: string | null;
}

export interface SeasonInfo {
  number: number;
  name: string;
  episodeCount: number;
  airDate: string | null;
}

export interface Episode {
  season: number;
  episode: number;
  name: string;
  overview: string;
  airDate: string | null;
  runtime: number | null;
  stillUrl: string | null;
}

/** Settings → Phone page */
export interface PhoneStatus {
  enabled: boolean;
  error: string | null;
  /** likely address first */
  links: { url: string; /** SVG */ qr: string }[];
}

export const epKey = (s: number, e: number) => `S${String(s).padStart(2, "0")}E${String(e).padStart(2, "0")}`;

export interface Connected {
  version: string;
  url: string;
}

export interface SearchCategory {
  id: string;
  name: string;
}

export interface SearchPlugin {
  enabled: boolean;
  fullName: string;
  name: string;
  supportedCategories: SearchCategory[];
  url: string;
  version: string;
}

export interface SearchResult {
  descrLink: string;
  fileName: string;
  fileSize: number;
  fileUrl: string;
  nbLeechers: number;
  nbSeeders: number;
  siteUrl: string;
  engineName?: string | null;
  pubDate?: number | null;
}

export interface SearchResults {
  results: SearchResult[];
  status: "Running" | "Stopped" | string;
  total: number;
}

/** Today where you are, as TMDB writes dates ("2026-01-31"); toISOString would give the UTC day. */
export const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Waits. A hidden window's timers can run as rarely as once a minute, so then the backend does the waiting. */
export const delay = (ms: number): Promise<void> =>
  typeof document !== "undefined" && document.hidden ? invoke<void>("wait", { ms }) : new Promise((r) => setTimeout(r, ms));

export const api = {
  tmdbRecommend: (seeds: { id: number; title: string; weight: number }[], exclude: number[], limit: number) =>
    invoke<Recommendation[]>("tmdb_recommend", { seeds, exclude, today: today(), limit }),
  tmdbCollectionNext: (watched: number[], owned: number[]) =>
    invoke<NextPart[]>("tmdb_collection_next", { watched, owned, today: today() }),
  tmdbPerson: (id: number) => invoke<Person>("tmdb_person", { id }),
  tmdbGenres: () => invoke<NamedRef[]>("tmdb_genres"),
  tmdbTonight: (genres: number[], maxRuntime: number | null, page = 1, opts: { since?: string; gem?: boolean; without?: number[] } = {}) =>
    invoke<BrowsePage>("tmdb_tonight", {
      genres: genres.join("|"),
      maxRuntime,
      today: today(),
      page,
      since: opts.since ?? null,
      gem: opts.gem ?? false,
      without: opts.without?.length ? opts.without.join(",") : null,
    }),
  tmdbKeyword: (query: string) => invoke<NamedRef[]>("tmdb_keyword", { query }),
  tmdbBrowse: (genre: number | null, keyword: number | null, page: number, crew?: number[]) =>
    invoke<BrowsePage>("tmdb_browse", { genre, keyword, crew: crew?.length ? crew.join("|") : null, today: today(), page }),
  tmdbGenreAffinity: (seeds: { id: number; title: string; weight: number }[]) =>
    invoke<{ id: number; name: string; score: number }[]>("tmdb_genre_affinity", { seeds }),
  fillMeta: (hash: string, info: DownloadMeta) => invoke<void>("fill_meta", { hash, info }),
  getFeedback: () => invoke<Partial<Feedback>>("get_feedback"),
  saveFeedback: (data: Feedback) => invoke<void>("save_feedback", { data }),
  takeAutoDeleted: () => invoke<string[]>("take_auto_deleted"),
  loadSettings: () => invoke<StoredSettings>("load_settings"),
  connect: (url: string, username: string, password: string | null, rememberPassword: boolean) =>
    invoke<Connected>("connect", { url, username, password, rememberPassword }),
  disconnect: () => invoke<void>("disconnect"),
  listPlugins: () => invoke<SearchPlugin[]>("list_plugins"),
  searchStart: (pattern: string, plugins: string, category: string) =>
    invoke<number>("search_start", { pattern, plugins, category }),
  searchResults: (id: number, offset: number, limit: number) =>
    invoke<SearchResults>("search_results", { id, offset, limit }),
  searchStop: (id: number) => invoke<void>("search_stop", { id }),
  searchDelete: (id: number) => invoke<void>("search_delete", { id }),
  saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
  /** genres/keywords/director/cast/series per movie, cached on disk (taste profile) */
  tmdbFilmFacts: (ids: number[]) => invoke<Record<string, FilmFacts>>("tmdb_film_facts", { ids }),
  /** TMDB matches for imported films, same order (null = not found) */
  tmdbMatchFilms: (films: { title: string; year: number | null }[]) => invoke<(MovieHit | null)[]>("tmdb_match_films", { films }),
  tmdbSearch: (query: string, year?: number) => invoke<{ titles: MovieHit[]; people: PersonHit[] }>("tmdb_search", { query, year: year ?? null }),
  famousTitles: (refresh: boolean) => invoke<MovieHit[]>("famous_titles", { refresh }),
  tmdbMovie: (id: number) => invoke<TmdbItem>("tmdb_movie", { id }),
  tmdbCheck: (key: string, language: string) => invoke<void>("tmdb_check", { key, language }),
  /** after: wait (stopped) until that download's current file is done */
  startDownload: (url: string, downloader: string | null, meta: DownloadMeta, after?: string | null) =>
    invoke<string>("start_download", { url, downloader, meta, after: after ?? null }),
  listDownloads: () => invoke<DownloadsSnapshot>("list_downloads"),
  /** resumes where you stopped unless fromStart */
  playDownload: (hash: string, file?: number, fromStart = false) =>
    invoke<PlayResult>("play_download", { hash, file: file ?? null, fromStart }),
  tmdbTv: (id: number) => invoke<TmdbItem>("tmdb_tv", { id }),
  tmdbSeason: (id: number, season: number) => invoke<Episode[]>("tmdb_season", { id, season }),
  detectPlayer: () => invoke<Player | null>("detect_player"),
  showInFolder: (hash: string) => invoke<void>("show_in_folder", { hash }),
  pauseDownload: (hash: string) => invoke<void>("pause_download", { hash }),
  resumeDownload: (hash: string) => invoke<void>("resume_download", { hash }),
  /** add one more episode from a season pack already in the library */
  wantEpisode: (hash: string, episode: string) => invoke<void>("want_episode", { hash, episode }),
  removeDownload: (hash: string, deleteFiles: boolean) => invoke<void>("remove_download", { hash, deleteFiles }),
  setKeep: (hash: string, keep: boolean) => invoke<void>("set_keep", { hash, keep }),
  fetchSubtitle: (hash: string, file?: number) => invoke<SubtitleFetched>("fetch_subtitle", { hash, file: file ?? null }),
  isPortable: () => invoke<boolean>("is_portable"),
  nextSubtitle: (hash: string, file?: number) =>
    invoke<SubtitleFetched & { reloaded: boolean }>("next_subtitle", { hash, file: file ?? null }),
  opensubsCheck: (apiKey: string, username: string, password: string) =>
    invoke<void>("opensubs_check", { apiKey, username, password }),
  opensubsHasPassword: (username: string) => invoke<boolean>("opensubs_has_password", { username }),
  getWatchlist: () => invoke<WatchItem[]>("get_watchlist"),
  saveWatchlist: (items: WatchItem[]) => invoke<void>("save_watchlist", { items }),
  tmdbDiscover: (from: string | null, to: string, minVotes: number, page = 1) =>
    invoke<MovieHit[]>("tmdb_discover", { from, to, minVotes, page }),
  setupStatus: () => invoke<SetupStatus>("setup_status"),
  startQbittorrent: () => invoke<string>("start_qbittorrent"),
  getStore: <T,>(name: "follows" | "blocklist" | "show_prefs") => invoke<T | null>("get_store", { name }),
  saveStore: (name: "follows" | "blocklist" | "show_prefs", data: unknown) => invoke<void>("save_store", { name, data }),
  tmdbTvFresh: (id: number) => invoke<TmdbItem>("tmdb_tv_fresh", { id }),
  /** false: qBittorrent's torrent queueing is off */
  queueOrder: (hashes: string[]) => invoke<boolean>("queue_order", { hashes }),
  enableQueueing: () => invoke<void>("enable_queueing"),
  setDownloadLimit: (hash: string, limit: number) => invoke<void>("set_download_limit", { hash, limit }),
  watchNow: (hash: string) => invoke<void>("watch_now", { hash }),
  healthCheck: () => invoke<HealthItem[]>("health_check"),
  phoneStatus: () => invoke<PhoneStatus>("phone_status"),
  /** resetKey: phones paired so far stop working */
  phoneSet: (enabled: boolean, resetKey = false) => invoke<PhoneStatus>("phone_set", { enabled, resetKey }),
  /** done null = working on it */
  phoneReply: (id: number, done: boolean | null, text = "") => invoke<void>("phone_reply", { id, done, text }),
  /** true = opened */
  toggleMini: () => invoke<boolean>("toggle_mini"),
};

/** "1:02:05" / "42:10" */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function formatSpeed(bps: number): string {
  return `${formatSize(bps)}/s`;
}

export function formatSize(bytes: number): string {
  if (bytes < 0) return "?";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
