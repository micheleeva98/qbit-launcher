import { invoke } from "@tauri-apps/api/core";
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
  addStopped: boolean;
  preferredLanguages: string[];
  hideCam: boolean;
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
}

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

export const api = {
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
  addTorrent: (url: string, downloader?: string | null) => invoke<void>("add_torrent", { url, downloader }),
  tmdbLookup: (title: string, year: number | undefined, isTv: boolean) =>
    invoke<TmdbItem | null>("tmdb_lookup", { title, year: year ?? null, isTv }),
  tmdbCheck: (key: string, language: string) => invoke<void>("tmdb_check", { key, language }),
};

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
