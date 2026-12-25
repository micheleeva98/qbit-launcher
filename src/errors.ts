// Backend (Rust) error messages are English; show them in the UI language.
// Each pattern matches one message and passes its variable parts along.
import { t } from "./i18n";

type Rule = [RegExp, (m: RegExpMatchArray) => string];

const RULES: Rule[] = [
  [/^Invalid qBittorrent address: (.*)$/s, (m) => t("Invalid qBittorrent address: {e}", { e: m[1] })],
  [/^Can't reach qBittorrent at (.*?)\. Is it running with the Web UI enabled\?$/s, (m) => t("Can't reach qBittorrent at {u}. Is it running with the Web UI enabled?", { u: m[1] })],
  [/^qBittorrent at (.*) didn't answer in time \(busy\?\)$/s, (m) => t("qBittorrent at {u} didn't answer in time (busy?)", { u: m[1] })],
  [/^Wrong username or password$/, () => t("Wrong username or password")],
  [/^qBittorrent banned this IP/, () => t("qBittorrent banned this IP after too many failed logins. Wait or restart qBittorrent.")],
  [/^Not logged in, or the session expired$/, () => t("Not logged in, or the session expired")],
  [/^qBittorrent allows at most 5 running searches/, () => t("qBittorrent allows at most 5 running searches. Stop one first.")],
  [/^qBittorrent rejected the torrent: nothing was added \(duplicate or invalid link\?\)$/, () => t("qBittorrent rejected the torrent: nothing was added (duplicate or invalid link?)")],
  [/^qBittorrent rejected the torrent: (.*)$/s, (m) => t("qBittorrent rejected the torrent: {e}", { e: m[1] })],
  [/^Not connected to qBittorrent$/, () => t("Not connected to qBittorrent")],
  [/^qBittorrent closed: starting it again…$/, () => t("qBittorrent closed: starting it again…")],
  [/^Started qBittorrent, but its Web UI didn't answer: (.*)$/s, (m) => t("Started qBittorrent, but its Web UI didn't answer: {e}", { e: translateError(m[1]) })],
  [/^Download not found in qBittorrent$/, () => t("Download not found in qBittorrent")],
  [/^File not found in this download$/, () => t("File not found in this download")],
  [/^File not found on this PC \(qBittorrent save path: (.*)\)\. Is qBittorrent on another machine\?$/s, (m) => t("File not found on this PC (qBittorrent save path: {p}). Is qBittorrent on another machine?", { p: m[1] })],
  [/^Couldn't start (.*?): (.*)$/s, (m) => t("Couldn't start {p}: {e}", { p: m[1], e: m[2] })],
  [/^Couldn't open (.*?): (.*)$/s, (m) => t("Couldn't open {p}: {e}", { p: m[1], e: m[2] })],
  [/^Not a launcher download$/, () => t("Not a launcher download")],
  [/^No subtitle language chosen for this (movie|download)$/, () => t("No subtitle language chosen for this download")],
  [/^No TMDB id for this download$/, () => t("No TMDB id for this download")],
  [/^Can't tell which episode this file is$/, () => t("Can't tell which episode this file is")],
  [/^OpenSubtitles API key or account missing \(Settings\)$/, () => t("OpenSubtitles API key or account missing (Settings)")],
  [/^OpenSubtitles rejected the API key or login$/, () => t("OpenSubtitles rejected the API key or login")],
  [/^OpenSubtitles daily download limit reached(.*)$/s, (m) => t("OpenSubtitles daily download limit reached{e}", { e: m[1] })],
  [/^No (\w+) subtitles found on OpenSubtitles for this movie$/, (m) => t("No {l} subtitles found on OpenSubtitles for this movie", { l: m[1] })],
  [/^No TMDB API key set \(Settings\)$/, () => t("No TMDB API key set (Settings)")],
  [/^TMDB rejected the API key$/, () => t("TMDB rejected the API key")],
  [/^TMDB rate limit hit, try again in a few seconds$/, () => t("TMDB rate limit hit, try again in a few seconds")],
  [/^Couldn't load recommendations from TMDB, try again in a moment$/, () => t("Couldn't load recommendations from TMDB, try again in a moment")],
  [/^Couldn't change “Start with Windows”: (.*)$/s, (m) => t("Couldn't change “Start with Windows”: {e}", { e: m[1] })],
  [/^The launcher on the PC didn't answer\./, () => t("The launcher on the PC didn't answer. Is it connected to qBittorrent?")],
  [/^Nothing is playing$/, () => t("Nothing is playing")],
  [/^The player doesn't answer$/, () => t("The player doesn't answer")],
  [/^The player didn't move to that screen$/, () => t("The player didn't move to that screen")],
  [/^Couldn't open port (\d+): (.*)$/s, (m) => t("Couldn't open port {p}: {e}", { p: m[1], e: m[2] })],
];

/** qBittorrent's 5 search slots are all taken (`e` is already in the UI language). */
export const isSearchLimit = (e: unknown) => String(e) === t("qBittorrent allows at most 5 running searches. Stop one first.");

export function translateError(msg: string): string {
  for (const [re, f] of RULES) {
    const m = msg.match(re);
    if (m) return f(m);
  }
  return msg;
}
