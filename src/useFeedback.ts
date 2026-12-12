import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, Feedback, MovieHit } from "./api";
import { ImportResult, LbFilm, mergeImport } from "./letterboxd";

export type Rated = Feedback["liked"][number] & {
  posterUrl?: string | null;
  year?: number | null;
  /** Letterboxd stars (0.5–5), when imported */
  stars?: number;
  /** Letterboxd link: set on entries that came from an import */
  lb?: string;
};
export interface FeedbackState {
  liked: Rated[];
  disliked: Rated[];
  /** watched outside the app ("Already watched") */
  seen: Rated[];
  /** TV shows: episodes watched ("S01E03"), whether played here or marked */
  tv: WatchedShow[];
}

export interface WatchedShow {
  id: number;
  title: string;
  posterUrl: string | null;
  year: number | null;
  episodes: string[];
  /** ms, last change */
  at: number;
}

export type ShowRef = { id: number; title: string; posterUrl: string | null; year: number | null };

export interface FeedbackCtx {
  data: FeedbackState | null;
  /** hidden from every suggestion row (seen, not interested) */
  hidden: (id: number) => boolean;
  /** marked Seen in the last few seconds: card stays to ask for a rating */
  justSeen: (id: number) => boolean;
  rating: (id: number) => "liked" | "disliked" | null;
  /** Letterboxd stars, if imported */
  stars: (id: number) => number | null;
  /** merge a Letterboxd import (see letterboxd.ts) and save it */
  importLetterboxd: (matched: { film: LbFilm; hit: MovieHit }[]) => ImportResult | null;
  isSeen: (id: number) => boolean;
  like: (m: MovieHit) => void;
  dislike: (m: MovieHit) => void;
  clearRating: (id: number) => void;
  markSeen: (m: MovieHit) => void;
  unsee: (id: number) => void;
  /** forget the movie entirely (seen + rating) */
  undo: (id: number) => void;
  dismissPrompt: (id: number) => void;
  watchedEpisodes: (showId: number) => string[];
  /** mark (or unmark with on=false) episodes of a show as watched */
  setEpisodes: (show: ShowRef, keys: string[], on: boolean) => void;
}

const noop = () => {};
export const FeedbackContext = createContext<FeedbackCtx>({
  data: null,
  hidden: () => false,
  justSeen: () => false,
  rating: () => null,
  stars: () => null,
  importLetterboxd: () => null,
  isSeen: () => false,
  like: noop,
  dislike: noop,
  clearRating: noop,
  markSeen: noop,
  unsee: noop,
  undo: noop,
  dismissPrompt: noop,
  watchedEpisodes: () => [],
  setEpisodes: noop,
});
export const useFeedbackCtx = () => useContext(FeedbackContext);

const PROMPT_MS = 10_000;

export function useFeedback(): FeedbackCtx {
  const [data, setData] = useState<FeedbackState | null>(null);
  const [prompt, setPrompt] = useState<number[]>([]);
  const latest = useRef(data);
  latest.current = data;
  // Lookups by id: an imported Letterboxd history is thousands of entries.
  const idx = useMemo(() => {
    const ids = (l: Rated[] | undefined) => new Set((l ?? []).map((x) => x.id));
    const stars = new Map<number, number>();
    for (const s of data?.seen ?? []) if (s.stars != null) stars.set(s.id, s.stars);
    return { liked: ids(data?.liked), disliked: ids(data?.disliked), seen: ids(data?.seen), stars };
  }, [data]);
  useEffect(() => {
    api
      .getFeedback()
      .then((f) => {
        const x = f as Partial<FeedbackState>;
        setData({ liked: x.liked ?? [], disliked: x.disliked ?? [], seen: x.seen ?? [], tv: x.tv ?? [] });
      })
      .catch(() => setData({ liked: [], disliked: [], seen: [], tv: [] }));
  }, []);

  const entry = (m: MovieHit): Rated => ({ id: m.id, title: m.title, at: Date.now(), posterUrl: m.posterUrl, year: m.year });
  const drop = (l: Rated[], id: number) => l.filter((x) => x.id !== id);
  const update = (fn: (f: FeedbackState) => FeedbackState) =>
    setData((cur) => {
      if (!cur) return cur;
      const next = fn(cur);
      api.saveFeedback(next as Feedback).catch(() => {});
      return next;
    });
  const endPrompt = (id: number) => setPrompt((p) => p.filter((x) => x !== id));

  return {
    data,
    hidden: (id) => !!data && !prompt.includes(id) && (idx.seen.has(id) || idx.disliked.has(id)),
    justSeen: (id) => prompt.includes(id),
    rating: (id) => (idx.liked.has(id) ? "liked" : idx.disliked.has(id) ? "disliked" : null),
    stars: (id) => idx.stars.get(id) ?? null,
    importLetterboxd: (matched) => {
      const cur = latest.current;
      if (!cur) return null;
      const r = mergeImport(cur, matched);
      latest.current = r.state;
      setData(r.state);
      api.saveFeedback(r.state as Feedback).catch(() => {});
      return r;
    },
    isSeen: (id) => idx.seen.has(id),
    like: (m) => {
      update((f) => ({ ...f, liked: [...drop(f.liked, m.id), entry(m)], disliked: drop(f.disliked, m.id) }));
      endPrompt(m.id);
    },
    dislike: (m) => {
      update((f) => ({ ...f, disliked: [...drop(f.disliked, m.id), entry(m)], liked: drop(f.liked, m.id) }));
      endPrompt(m.id);
    },
    clearRating: (id) => update((f) => ({ ...f, liked: drop(f.liked, id), disliked: drop(f.disliked, id) })),
    markSeen: (m) => {
      update((f) => ({ ...f, seen: [...drop(f.seen, m.id), entry(m)] }));
      setPrompt((p) => [...p, m.id]);
      setTimeout(() => endPrompt(m.id), PROMPT_MS);
    },
    unsee: (id) => {
      update((f) => ({ ...f, seen: drop(f.seen, id) }));
      endPrompt(id);
    },
    undo: (id) => {
      update((f) => ({ ...f, liked: drop(f.liked, id), disliked: drop(f.disliked, id), seen: drop(f.seen, id) }));
      endPrompt(id);
    },
    dismissPrompt: endPrompt,
    watchedEpisodes: (showId) => data?.tv.find((s) => s.id === showId)?.episodes ?? [],
    setEpisodes: (show, keys, on) =>
      update((f) => {
        const cur = f.tv.find((s) => s.id === show.id);
        const set = new Set(cur?.episodes ?? []);
        for (const k of keys) on ? set.add(k) : set.delete(k);
        const entry: WatchedShow = { ...show, episodes: [...set].sort(), at: Date.now() };
        const rest = f.tv.filter((s) => s.id !== show.id);
        return { ...f, tv: entry.episodes.length ? [...rest, entry] : rest };
      }),
  };
}
