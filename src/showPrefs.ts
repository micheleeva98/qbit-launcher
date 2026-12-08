// Audio/subtitle languages remembered per TV show, used for every episode
// (download ranking and Play). Saved in show_prefs.json; the backend reads it on Play.
import { api } from "./api";
import type { Prefs } from "./rank";

export interface ShowLangs {
  audioLanguage?: string;
  subtitleLanguage?: string;
}

let cache: Record<string, ShowLangs> | null = null;
let loading: Promise<Record<string, ShowLangs>> | null = null;

export function loadShowLangs(): Promise<Record<string, ShowLangs>> {
  if (cache) return Promise.resolve(cache);
  loading ??= api
    .getStore<Record<string, ShowLangs>>("show_prefs")
    .then((v) => (cache = v && typeof v === "object" ? v : {}))
    .catch(() => (cache = {}));
  return loading;
}

export async function getShowLangs(id: number): Promise<ShowLangs> {
  return (await loadShowLangs())[String(id)] ?? {};
}

export async function setShowLangs(id: number, langs: ShowLangs): Promise<void> {
  const all = { ...(await loadShowLangs()) };
  all[String(id)] = langs;
  cache = all;
  await api.saveStore("show_prefs", all);
}

/** Global preferences with this show's languages on top. */
export function withShowLangs(prefs: Prefs, langs: ShowLangs): Prefs {
  return {
    ...prefs,
    audioLanguage: langs.audioLanguage || prefs.audioLanguage,
    subtitleLanguage: langs.subtitleLanguage || prefs.subtitleLanguage,
  };
}
