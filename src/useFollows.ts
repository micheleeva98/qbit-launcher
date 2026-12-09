import { createContext, useContext, useEffect, useRef, useState } from "react";
import { api, epKey, Settings, TmdbItem } from "./api";
import { t, tn } from "./i18n";
import { haveEpisode, tryDownloadEpisode } from "./tv";
import { notify, type DownloadView } from "./useDownloads";

const CHECK_EVERY_MS = 6 * 3600_000;
/** Auto-download retries for episodes with no release yet: this often, for this long. */
const RETRY_EVERY_MS = 3600_000;
const PENDING_MAX_MS = 14 * 24 * 3600_000;
const FIRST_CHECK_DELAY_MS = 8_000;
const MAX_ALERTS = 60;

export interface FollowedShow {
  id: number;
  title: string;
  posterUrl: string | null;
  year: number | null;
  /** download new episodes automatically */
  autoDownload: boolean;
  /** latest aired episode already known ("S02E05") */
  lastKnown: string | null;
  /** next scheduled episode, from the last check */
  nextAir?: { key: string; airDate: string | null } | null;
  /** auto-download: aired episodes with no release yet, retried every hour (for up to 14 days) */
  pending?: { key: string; since: number }[];
  followedAt: number;
}

export interface EpisodeAlert {
  /** "<showId>:S02E06" */
  id: string;
  showId: number;
  title: string;
  posterUrl: string | null;
  episode: string;
  name: string;
  airDate: string | null;
  /** ms */
  at: number;
  read: boolean;
  /** what auto-download did, if on */
  note?: string;
}

interface FollowStore {
  shows: FollowedShow[];
  alerts: EpisodeAlert[];
}

export interface FollowsCtx {
  shows: FollowedShow[];
  alerts: EpisodeAlert[];
  unread: number;
  isFollowing: (id: number) => boolean;
  follow: (show: TmdbItem) => void;
  unfollow: (id: number) => void;
  setAuto: (id: number, on: boolean) => void;
  markAllRead: () => void;
  dismiss: (alertId: string) => void;
  checkNow: () => void;
  checking: boolean;
}

const noop = () => {};
export const FollowsContext = createContext<FollowsCtx>({
  shows: [],
  alerts: [],
  unread: 0,
  isFollowing: () => false,
  follow: noop,
  unfollow: noop,
  setAuto: noop,
  markAllRead: noop,
  dismiss: noop,
  checkNow: noop,
  checking: false,
});
export const useFollowsCtx = () => useContext(FollowsContext);

/** Episodes that aired after `known` up to `last` (same season: the gap; new season: from E01), at most 5. */
export function newEpisodes(known: string | null, last: { season: number; episode: number }): { season: number; episode: number }[] {
  const lastKey = epKey(last.season, last.episode);
  if (!known || lastKey <= known) return [];
  const [ks, ke] = known.slice(1).split("E").map(Number);
  const from = ks === last.season ? ke + 1 : 1;
  const out = [];
  for (let e = Math.max(from, last.episode - 4); e <= last.episode; e++) out.push({ season: last.season, episode: e });
  return out;
}

