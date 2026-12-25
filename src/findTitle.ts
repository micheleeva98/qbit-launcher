import { api, type MovieHit } from "./api";
import { type Found, isTv, type KnownTitle, type Live, prepare, rankTitles, toAsk } from "./titleRank";

/** Titles most people look for, kept on disk by the backend: they answer at once, half-typed or misspelled. */
let known: KnownTitle[] = [];
export const knownTitles = () => known;

/** Load the list from disk; `refresh` also fetches it when it's missing or old. */
export async function loadKnown(refresh: boolean): Promise<void> {
  const hits = await api.famousTitles(refresh);
  if (hits.length) known = prepare(hits);
}

/** Everything TMDB has for a text. Fails only if none of the questions got an answer. */
export async function askTmdb(text: string): Promise<Live> {
  const answers = await Promise.allSettled(toAsk(text).map((a) => api.tmdbSearch(a.query, a.year)));
  const ok = answers.flatMap((a) => (a.status === "fulfilled" ? [a.value] : []));
  if (!ok.length) throw (answers[0] as PromiseRejectedResult).reason;
  return { titles: ok.flatMap((a) => a.titles), people: ok.flatMap((a) => a.people) };
}

/** Movies, shows and people for what was typed, the likeliest first. */
export async function searchAll(text: string): Promise<Found[]> {
  return rankTitles(text, known, await askTmdb(text));
}

/** Only the movies. */
export async function searchMovies(text: string): Promise<MovieHit[]> {
  return (await searchAll(text)).flatMap((f) => (f.kind === "title" && !isTv(f.hit) ? [f.hit] : []));
}
