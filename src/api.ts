import { invoke } from "@tauri-apps/api/core";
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
  autoStartQbt: boolean;
  setupDone: boolean;
  /** TV: start downloading the next episode when you play one */
  autoNextEpisode: boolean;
  /** "en", "it" or "" = system */
  uiLanguage: string;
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
  posterUrl: string | null;
  overview: string;
  popularity: number;
  voteCount: number;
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
  watchedAt?: number | null;
  keep?: boolean;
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
}

export interface PlayResult {
  player: "vlc" | "mpv" | "default";
  languageForced: boolean;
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

export const today = () => new Date().toISOString().slice(0, 10);

export const api = {
  tmdbRecommend: (seeds: { id: number; title: string; weight: number }[], exclude: number[], limit: number) =>
    invoke<Recommendation[]>("tmdb_recommend", { seeds, exclude, today: today(), limit }),
  tmdbCollectionNext: (watched: number[], owned: number[]) =>
    invoke<NextPart[]>("tmdb_collection_next", { watched, owned, today: today() }),
  tmdbPerson: (id: number) => invoke<Person>("tmdb_person", { id }),
  tmdbGenres: () => invoke<NamedRef[]>("tmdb_genres"),
  tmdbTonight: (genres: number[], maxRuntime: number | null, page = 1) =>
    invoke<BrowsePage>("tmdb_tonight", { genres: genres.join("|"), maxRuntime, today: today(), page }),
  tmdbBrowse: (genre: number | null, keyword: number | null, page: number) =>
    invoke<BrowsePage>("tmdb_browse", { genre, keyword, today: today(), page }),
  tmdbGenreAffinity: (seeds: { id: number; title: string; weight: number }[]) =>
    invoke<{ id: number; name: string; score: number }[]>("tmdb_genre_affinity", { seeds }),
  fillMeta: (hash: string, info: DownloadMeta) => invoke<void>("fill_meta", { hash, info }),
  getFeedback: () => invoke<Partial<Feedback>>("get_feedback"),
  saveFeedback: (data: Feedback) => invoke<void>("save_feedback", { data }),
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
  tmdbSearchMovies: (query: string, year?: number) =>
    invoke<MovieHit[]>("tmdb_search_movies", { query, year: year ?? null }),
  tmdbMovie: (id: number) => invoke<TmdbItem>("tmdb_movie", { id }),
  tmdbCheck: (key: string, language: string) => invoke<void>("tmdb_check", { key, language }),
  startDownload: (url: string, downloader: string | null, meta: DownloadMeta) =>
    invoke<string>("start_download", { url, downloader, meta }),
  listDownloads: () => invoke<DownloadStatus[]>("list_downloads"),
  playDownload: (hash: string, file?: number) => invoke<PlayResult>("play_download", { hash, file: file ?? null }),
  tmdbSearchTv: (query: string, year?: number) => invoke<MovieHit[]>("tmdb_search_tv", { query, year: year ?? null }),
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
  freeSpace: () => invoke<number | null>("free_space"),
  fetchSubtitle: (hash: string, file?: number) => invoke<SubtitleFetched>("fetch_subtitle", { hash, file: file ?? null }),
  isPortable: () => invoke<boolean>("is_portable"),
  nextSubtitle: (hash: string, file?: number) =>
    invoke<SubtitleFetched & { reloaded: boolean }>("next_subtitle", { hash, file: file ?? null }),
  opensubsCheck: (apiKey: string, username: string, password: string) =>
    invoke<void>("opensubs_check", { apiKey, username, password }),
  opensubsHasPassword: (username: string) => invoke<boolean>("opensubs_has_password", { username }),
  getWatchlist: () => invoke<WatchItem[]>("get_watchlist"),
  saveWatchlist: (items: WatchItem[]) => invoke<void>("save_watchlist", { items }),
  tmdbDiscover: (from: string | null, to: string, minVotes: number) =>
    invoke<MovieHit[]>("tmdb_discover", { from, to, minVotes }),
  setupStatus: () => invoke<SetupStatus>("setup_status"),
  startQbittorrent: () => invoke<string>("start_qbittorrent"),
};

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
