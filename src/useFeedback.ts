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
  like: (m: MovieHit) => void;
  dislike: (m: MovieHit) => void;
  markSeen: (m: MovieHit) => void;
  undo: (id: number) => void;
}

export const FeedbackContext = createContext<FeedbackCtx>({
  data: null,
  hidden: () => false,
  like: () => {},
  dislike: () => {},
  markSeen: () => {},
  undo: () => {},
});
export const useFeedbackCtx = () => useContext(FeedbackContext);

export function useFeedback(): FeedbackCtx {
  const [data, setData] = useState<FeedbackState | null>(null);
  useEffect(() => {
    api
      .getFeedback()
      .then((f) => setData({ liked: f.liked ?? [], disliked: f.disliked ?? [], seen: (f as Partial<FeedbackState>).seen ?? [] }))
      .catch(() => setData({ liked: [], disliked: [], seen: [] }));
  }, []);

  const entry = (m: MovieHit): Rated => ({ id: m.id, title: m.title, at: Date.now(), posterUrl: m.posterUrl, year: m.year });
  const without = (f: FeedbackState, id: number): FeedbackState => ({
    liked: f.liked.filter((x) => x.id !== id),
    disliked: f.disliked.filter((x) => x.id !== id),
    seen: f.seen.filter((x) => x.id !== id),
  });
  const update = (fn: (f: FeedbackState) => FeedbackState) =>
    setData((cur) => {
      if (!cur) return cur;
      const next = fn(cur);
      api.saveFeedback(next as Feedback).catch(() => {});
      return next;
    });

  return {
    data,
    hidden: (id) => !!data && (data.seen.some((x) => x.id === id) || data.disliked.some((x) => x.id === id)),
    // 👍 keeps "seen" (you can like something you watched elsewhere)
    like: (m) =>
      update((f) => {
        const seen = f.seen.some((x) => x.id === m.id);
        const w = without(f, m.id);
        return { ...w, liked: [...w.liked, entry(m)], seen: seen ? [...w.seen, entry(m)] : w.seen };
      }),
    dislike: (m) => update((f) => ({ ...without(f, m.id), disliked: [...without(f, m.id).disliked, entry(m)] })),
    markSeen: (m) =>
      update((f) => {
        const liked = f.liked.some((x) => x.id === m.id);
        const w = without(f, m.id);
        return { ...w, seen: [...w.seen, entry(m)], liked: liked ? [...w.liked, entry(m)] : w.liked };
      }),
    undo: (id) => update((f) => without(f, id)),
  };
}
