import { createContext, useContext, useEffect, useRef, useState } from "react";
import { api, epKey, Settings, TmdbItem } from "./api";
import { t } from "./i18n";
import { downloadEpisode, haveEpisode } from "./tv";
import type { DownloadView } from "./useDownloads";

const CHECK_EVERY_MS = 6 * 3600_000;
const FIRST_CHECK_DELAY_MS = 30_000;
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

/** Followed TV shows, checked for new episodes while the app is open. Alerts are in-app only. */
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

  async function checkAll() {
    const s = settingsRef.current;
    if (running.current || !s?.tmdbKey) return;
    running.current = true;
    setChecking(true);
    try {
      for (const f of dataRef.current.shows) {
        try {
          const show = await api.tmdbTvFresh(f.id);
          const last = show.lastAired;
          const nextAir = show.nextAir ? { key: epKey(show.nextAir.season, show.nextAir.episode), airDate: show.nextAir.airDate } : null;
          const fresh = last ? newEpisodes(f.lastKnown, last) : [];
          const alerts: EpisodeAlert[] = [];
          for (const ep of fresh) {
            const key = epKey(ep.season, ep.episode);
            let note: string | undefined;
            if (f.autoDownload && !haveEpisode(itemsRef.current, f.id, ep.season, ep.episode)) {
              note = await downloadEpisode(show, ep.season, ep.episode, s.prefs, itemsRef.current).catch((e) => t("Download failed: {e}", { e: String(e) }));
            }
            alerts.push({
              id: `${f.id}:${key}`,
              showId: f.id,
              title: show.title,
              posterUrl: show.posterUrl,
              episode: key,
              name: last && ep.episode === last.episode ? last.name : "",
              airDate: last && ep.episode === last.episode ? last.airDate : null,
              at: Date.now(),
              read: false,
              note,
            });
          }
          update((d) => {
            // unfollowed meanwhile: drop the result
            if (!d.shows.some((x) => x.id === f.id)) return d;
            return {
              shows: d.shows.map((x) =>
                x.id === f.id ? { ...x, lastKnown: last ? epKey(last.season, last.episode) : x.lastKnown, nextAir, posterUrl: show.posterUrl ?? x.posterUrl } : x,
              ),
              alerts: [...alerts.filter((a) => !d.alerts.some((o) => o.id === a.id)), ...d.alerts].slice(0, MAX_ALERTS),
            };
          });
        } catch {
          // try again next round
        }
      }
    } finally {
      running.current = false;
      setChecking(false);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    const first = window.setTimeout(checkAll, FIRST_CHECK_DELAY_MS);
    const every = window.setInterval(checkAll, CHECK_EVERY_MS);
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
    checkNow: () => checkAll(),
  };
}
