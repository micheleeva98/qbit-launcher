import { t } from "./i18n";
import ScrollRow from "./ScrollRow";
import { useEffect, useMemo, useState } from "react";
import { api, epKey, MovieHit, NamedRef, NextPart, Recommendation, TmdbItem, today } from "./api";
import { nextEpisode } from "./tv";
import { Target, useNav } from "./nav";
import { Poster, PosterRow, SkeletonRow, SuggestionActions } from "./Posters";
import { useFeedbackCtx } from "./useFeedback";
import { useDownloadsCtx } from "./useDownloads";
import { useWatchlistCtx } from "./useWatchlist";
import Tonight from "./Tonight";
import { formatRuntime, HeroArt } from "./MovieView";
import ContinueRow from "./ContinueRow";
import { continueEntries } from "./continue";
import { continueKey, dismissContinue, isDismissed, useDismissed } from "./dismissed";
import { Icon, IconButton } from "./Icon";
import { useStored } from "./stored";
import { buildTaste } from "./taste";
import { currentSeason } from "./seasons";
import { fillPages } from "./fill";
import { directorPicks, FullTaste, personalize, tasteProfileAll } from "./profile";
import { countShown, resting } from "./ignored";

import { CATEGORIES } from "./BrowseView";

const daysAgo = (n: number) => today(new Date(Date.now() - n * 86400_000));

const ROWS = [CATEGORIES.new, CATEGORIES.popular];

/** A row title that opens the whole list as its own page. */
function RowTitle({ title, to }: { title: string; to: Target }) {
  const nav = useNav();
  return (
    <h2>
      <button className="row-title" title={t("See all")} onClick={() => nav.go(to)}>{title}</button>
      <button className="ghost xs" onClick={() => nav.go(to)}>{t("See all")} →</button>
    </h2>
  );
}