/** Followed TV shows, checked for new episodes while the app is open. Alerts in the 🔔 panel, plus a desktop notification. */
export function useFollows(enabled: boolean, settings: Settings | null, items: DownloadView[]): FollowsCtx {
  const [data, setData] = useState<FollowStore>({ shows: [], alerts: [] });
  const [checking, setChecking] = useState(false);
  const dataRef = useRef(data);
  dataRef.current = data;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const running = useRef(false);

  useEffect(() => {
    api
      .getStore<FollowStore>("follows")
      .then((v) => v && setData({ shows: v.shows ?? [], alerts: v.alerts ?? [] }))
      .catch(() => {});
  }, []);

  function update(fn: (d: FollowStore) => FollowStore) {
    const next = fn(dataRef.current);
    dataRef.current = next;
    setData(next);
    api.saveStore("follows", next).catch(() => {});
  }

  const lastFull = useRef(0);

  /** `full`: look for new episodes of every show (every 6 h). Otherwise only
   * retry auto-downloads still waiting for a release (every hour). */
  async function checkAll(full = true) {
    const s = settingsRef.current;
    if (running.current || !s?.tmdbKey) return;
    running.current = true;
    if (full) {
      lastFull.current = Date.now();
      setChecking(true);
    }
    // new episodes found this round: one desktop notification at the end
    const announced: string[] = [];
    try {
      for (const f of dataRef.current.shows) {
        const now = Date.now();
        const pending = f.autoDownload ? (f.pending ?? []).filter((p) => now - p.since < PENDING_MAX_MS) : [];
        if (!full && !pending.length) continue;
        try {
          const show = full ? await api.tmdbTvFresh(f.id) : await api.tmdbTv(f.id);
          const last = show.lastAired;
          const nextAir = show.nextAir ? { key: epKey(show.nextAir.season, show.nextAir.episode), airDate: show.nextAir.airDate } : null;
          const fresh = full && last ? newEpisodes(f.lastKnown, last) : [];
          const freshKeys = fresh.map((ep) => epKey(ep.season, ep.episode));
          // auto-download: earlier episodes still waiting, then the new ones
          const tryKeys = f.autoDownload ? [...new Set([...pending.map((p) => p.key), ...freshKeys])] : [];
          const notes: Record<string, string> = {};
          const started = new Set<string>();
          const stillPending: { key: string; since: number }[] = [];
          for (const key of tryKeys) {
            const [se, ep] = key.slice(1).split("E").map(Number);
            if (haveEpisode(itemsRef.current, f.id, se, ep)) continue;
            const since = pending.find((p) => p.key === key)?.since ?? now;
            try {
              const r = await tryDownloadEpisode(show, se, ep, s.prefs, itemsRef.current);
              notes[key] = r.note;
              if (r.started) started.add(key);
              else stillPending.push({ key, since });
            } catch (e) {
              notes[key] = t("Download failed: {e}", { e: String(e) });
              stillPending.push({ key, since });
            }
          }
          const alerts: EpisodeAlert[] = fresh.map((ep, i) => ({
            id: `${f.id}:${freshKeys[i]}`,
            showId: f.id,
            title: show.title,
            posterUrl: show.posterUrl,
            episode: freshKeys[i],
            name: last && ep.episode === last.episode ? last.name : "",
            airDate: last && ep.episode === last.episode ? last.airDate : null,
            at: Date.now(),
            read: false,
            note: notes[freshKeys[i]],
          }));
          for (const a of alerts) if (!dataRef.current.alerts.some((o) => o.id === a.id)) announced.push(`${a.title} ${a.episode}`);
          update((d) => {
            // unfollowed meanwhile: drop the result
            if (!d.shows.some((x) => x.id === f.id)) return d;
            const isNew = (id: string) => alerts.some((a) => a.id === id);
            return {
              shows: d.shows.map((x) =>
                x.id === f.id
                  ? {
                      ...x,
                      lastKnown: full && last ? epKey(last.season, last.episode) : x.lastKnown,
                      nextAir: full ? nextAir : x.nextAir,
                      posterUrl: show.posterUrl ?? x.posterUrl,
                      pending: stillPending,
                    }
                  : x,
              ),
              alerts: [
                ...alerts.filter((a) => !d.alerts.some((o) => o.id === a.id)),
                // a retry that found a release: update that episode's alert
                ...d.alerts.map((a) =>
                  a.showId === f.id && started.has(a.episode) && !isNew(a.id) ? { ...a, note: notes[a.episode], read: false, at: Date.now() } : a,
                ),
              ].slice(0, MAX_ALERTS),
            };
          });
        } catch {
          // try again next round
        }
      }
      if (announced.length)
        notify(
          tn(announced.length, "New episode: {x}", "{n} new episodes", { x: announced[0] }),
          announced.length > 1 ? announced.join(", ") : t("Details in the 🔔 alerts."),
        );
    } finally {
      running.current = false;
      setChecking(false);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    const first = window.setTimeout(() => checkAll(true), FIRST_CHECK_DELAY_MS);
    const every = window.setInterval(() => checkAll(Date.now() - lastFull.current >= CHECK_EVERY_MS - 60_000), RETRY_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [enabled]);

  return {
    shows: data.shows,
    alerts: data.alerts,
    unread: data.alerts.filter((a) => !a.read).length,
    checking,
    isFollowing: (id) => data.shows.some((x) => x.id === id),
    follow: (show) =>
      update((d) => ({
        ...d,
        shows: [
          ...d.shows.filter((x) => x.id !== show.id),
          {
            id: show.id,
            title: show.title,
            posterUrl: show.posterUrl,
            year: show.year,
            autoDownload: false,
            // what has aired so far is known: only later episodes alert
            lastKnown: show.lastAired ? epKey(show.lastAired.season, show.lastAired.episode) : null,
            nextAir: show.nextAir ? { key: epKey(show.nextAir.season, show.nextAir.episode), airDate: show.nextAir.airDate } : null,
            followedAt: Date.now(),
          },
        ],
      })),
    // unfollowing stops the checks and clears that show's alerts
    unfollow: (id) => update((d) => ({ shows: d.shows.filter((x) => x.id !== id), alerts: d.alerts.filter((a) => a.showId !== id) })),
    setAuto: (id, on) => update((d) => ({ ...d, shows: d.shows.map((x) => (x.id === id ? { ...x, autoDownload: on } : x)) })),
    markAllRead: () => update((d) => ({ ...d, alerts: d.alerts.map((a) => ({ ...a, read: true })) })),
    dismiss: (alertId) => update((d) => ({ ...d, alerts: d.alerts.filter((a) => a.id !== alertId) })),
    checkNow: () => checkAll(true),
  };
}
