import { useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";

/** Has this movie been watched: marked as seen, or played to the end from the library. */
export function useWatched(): (id: number) => boolean {
  const fb = useFeedbackCtx();
  const { items } = useDownloadsCtx();
  return (id) => fb.isSeen(id) || items.some((d) => d.meta?.tmdbId === id && d.meta.media !== "tv" && !!d.meta.watchedAt);
}