/** Today's movie on top of Home: one of the first few suggestions, a different one each day. */
function Featured({ items, because }: { items: MovieHit[] | null; because: boolean }) {
  const nav = useNav();
  const fb = useFeedbackCtx();
  const wl = useWatchlistCtx();
  const pool = (items ?? []).filter((m) => !fb.hidden(m.id) && m.posterUrl).slice(0, 7);
  const hit = pool.length ? pool[Math.floor(Date.now() / 86400_000) % pool.length] : null;
  // what it showed last time, until the details arrive
  const [movie, setMovie] = useStored<TmdbItem | null>("home.featured", null);
  useEffect(() => {
    if (!hit || movie?.id === hit.id) return;
    let alive = true;
    api.tmdbMovie(hit.id).then((m) => alive && setMovie(m)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [hit?.id]);
  if (!movie || (hit && fb.hidden(movie.id))) return null;
  const onList = wl.has(movie.id);
  const reason = because ? (hit as Recommendation | null)?.because : null;
  return (
    <section className="hero featured">
      <HeroArt movie={movie} />
      <h1>{movie.title}</h1>
      <div className="meta">
        {movie.year && <span>{movie.year}</span>}
        {movie.runtime && <span>{formatRuntime(movie.runtime)}</span>}
        {movie.voteCount > 0 && <span>★ {movie.voteAverage.toFixed(1)}</span>}
        {reason && hit?.id === movie.id && <span>{t("Similar to {x}", { x: reason })}</span>}
      </div>
      <p className="overview">{movie.overview}</p>
      <div className="hero-actions">
        <button className="play-cta" onClick={() => nav.go({ kind: "id", id: movie.id })}>{t("Open")}</button>
        <button className="secondary" onClick={() => (onList ? wl.remove(movie.id) : wl.add(movie))}>
          <Icon name={onList ? "check" : "plus"} size={16} /> {onList ? t("On watchlist") : t("Watchlist")}
        </button>
      </div>
    </section>
  );
}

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
  const [shows, setShows] = useStored<(MovieHit & { next: string; at?: number })[]>("home.shows", []);
  const [genreRows, setGenreRows] = useStored<{ genre: NamedRef; items: MovieHit[] }[]>("home.genreRows", []);
  const fb = useFeedbackCtx();
  const feedback = fb.data;
  const dismissed = useDismissed();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasTmdbKey) return;
    api.tmdbGenres().then(setGenres).catch(() => {});
  }, [hasTmdbKey]);
  // Rows skip what you've seen, reading more pages so they stay full.
  const feedbackReady = !!fb.data;
  useEffect(() => {
    if (!hasTmdbKey || !feedbackReady) return;
    const to = today();
    let cancelled = false;
    ROWS.forEach((r, i) =>
      fillPages((p) => api.tmdbDiscover(daysAgo(r.from), to, r.minVotes, p).catch((e) => (p === 1 && setError(String(e)), null)), (m) => !fb.hidden(m.id))
        .then((hits) => !cancelled && setRows((x) => x.map((v, j) => (j === i ? hits : v))))
        .catch(() => {}),
    );
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, feedbackReady]);

  // Seasonal row (Christmas in December, Halloween in October…): the
  // keyword's most popular movies out on digital/Blu-ray.
  const season = currentSeason();
  const [seasonal, setSeasonal] = useStored<{ key: string; keyword: NamedRef; items: MovieHit[] } | null>("home.season", null);
  useEffect(() => {
    if (!hasTmdbKey || !season) return setSeasonal(null);
    let cancelled = false;
    (async () => {
      const found = await api.tmdbKeyword(season.keyword);
      const kw = found.find((k) => k.name.toLowerCase() === season.keyword) ?? found[0];
      if (!kw) return;
      const items = await fillPages((p) => api.tmdbBrowse(null, kw.id, p).then((x) => x.results), (m) => !fb.hidden(m.id), 30);
      if (!cancelled) setSeasonal({ key: season.key, keyword: kw, items });
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, season?.key, feedbackReady]);

  // Seeds from what you watched, downloaded, saved and rated.
  const { seeds, exclude, watched, owned } = useMemo(
    () => buildTaste(downloads.items, watchlist.items, feedback),
    [downloads.items, watchlist.items, feedback],
  );

  // Only refetch when the seed set actually changes (downloads poll every few seconds).
  const seedKey = useMemo(
    () => seeds.map((s) => `${s.id}:${s.weight.toFixed(2)}`).sort().join(",") + "|" + [...exclude].sort().join(",") + "|" + today(),
    [seeds, exclude],
  );
  // Your whole-history taste (first time: a minute or two to read it).
  const [full, setFull] = useState<FullTaste | null>(null);
  useEffect(() => {
    if (!hasTmdbKey || !feedback) return;
    let cancelled = false;
    tasteProfileAll(downloads.items, watchlist.items, feedback)
      .then((f) => !cancelled && setFull(f))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, seedKey, !!feedback]);

  // Recommended: seeds picked across your genres from the whole history,
  // re-ordered by how well each film fits you. Until the profile is ready,
  // last time's row (or a quick one from your strongest films) shows.
  useEffect(() => {
    if (!hasTmdbKey || !feedback) return;
    const use = full?.seeds.length ? full.seeds : seeds;
    if (!use.some((s) => s.weight > 0)) {
      setRecs([]);
      return;
    }
    if (!full && recs?.length) return; // keep the cached row until the full profile is in
    let cancelled = false;
    setRecsError(null);
    api
      // More than the row shows, so your taste also decides which ones make it.
      .tmdbRecommend(use, exclude, 60)
      .then(async (r) => {
        if (cancelled) return;
        const ordered = full ? await personalize(r, full).catch(() => r) : r;
        if (cancelled) return;
        const rest = resting();
        const row = [...ordered.filter((m) => !rest.has(m.id)), ...ordered.filter((m) => rest.has(m.id))].slice(0, 30);
        if (full) countShown(row.slice(0, 8).map((m) => m.id));
        setRecs(row);
      })
      .catch((e) => {
        if (cancelled) return;
        setRecsError(String(e));
        // Keep last time's row if there is one; otherwise stop "Loading…".
        setRecs((cur) => cur ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, seedKey, !!feedback, full]);

  // "Because you like <genre>": the genres your whole history rates highest,
  // popular digital/Blu-ray movies you haven't seen, ordered by fit.
  useEffect(() => {
    if (!hasTmdbKey || !full) return;
    const top = full.profile.topGenres.map((id) => ({ id, name: full.profile.names.get(`g${id}`)?.name ?? "" }));
    if (!top.length) return setGenreRows([]);
    let cancelled = false;
    const skip = new Set(exclude);
    Promise.all(
      top.map(async (g) => {
        const items = await fillPages((p) => api.tmdbBrowse(g.id, null, p).then((x) => x.results), (m) => !skip.has(m.id), 30);
        return { genre: g, items: await personalize(items, full).catch(() => items) };
      }),
    )
      .then((rows) => !cancelled && setGenreRows(rows.filter((r) => r.items.length)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, full]);

  // "From directors you rate highly": a few of them each day.
  const [byDirector, setByDirector] = useStored<Recommendation[]>("home.directors", []);
  useEffect(() => {
    if (!hasTmdbKey || !full) return;
    let cancelled = false;
    directorPicks(full, new Set(exclude), today())
      .then((r) => !cancelled && setByDirector(r))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, full]);
  const directorRow = byDirector.filter((m) => !fb.hidden(m.id));

  // Popularity rows (new, popular, seasonal) re-ordered by fit too.
  const [fitted, setFitted] = useState<Record<string, MovieHit[]>>({});
  const rowsKey = [...rows, seasonal?.items ?? null].map((r) => (r ?? []).map((m) => m.id).join(",")).join("|");
  useEffect(() => {
    if (!full) return;
    let cancelled = false;
    const lists: [string, MovieHit[] | null][] = [["0", rows[0]], ["1", rows[1]], ["season", seasonal?.items ?? null]];
    Promise.all(lists.map(async ([k, l]) => [k, l ? await personalize(l, full).catch(() => l) : null] as const)).then((done) => {
      if (cancelled) return;
      const next: Record<string, MovieHit[]> = {};
      for (const [k, l] of done) if (l) next[k] = l;
      setFitted(next);
    });
    return () => {
      cancelled = true;
    };
  }, [full, rowsKey]);
  const fit = (k: string, l: MovieHit[] | null) => {
    const f = fitted[k];
    return l && f && f.length === l.length ? f : l;
  };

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
        return { id: show.id, media: "tv", title: show.title, originalTitle: show.originalTitle, year: show.year, posterUrl: show.posterUrl, overview: show.overview, popularity: 0, voteCount: 0, next: epKey(next.season, next.episode), at: s.at };
      }),
    ).then((r) => !cancelled && setShows(r.filter((x): x is NonNullable<typeof x> => !!x)));
    return () => {
      cancelled = true;
    };
  }, [hasTmdbKey, tvKey]);

  // a show whose episode is already waiting in "Continue watching" isn't listed twice
  const continuing = new Set(continueEntries(downloads.items).filter((e) => e.ep).map((e) => e.d.meta?.tmdbId));
  const liveShows = shows.filter((m) => !continuing.has(m.id) && !isDismissed(dismissed, continueKey("tv", m.id), m.at ?? 0));

  const ownedKey = [...watched, "|", ...owned].join(",");
  useEffect(() => {
    if (!hasTmdbKey || !watched.length) return setNext([]);
    // Series you liked first, then the ones you watched most recently.
    const byAt = (l: { id: number; at: number }[]) => [...l].sort((a, b) => b.at - a.at).map((x) => x.id);
    const mine = new Set(watched);
    const order = [...byAt(feedback?.liked ?? []), ...byAt(feedback?.seen ?? []), ...watched];
    api.tmdbCollectionNext([...new Set(order)].filter((id) => mine.has(id)), owned).then(setNext).catch(() => setNext([]));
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
      <Featured items={recs ?? rows[1]} because={!!recs?.length} />
      {genres.length > 0 && (
        <ScrollRow id="genres" className="chip-row">
          {genres.map((g) => (
            <button key={g.id} className="chip" onClick={() => nav.go({ kind: "browse", genre: g })}>{g.name}</button>
          ))}
        </ScrollRow>
      )}
      {error && <div className="error">{error}</div>}
      <ContinueRow />
      {liveShows.length > 0 && (
        <section>
          <h2>{t("Continue your shows")}</h2>
          <ScrollRow>
            {liveShows.map((m) => (
              <Poster key={m.id} m={m} sub={t("next {e}", { e: m.next })}>
                <span className="cw-dismiss">
                  <IconButton name="x" title={t("Don't continue this show: remove it from this row until you play it again")} onClick={() => dismissContinue(continueKey("tv", m.id))} />
                </span>
              </Poster>
            ))}
          </ScrollRow>
        </section>
      )}

      <Tonight />

      <section>
        <h2>{t("Recommended for you")}</h2>
        {recsError && <div className="error small">{recsError}</div>}
        {recs === null ? (
          <SkeletonRow />
        ) : recs.length === 0 ? (
          recsError ? null :
          <div className="muted small">
            {t("Watch, download or add movies to your watchlist and recommendations will show up here.")}
          </div>
        ) : (
          <ScrollRow>
            {recs.filter((m) => !fb.hidden(m.id) && (fb.justSeen(m.id) || fb.rating(m.id) !== "liked")).map((m) => (
              <Poster key={m.id} m={m} sub={t("Similar to {x}", { x: m.because })}>
                <SuggestionActions m={m} like />
              </Poster>
            ))}
          </ScrollRow>
        )}
      </section>

      <section>
        <RowTitle title={t(ROWS[1].title)} to={{ kind: "category", cat: "popular" }} />
        <PosterRow items={fit("1", rows[1])} />
      </section>

      <section>
        <RowTitle title={t(ROWS[0].title)} to={{ kind: "category", cat: "new" }} />
        <PosterRow items={fit("0", rows[0])} />
      </section>

      {season && (
        <section className="seasonal">
          {seasonal?.key === season.key ? (
            <RowTitle title={t(season.title)} to={{ kind: "browse", keyword: seasonal.keyword }} />
          ) : (
            <h2>{t(season.title)}</h2>
          )}
          <PosterRow items={seasonal?.key === season.key ? fit("season", seasonal.items) : null} />
        </section>
      )}

      {next.length > 0 && (
        <section>
          <h2>{t("Continue the series")}</h2>
          <ScrollRow>
            {next.filter((m) => !fb.hidden(m.id)).map((m) => (
              <Poster key={m.id} m={m} sub={t("after {x}", { x: m.after })}>
                <SuggestionActions m={m} />
              </Poster>
            ))}
          </ScrollRow>
        </section>
      )}

      {directorRow.length >= 3 && (
        <section>
          <h2>{t("From directors you rate highly")}</h2>
          <ScrollRow>
            {directorRow.map((m) => (
              <Poster key={m.id} m={m} sub={t("Directed by {x}", { x: m.because })}>
                <SuggestionActions m={m} like />
              </Poster>
            ))}
          </ScrollRow>
        </section>
      )}

      {genreRows.map((r) => (
        <section key={r.genre.id}>
          <RowTitle title={t("Because you like {g}", { g: r.genre.name })} to={{ kind: "browse", genre: r.genre }} />
          <PosterRow items={r.items} />
        </section>
      ))}

      <details className="info-note">
        <summary className="muted small">ⓘ {t("How suggestions work")}</summary>
      <p className="muted small">
        {t("Every row only lists movies already released for streaming, digital purchase or Blu-ray (TMDB release dates), so a good-quality release is likely to exist. “✓ Seen” hides a movie everywhere and counts it as watched for recommendations; 👍 means more like this; 👎 / ✕ hides it and steers away from similar ones. Change them in the Watched tab.")}
      </p>
      </details>
    </div>
  );
}
