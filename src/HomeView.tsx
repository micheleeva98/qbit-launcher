import { t } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import { api, epKey, MovieHit, NamedRef, NextPart, Recommendation } from "./api";
import { nextEpisode } from "./tv";
import { useNav } from "./nav";
import { Poster, PosterRow, SuggestionActions } from "./Posters";
import { useFeedbackCtx } from "./useFeedback";
import { useDownloadsCtx } from "./useDownloads";
import { useWatchlistCtx } from "./useWatchlist";
import Tonight from "./Tonight";
import ContinueRow from "./ContinueRow";
import { useStored } from "./stored";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400_000));

const ROWS = [
  { title: "New on digital & Blu-ray", from: 90, minVotes: 20 },
  { title: "Popular on digital & Blu-ray", from: 3 * 365, minVotes: 300 },
];

// Recommendation seeds: how much each signal counts, halving every 90 days.
const WEIGHT = { watched: 1, liked: 1, library: 0.7, watchlist: 0.5, disliked: -0.8 };
const HALF_LIFE_DAYS = 90;
const decay = (atMs: number) => Math.pow(0.5, Math.max(0, Date.now() - atMs) / 86400_000 / HALF_LIFE_DAYS);

export default function HomeView({ hasTmdbKey, onOpenSettings }: { hasTmdbKey: boolean; onOpenSettings: () => void }) {
  const nav = useNav();
  const downloads = useDownloadsCtx();
  const watchlist = useWatchlistCtx();
  // Every row starts from what it showed last time and refreshes in the background.
  const [rows, setRows] = useStored<(MovieHit[] | null)[]>("home.rows", ROWS.map(() => null));
  const [recs, setRecs] = useStored<Recommendation[] | null>("home.recs", null);
  const [recsError, setRecsError] = useState<string | null>(null);
  const [next, setNext] = useStored<NextPart[]>("home.next", []);
  const [genres, setGenres] = useStored<NamedRef[]>("home.genres", []);
  const [shows, setShows] = useStored<(MovieHit & { next: string })[]>("home.shows", []);
  const [genreRows, setGenreRows] = useStored<{ genre: NamedRef; items: MovieHit[] }[]>("home.genreRows", []);
  const fb = useFeedbackCtx();
  const feedback = fb.data;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasTmdbKey) return;
    const today = iso(new Date());
    api.tmdbGenres().then(setGenres).catch(() => {});
    ROWS.forEach((r, i) =>
      api
        .tmdbDiscover(daysAgo(r.from), today, r.minVotes)
        .then((hits) => setRows((x) => x.map((v, j) => (j === i ? hits : v))))
        .catch((e) => setError(String(e))),
    );
  }, [hasTmdbKey]);

  // Seeds from what you watched, downloaded, saved and rated.
  const { seeds, exclude, watched, owned } = useMemo(() => {
    const seeds = new Map<number, { id: number; title: string; weight: number }>();
    const add = (id: number | null | undefined, title: string, w: number, atMs: number) => {
      if (!id) return;
      const weight = w * decay(atMs);
      const cur = seeds.get(id);
      if (!cur || Math.abs(weight) > Math.abs(cur.weight)) seeds.set(id, { id, title, weight });
    };
    const owned: number[] = [];
    const watched: number[] = [];
    for (const d of downloads.items) {
      const m = d.meta;
      if (!m?.tmdbId || m.media === "tv") continue;
      owned.push(m.tmdbId);
      if (m.watchedAt) {
        watched.push(m.tmdbId);
        add(m.tmdbId, m.title, WEIGHT.watched, m.watchedAt * 1000);
      } else add(m.tmdbId, m.title, WEIGHT.library, (m.addedAt ?? 0) * 1000);
    }
    for (const w of watchlist.items) add(w.tmdbId, w.title, WEIGHT.watchlist, w.addedAt);
    for (const s of feedback?.seen ?? []) {
      watched.push(s.id);
      add(s.id, s.title, WEIGHT.watched, s.at);
    }
    for (const l of feedback?.liked ?? []) add(l.id, l.title, WEIGHT.liked, l.at);
    // A thumbs-down overrides any positive signal for that movie.
    for (const l of feedback?.disliked ?? []) seeds.set(l.id, { id: l.id, title: l.title, weight: WEIGHT.disliked * decay(l.at) });
    const exclude = [
      ...owned,
      ...watchlist.items.map((w) => w.tmdbId),
      ...(feedback?.liked ?? []).map((l) => l.id),
      ...(feedback?.disliked ?? []).map((l) => l.id),
      ...(feedback?.seen ?? []).map((l) => l.id),
    ];
    return { seeds: [...seeds.values()], exclude, watched, owned };
  }, [downloads.items, watchlist.items, feedback]);

  // Only refetch when the seed set actually changes (downloads poll every few seconds).
  const seedKey = seeds.map((s) => `${s.id}:${s.weight.toFixed(2)}`).sort().join(",") + "|" + [...exclude].sort().join(",");
  useEffect(() => {
    if (!hasTmdbKey || !feedback) return;
    if (!seeds.some((s) => s.weight > 0)) {
      setRecs([]);
      return;
    }
    let cancelled = false;
    setRecsError(null);
    api
      .tmdbRecommend(seeds, exclude, 20)
      .then((r) => !cancelled && setRecs(r))
      .catch((e) => {
        if (cancelled) return;
        setRecsError(String(e));
        // Keep last time's row if there is one; otherwise stop "Loading…".
        setRecs((cur) => cur ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, seedKey, !!feedback]);

  // "Because you like <genre>": your top genres, best first, popular
  // digital/Blu-ray movies you haven't seen or rejected.
  useEffect(() => {
    if (!hasTmdbKey || !feedback) return;
    const positive = seeds.filter((s) => s.weight > 0);
    if (!positive.length) return setGenreRows([]);
    let cancelled = false;
    api
      .tmdbGenreAffinity(seeds)
      .then(async (top) => {
        const rows = await Promise.all(
          top.slice(0, 4).map(async (g) => {
            const p = await api.tmdbBrowse(g.id, null, 1).catch(() => null);
            return { genre: { id: g.id, name: g.name }, items: (p?.results ?? []).filter((m) => !exclude.includes(m.id)) };
          }),
        );
        if (!cancelled) setGenreRows(rows.filter((r) => r.items.length));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, seedKey, !!feedback]);

  // "Continue your shows": next episode after the last one you watched, if it has aired.
  const tvKey = (feedback?.tv ?? []).map((s) => `${s.id}:${s.episodes.length}`).join(",");
  useEffect(() => {
    if (!hasTmdbKey || !feedback?.tv.length) return setShows([]);
    let cancelled = false;
    const recent = [...feedback.tv].sort((a, b) => b.at - a.at).slice(0, 8);
    Promise.all(
      recent.map(async (s) => {
        const last = [...s.episodes].sort().pop();
        if (!last) return null;
        const [se, ep] = last.slice(1).split("E").map(Number);
        const show = await api.tmdbTv(s.id).catch(() => null);
        if (!show) return null;
        const next = await nextEpisode(show, se, ep).catch(() => null);
        if (!next || s.episodes.includes(epKey(next.season, next.episode))) return null;
        return { id: show.id, media: "tv", title: show.title, originalTitle: show.originalTitle, year: show.year, posterUrl: show.posterUrl, overview: show.overview, popularity: 0, voteCount: 0, next: epKey(next.season, next.episode) };
      }),
    ).then((r) => !cancelled && setShows(r.filter((x): x is NonNullable<typeof x> => !!x)));
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, tvKey]);

  const ownedKey = [...watched, "|", ...owned].join(",");
  useEffect(() => {
    if (!hasTmdbKey || !watched.length) return setNext([]);
    api.tmdbCollectionNext([...new Set(watched)], owned).then(setNext).catch(() => setNext([]));
  }, [hasTmdbKey, ownedKey]);


  if (!hasTmdbKey)
    return (
      <div className="home">
        <h1>{t("What do you want to watch?")}</h1>
        <p>
          {t("First, add your free TMDB key in")} <button className="ghost sm" onClick={onOpenSettings}>{t("Settings")}</button>
        </p>
      </div>
    );

  return (
    <div className="discover">
      <div className="chips">
        {genres.map((g) => (
          <button key={g.id} className="chip" onClick={() => nav.go({ kind: "browse", genre: g })}>{g.name}</button>
        ))}
      </div>
      {error && <div className="error">{error}</div>}
      <ContinueRow />
      <Tonight />

      {shows.length > 0 && (
        <section>
          <h2>{t("Continue your shows")}</h2>
          <div className="row">
            {shows.map((m) => (
              <Poster key={m.id} m={m} sub={t("next {e}", { e: m.next })} />
            ))}
          </div>
        </section>
      )}

      {next.length > 0 && (
        <section>
          <h2>{t("Continue the series")}</h2>
          <div className="row">
            {next.filter((m) => !fb.hidden(m.id)).map((m) => (
              <Poster key={m.id} m={m} sub={t("after {x}", { x: m.after })}>
                <SuggestionActions m={m} />
              </Poster>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2>{t("Recommended for you")}</h2>
        {recsError && <div className="error small">{recsError}</div>}
        {recs === null ? (
          <div className="muted small">{t("Loading…")}</div>
        ) : recs.length === 0 ? (
          recsError ? null :
          <div className="muted small">
            {t("Watch, download or add movies to your watchlist and recommendations will show up here.")}
          </div>
        ) : (
          <div className="row">
            {recs.filter((m) => !fb.hidden(m.id) && (fb.justSeen(m.id) || fb.rating(m.id) !== "liked")).map((m) => (
              <Poster key={m.id} m={m} sub={t("Similar to {x}", { x: m.because })}>
                <SuggestionActions m={m} like />
              </Poster>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2>{t(ROWS[0].title)}</h2>
        <PosterRow items={rows[0]} />
      </section>

      {genreRows.map((r) => (
        <section key={r.genre.id}>
          <h2>
            {t("Because you like {g}", { g: r.genre.name })}
            <button className="ghost xs" onClick={() => nav.go({ kind: "browse", genre: r.genre })}>{t("See all")} →</button>
          </h2>
          <PosterRow items={r.items} />
        </section>
      ))}

      <section>
        <h2>{t(ROWS[1].title)}</h2>
        <PosterRow items={rows[1]} />
      </section>
      <details className="info-note">
        <summary className="muted small">ⓘ {t("How suggestions work")}</summary>
      <p className="muted small">
        {t("Every row only lists movies already released for streaming, digital purchase or Blu-ray (TMDB release dates), so a good-quality release is likely to exist. “✓ Seen” hides a movie everywhere and counts it as watched for recommendations; 👍 means more like this; 👎 / ✕ hides it and steers away from similar ones. Change them in the Watched tab.")}
      </p>
      </details>
    </div>
  );
}
