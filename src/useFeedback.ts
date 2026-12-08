import { createContext, useContext, useEffect, useState } from "react";
import { api, Feedback, MovieHit } from "./api";

export type Rated = Feedback["liked"][number] & { posterUrl?: string | null; year?: number | null };
export interface FeedbackState {
  liked: Rated[];
  disliked: Rated[];
  /** watched outside the app ("Already watched") */
  seen: Rated[];
}

export interface FeedbackCtx {
  data: FeedbackState | null;
  /** hidden from every suggestion row (seen, not interested) */
  hidden: (id: number) => boolean;
  /** marked Seen in the last few seconds: card stays to ask for a rating */
  justSeen: (id: number) => boolean;
  rating: (id: number) => "liked" | "disliked" | null;
  isSeen: (id: number) => boolean;
  like: (m: MovieHit) => void;
  dislike: (m: MovieHit) => void;
  clearRating: (id: number) => void;
  markSeen: (m: MovieHit) => void;
  unsee: (id: number) => void;
  /** forget the movie entirely (seen + rating) */
  undo: (id: number) => void;
  dismissPrompt: (id: number) => void;
}

const noop = () => {};
export const FeedbackContext = createContext<FeedbackCtx>({
  data: null,
  hidden: () => false,
  justSeen: () => false,
  rating: () => null,
  isSeen: () => false,
  like: noop,
  dislike: noop,
  clearRating: noop,
  markSeen: noop,
  unsee: noop,
  undo: noop,
  dismissPrompt: noop,
});
export const useFeedbackCtx = () => useContext(FeedbackContext);

const PROMPT_MS = 10_000;

export function useFeedback(): FeedbackCtx {
  const [data, setData] = useState<FeedbackState | null>(null);
  const [prompt, setPrompt] = useState<number[]>([]);
  useEffect(() => {
    api
      .getFeedback()
      .then((f) => setData({ liked: f.liked ?? [], disliked: f.disliked ?? [], seen: (f as Partial<FeedbackState>).seen ?? [] }))
      .catch(() => setData({ liked: [], disliked: [], seen: [] }));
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
    hidden: (id) =>
      !!data && !prompt.includes(id) && (data.seen.some((x) => x.id === id) || data.disliked.some((x) => x.id === id)),
    justSeen: (id) => prompt.includes(id),
    rating: (id) => (data?.liked.some((x) => x.id === id) ? "liked" : data?.disliked.some((x) => x.id === id) ? "disliked" : null),
    isSeen: (id) => !!data?.seen.some((x) => x.id === id),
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
      update((f) => ({ liked: drop(f.liked, id), disliked: drop(f.disliked, id), seen: drop(f.seen, id) }));
      endPrompt(id);
    },
    dismissPrompt: endPrompt,
  };
}
