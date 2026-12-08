import { invoke } from "@tauri-apps/api/core";

export interface StoredSettings {
  url: string;
  username: string;
  rememberPassword: boolean;
  hasSavedPassword: boolean;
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

export interface AddOptions {
  savePath?: string;
  category?: string;
  stopped?: boolean;
  downloader?: string;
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
  addTorrent: (url: string, options?: AddOptions) => invoke<void>("add_torrent", { url, options }),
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
