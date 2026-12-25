import { day, t, tn } from "./i18n";
import { Icon, IconButton } from "./Icon";
import ScrollRow from "./ScrollRow";
import { ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, formatSize, MovieHit, NamedRef, open, TmdbItem } from "./api";
import { searchAll } from "./findTitle";
import { LANGUAGE_NAMES } from "./parse";
import { AdvancedKey, Blocker, DEFAULT_ADVANCED, describe, Prefs, rankReleases, Ranked } from "./rank";
import { advancedLabel, PrefsAppliedContext } from "./PrefsBar";
import { useReleaseSearch } from "./useReleaseSearch";
import { useBlocklistCtx } from "./useBlocklist";
import { useDownloadsCtx } from "./useDownloads";
import { DownloadCard } from "./LibraryView";
import { useWatchlistCtx } from "./useWatchlist";
import LoadError from "./LoadError";
import TrailerModal from "./TrailerModal";
import ShowView from "./ShowView";
import PersonView from "./PersonView";
import { type Found, foundKey, isTv } from "./titleRank";

import { useNav } from "./nav";
import { FadeImg, PosterRow, WatchedMark } from "./Posters";
import { homeRelease } from "./homeRelease";
import { useWatched } from "./useWatched";
import { useFeedbackCtx } from "./useFeedback";
import { personalize, tasteProfileAll } from "./profile";

/** TMDB's similar movies: half their order, half how well each fits your taste. */
function SimilarRow({ items }: { items: MovieHit[] }) {
  const { data } = useFeedbackCtx();
  const downloads = useDownloadsCtx();
  const watchlist = useWatchlistCtx();
  const [sorted, setSorted] = useState(items);
  useEffect(() => {
    if (!data) return;
    let alive = true;
    // Ordered once per visit: posters shouldn't jump when you rate one.
    tasteProfileAll(downloads.items, watchlist.items, data)
      .then((full) => personalize(items, full, 0.5))
      .then((r) => alive && setSorted(r))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [!!data]);
  return <PosterRow items={sorted} />;
}

type MovieTarget = { kind: "query"; q: string } | { kind: "id"; id: number };

export default function MovieView({
  target,
  prefs,
  onPrefs,
  hasTmdbKey,
  onOpenSettings,
  onStarted,
}: {
  target: MovieTarget;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  hasTmdbKey: boolean;
  onOpenSettings: () => void;
  onStarted: (hash: string) => void;
}) {
  const [hits, setHits] = useState<Found[] | null>(null);
  const [selected, setSelected] = useState<{ id: number; kind: "movie" | "tv" | "person" } | null>(null);
  const selectedId = selected?.kind === "movie" ? selected.id : null;
  const select = (f: Found) => setSelected(f.kind === "person" ? { id: f.person.id, kind: "person" } : { id: f.hit.id, kind: isTv(f.hit) ? "tv" : "movie" });
  const [movie, setMovie] = useState<TmdbItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const watched = useWatched();

  const query = target.kind === "query" ? target.q : "";
  useEffect(() => {
    setHits(null);
    setMovie(null);
    setSelected(null);
    setError(null);
    if (!hasTmdbKey) return;
    if (target.kind === "id") {
      setHits([]);
      setSelected({ id: target.id, kind: "movie" });
      return;
    }
    // Movies, shows and people; the likeliest opens, the rest go under "Not this one?".
    // a newer search (typed again before this one answered) wins
    let alive = true;
    searchAll(query)
      .then((found) => {
        if (!alive) return;
        setHits(found);
        if (found.length) select(found[0]);
      })
      .catch((e) => alive && setError(t("TMDB search failed: {e}", { e: String(e) })));
    return () => {
      alive = false;
    };
  }, [target, hasTmdbKey, attempt]);

  useEffect(() => {
    if (selectedId === null) return;
    setMovie(null);
    let alive = true;
    api
      .tmdbMovie(selectedId)
      .then((m) => alive && setMovie(m))
      .catch((e) => alive && setError(t("TMDB details failed: {e}", { e: String(e) })));
    return () => {
      alive = false;
    };
  }, [selectedId, attempt]);

  if (!hasTmdbKey)
    return (
      <div className="notice">
        {t("A TMDB API key is needed to find movies (free for personal use).")}{" "}
        <button className="ghost sm" onClick={onOpenSettings}>{t("Add it in Settings")}</button>
      </div>
    );
  if (error)
    return (
      <LoadError
        error={error}
        onRetry={() => {
          setError(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  if (hits === null) return <div className="notice muted">{t("Looking up “{q}” on TMDB…", { q: query })}</div>;
  if (!hits.length && target.kind === "query") return <div className="notice">{t("TMDB has no movie or show called “{q}”. Check the spelling, or try the original title.", { q: query })}</div>;

  return (
    <div className="movie-page">
      {hits.length > 1 && (
        <div className="candidates">
          <span className="muted small">{t("Not this one?")}</span>
          {hits.slice(0, 15).map((f) => {
            const person = f.kind === "person";
            const id = person ? f.person.id : f.hit.id;
            const tv = !person && isTv(f.hit);
            const on = selected?.id === id && selected.kind === (person ? "person" : tv ? "tv" : "movie");
            const name = person ? f.person.name : f.hit.title;
            const pic = person ? f.person.profileUrl : f.hit.posterUrl;
            return (
              <button key={foundKey(f)} className={`cand ${on ? "active" : ""}`} onClick={() => select(f)} title={name}>
                {pic ? <img src={pic} alt="" /> : <div className="noposter">?</div>}
                {!person && !tv && watched(id) && <WatchedMark />}
                <span>
                  {tv && <span className="tv-tag">TV</span>}
                  {name}
                  {!person && f.hit.year ? ` (${f.hit.year})` : ""}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {selected?.kind === "person" ? (
        <PersonView key={selected.id} id={selected.id} />
      ) : selected?.kind === "tv" ? (
        <ShowView key={selected.id} id={selected.id} prefs={prefs} onPrefs={onPrefs} onStarted={onStarted} />
      ) : !movie ? (
        <div className="notice muted">{t("Loading…")}</div>
      ) : (
        <>
          <Hero
            movie={movie}
            cta={(actions) => <BestRelease key={movie.id} movie={movie} prefs={prefs} onPrefs={onPrefs} onStarted={onStarted} actions={actions} />}
          />
          <Cast movie={movie} />
          {movie.similar.length > 0 && (
            <section className="movie-section">
              <h2>{t("Similar movies")}</h2>
              <SimilarRow key={movie.id} items={movie.similar} />
            </section>
          )}
          <Credits movie={movie} />
        </>
      )}
    </div>
  );
}

/** Title, plot and actions over the artwork. `cta` puts the page's main action (download, play) in the action row. */
export function Hero({ movie: m, cta }: { movie: TmdbItem; cta?: (actions: ReactNode) => ReactNode }) {
  const tv = m.mediaType === "tv";
  const wl = useWatchlistCtx();
  const onList = wl.has(m.id);
  const [trailer, setTrailer] = useState(false);
  const nav = useNav();
  const fb = useFeedbackCtx();
  const seen = fb.isSeen(m.id);
  const watched = useWatched()(m.id) && !tv;
  const hit = { id: m.id, title: m.title, originalTitle: m.originalTitle, year: m.year, posterUrl: m.posterUrl, overview: "", popularity: 0, voteCount: m.voteCount };
  const actions = (
    <>
      {m.trailerKey && (
        <button className="secondary" onClick={() => setTrailer(true)}>Trailer</button>
      )}
      {!tv && (
        <>
          <button className="secondary" onClick={() => (onList ? wl.remove(m.id) : wl.add(m))}>
            <Icon name={onList ? "check" : "plus"} size={16} /> {onList ? t("On watchlist") : t("Watchlist")}
          </button>
          <span className="hero-rate">
            <IconButton size="md" name="check" on={seen} title={seen ? t("Undo Seen") : t("Already watched: stop suggesting it, and use it for recommendations")} onClick={() => (seen ? fb.unsee(m.id) : fb.markSeen(hit))} />
            <IconButton size="md" name="up" on={fb.rating(m.id) === "liked"} title={t("Liked it / more like this")} onClick={() => (fb.rating(m.id) === "liked" ? fb.clearRating(m.id) : fb.like(hit))} />
            <IconButton size="md" name="down" on={fb.rating(m.id) === "disliked"} title={t("Didn't like it / not interested")} onClick={() => (fb.rating(m.id) === "disliked" ? fb.clearRating(m.id) : fb.dislike(hit))} />
          </span>
        </>
      )}
    </>
  );
  return (
    <div className="hero">
      <HeroArt movie={m} />
      <h1>{m.title}</h1>
      {m.originalTitle && m.originalTitle !== m.title && <div className="muted">{m.originalTitle}</div>}
      <div className="meta">
        {watched && <span className="meta-watched"><Icon name="check" size={15} /> {t("Already watched")}</span>}
        {m.year && <span>{m.year}</span>}
        {m.runtime && <span>{formatRuntime(m.runtime)}</span>}
        {m.certification && <span className="rating">{m.certification}</span>}
        {m.voteCount > 0 && <span>★ {m.voteAverage.toFixed(1)}</span>}
        {m.genreRefs.map((g) => (
          <button key={g.id} className="link" disabled={tv} onClick={() => nav.go({ kind: "browse", genre: g })}>{g.name}</button>
        ))}
      </div>
      <HomeReleaseNote movie={m} />
      <p className="overview">{m.overview || <span className="muted">{t("No plot available.")}</span>}</p>
      {cta ? cta(actions) : <div className="hero-actions">{actions}</div>}
      {trailer && m.trailerKey && <TrailerModal videoKey={m.trailerKey} onClose={() => setTrailer(false)} />}
    </div>
  );
}

/** Says when a movie isn't out on digital or disc yet, with the dates TMDB has. */
function HomeReleaseNote({ movie }: { movie: TmdbItem }) {
  const r = homeRelease(movie);
  if (!r) return null;
  const title = {
    unreleased: t("Not released yet"),
    dated: t("Not out on digital or Blu-ray yet"),
    undated: t("Probably not out on digital or Blu-ray yet"),
  }[r.status];
  const dates = [
    r.status === "unreleased" && r.cinema && t("In cinemas {d}", { d: day(r.cinema) }),
    r.digital && t("Digital {d}", { d: day(r.digital) }),
    r.physical && t("Blu-ray {d}", { d: day(r.physical) }),
    r.status === "undated" && t("TMDB lists no date"),
  ].filter(Boolean);
  return (
    <div className="home-release" title={t("Earliest dates in any country, from TMDB. Releases found before then are often fake or filmed in a cinema.")}>
      <b>{title}</b>
      {dates.length > 0 && <span>{dates.join(" · ")}</span>}
    </div>
  );
}

/** Artwork behind the top of a page; the poster stands in when there's no wide image. */
export function HeroArt({ movie: m }: { movie: Pick<TmdbItem, "backdropUrl" | "posterUrl"> }) {
  const src = m.backdropUrl ?? m.posterUrl;
  if (!src) return null;
  return (
    <div className={`hero-art ${m.backdropUrl ? "" : "from-poster"}`} key={src} aria-hidden="true">
      <FadeImg src={src} />
    </div>
  );
}

/** Who made it, tags and outside links: the reference part, at the end of the page. */
export function Credits({ movie: m }: { movie: TmdbItem }) {
  const nav = useNav();
  const tv = m.mediaType === "tv";
  return (
    <section className="credits">
      {m.crew.length > 0 && (
        <dl className="crew">
          {groupCrew(m.crew).map(([job, people]) => (
            <div key={job}>
              <dt>{t(job)}</dt>
              <dd>
                {people.map((c, i) => (
                  <span key={c.id}>
                    {i > 0 && ", "}
                    <button className="link" onClick={() => nav.go({ kind: "person", id: c.id, name: c.name })}>{c.name}</button>
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {m.collectionName && m.collectionId && <div className="small muted">{t("Part of {c}", { c: m.collectionName })}</div>}
      {m.keywords.length > 0 && <Keywords keywords={m.keywords} tv={tv} />}
      <div className="hero-links">
        <button className="ext-link" onClick={() => open(m.tmdbUrl)}>TMDB ↗</button>
        {m.imdbId && <button className="ext-link" onClick={() => open(`https://www.imdb.com/title/${m.imdbId}/`)}>IMDb ↗</button>}
        {!tv && <button className="ext-link" onClick={() => open(`https://letterboxd.com/tmdb/${m.id}/`)}>Letterboxd ↗</button>}
      </div>
    </section>
  );
}

export const BLOCKER_LABEL: Record<Blocker, (p: Prefs) => string> = {
  audioLanguage: (p) => t("{l} audio", { l: t(LANGUAGE_NAMES[p.audioLanguage] ?? p.audioLanguage) }),
  resolution: (p) => t("max {r}", { r: p.resolution }),
  maxSizeGb: (p) => t("max {n} GB", { n: p.maxSizeGb }),
  ...(Object.fromEntries((Object.keys(DEFAULT_ADVANCED) as AdvancedKey[]).map((k) => [k, (p: Prefs) => advancedLabel(k, p)])) as Record<
    AdvancedKey,
    (p: Prefs) => string
  >),
};
export const RELAX: Record<Blocker, Partial<Prefs>> = {
  audioLanguage: { audioLanguage: "any" },
  resolution: { resolution: "any" },
  maxSizeGb: { maxSizeGb: 0 },
  ...(Object.fromEntries(Object.entries(DEFAULT_ADVANCED).map(([k, v]) => [k, { [k]: v }])) as Record<AdvancedKey, Partial<Prefs>>),
};

function BestRelease({
  movie,
  prefs,
  onPrefs,
  onStarted,
  actions,
}: {
  /** the page's other actions, shown next to the main one */
  actions: ReactNode;
  movie: TmdbItem;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  onStarted: (hash: string) => void;
}) {
  const { disk, items } = useDownloadsCtx();
  const blocklist = useBlocklistCtx();
  // Already downloading/downloaded this movie: show it here with Play, and only search on request.
  const have = items.filter((d) => d.meta?.tmdbId === movie.id && d.meta?.media !== "tv");
  const [justStarted, setJustStarted] = useState<string | null>(null);
  const [another, setAnother] = useState(false);
  const pending = justStarted && !items.some((d) => d.hash === justStarted);
  const searching = (!have.length && !pending) || another;
  const search = useReleaseSearch(searching ? movie : null);
  useEffect(() => {
    setAnother(false);
    setJustStarted(null);
  }, [movie.id]);
  const [showAll, setShowAll] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  const out = useMemo(
    () =>
      rankReleases(
        search.results,
        { title: movie.title, originalTitle: movie.originalTitle, altTitles: movie.altTitles, year: movie.year, runtime: movie.runtime },
        prefs,
      ),
    [search.results, movie, prefs, blocklist.version],
  );
  const best = out.ranked[0];
  // the drive this release doesn't fit on (2 GB to spare), if any
  const full = best && best.fileSize > 0 ? [disk.save, disk.unfinished].find((d) => d && best.fileSize + 2e9 > d.free) : null;

  // Apply in the preferences panel: say whether the pick changed. Already
  // downloading this movie: show the releases for the new preferences too.
  const applied = useContext(PrefsAppliedContext);
  const appliedSeen = useRef(applied);
  const [pickNote, setPickNote] = useState<{ text: string; n: number } | null>(null);
  const lastBest = useRef(best?.fileUrl ?? null);
  useEffect(() => {
    if (applied === appliedSeen.current) {
      lastBest.current = best?.fileUrl ?? null;
      return;
    }
    appliedSeen.current = applied;
    if (have.length && !another) {
      setAnother(true);
      return;
    }
    const before = lastBest.current;
    const now = best?.fileUrl ?? null;
    lastBest.current = now;
    if (!now) setPickNote(null);
    else if (before && before === now) setPickNote({ text: t("Same release: it's still the best match for these preferences."), n: applied });
    else setPickNote({ text: t("Picked again for your new preferences."), n: applied });
  }, [applied, best?.fileUrl]);
  useEffect(() => {
    if (!pickNote) return;
    const id = window.setTimeout(() => setPickNote(null), 8000);
    return () => window.clearTimeout(id);
  }, [pickNote]);
  const block = (r: Ranked) => blocklist.block({ name: r.fileName, reason: "other", title: movie.title, tmdbId: movie.id });

  async function start(r: Ranked) {
    setStarting(r.fileUrl);
    setStartError(null);
    try {
      const hash = await api.startDownload(r.fileUrl, r.engineName ?? null, {
        tmdbId: movie.id,
        title: movie.title,
        year: movie.year,
        posterUrl: movie.posterUrl,
        backdropUrl: movie.backdropUrl,
        runtime: movie.runtime,
        releaseName: r.fileName,
        audioLanguage: prefs.audioLanguage,
        subtitleLanguage: prefs.subtitleLanguage,
        certification: movie.certification,
      });
      setJustStarted(hash);
      setAnother(false);
      setShowAll(false);
      onStarted(hash);
    } catch (e) {
      setStartError(String(e));
    } finally {
      setStarting(null);
    }
  }

  const unique = new Set(search.results.map((r) => `${r.fileName}|${r.fileSize}`)).size;
  const status = search.queued
    ? t("Waiting for a free search slot (other searches are running)…")
    : search.running
    ? t("Searching your plugins… {n} results so far", { n: unique })
    : t("{n} results, {m} are this movie", { n: unique, m: out.matchedCount });

  const nowPlaying = (have.length || pending) && (
    <div className="now">
      {pending && !have.length && <div className="muted">{t("Starting the download…")}</div>}
      {have.map((d) => (
        <DownloadCard key={d.hash} d={d} highlight={false} compact />
      ))}
      <div className="hero-actions">
        {actions}
        {!another && (
          <button className="link small" onClick={() => setAnother(true)}>
            {t("Download a different release…")}
          </button>
        )}
      </div>
    </div>
  );
  if (!searching) return <>{nowPlaying}</>;

  return (
    <>
    {nowPlaying}
    <div className="release">
      <div className="hero-actions">
        {best ? (
          <button className="play-cta" disabled={!!starting} onClick={() => start(best)}>
            <Icon name="play" size={18} />
            {starting === best.fileUrl ? t("Starting…") : t("Download & play")}
          </button>
        ) : (
          search.running && <span className="finding" aria-live="polite">{status}</span>
        )}
        {!nowPlaying && actions}
      </div>

      {search.error && <div className="error">{search.error}</div>}
      {startError && <div className="error">{t("Couldn't start the download: {e}", { e: startError })}</div>}

      {best ? (
        <div key={pickNote?.n ?? 0} className={`release-line ${pickNote ? "just-changed" : ""}`}>
          {pickNote && <div className="pick-note small">{pickNote.text}</div>}
          <div title={best.fileName}>
            <b>{describe(best) || t("Unknown format")}</b>
            <span className="muted">
              {" · "}{formatSize(best.fileSize)} · {tn(best.nbSeeders, "{n} seed", "{n} seeds")}
              {best.reasons.length ? ` · ${best.reasons.join(" · ")}` : ""}
            </span>
          </div>
          <div className="release-links">
            {out.ranked.length > 1 && (
              <button className="link small" onClick={() => setShowAll(!showAll)}>
                {showAll ? t("Hide other releases") : t("Show other releases ({n})", { n: out.ranked.length - 1 })}
              </button>
            )}
            <SkipRelease onSkip={() => block(best)} />
            {search.running && <span className="muted small">{status}</span>}
          </div>
        </div>
      ) : null}
      {best && full ? (
        <div className="warn">
          {t(
            full === disk.unfinished
              ? "Not enough disk space: this release is {a}, only {b} free on {d}, where qBittorrent keeps unfinished downloads. Free some space, set a lower Max GB, or change that folder in qBittorrent's options."
              : "Not enough disk space: this release is {a}, only {b} free on {d}. Free some space or set a lower Max GB.",
            { a: formatSize(best.fileSize), b: formatSize(full.free), d: full.name || t("the download drive") },
          )}
        </div>
      ) : null}
      {best || search.running ? null : out.matchedCount === 0 ? (
        <div className="notice-inline">
          {t("No release of this movie was found by your plugins")}
          {unique ? ` (${t("{n} results were other titles, TV, CAM or had no seeds", { n: unique })})` : ""}.{" "}
          {t("Try other plugins in qBittorrent, or pick another version above.")}
        </div>
      ) : (
        <div className="notice-inline">
          {t("{n} releases of this movie were found, but none match your preferences.", { n: out.matchedCount })}
          {out.blockers.map((b) => (
            <button key={b.pref} className="secondary relax" onClick={() => onPrefs({ ...prefs, ...RELAX[b.pref] })}>
              {t("Drop “{p}”", { p: BLOCKER_LABEL[b.pref](prefs) })} → {tn(b.wouldMatch, "{n} match", "{n} matches")}
            </button>
          ))}
        </div>
      )}

      {prefs.subtitleLanguage !== "none" && best && !best.p.subtitles.includes(prefs.subtitleLanguage) && (
        <div className="muted small">
          {t("Note: no release name mentions {l} subtitles. They may still be inside the file; names often don't list them.", {
            l: t(LANGUAGE_NAMES[prefs.subtitleLanguage] ?? prefs.subtitleLanguage),
          })}
        </div>
      )}

      {showAll && (
        <table className="alt-table">
          <tbody>
            {out.ranked.slice(1).map((r, i) => (
              <tr key={`${r.fileUrl}-${i}`}>
                <td>
                  <div>{describe(r) || t("Unknown format")}</div>
                  <div className="release-name muted small" title={r.fileName}>{r.fileName}</div>
                </td>
                <td className="num">{formatSize(r.fileSize)}</td>
                <td className="num">{tn(r.nbSeeders, "{n} seed", "{n} seeds")}</td>
                <td>
                  <button className="secondary" disabled={!!starting} onClick={() => start(r)}>
                    {starting === r.fileUrl ? "…" : t("Download")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
    </>
  );
}

export function formatRuntime(min: number) {
  const h = Math.floor(min / 60);
  return h ? `${h} h ${String(min % 60).padStart(2, "0")} min` : `${min} min`;
}

const JOB_LABEL: Record<string, string> = {
  Director: "Director",
  Screenplay: "Writers",
  Writer: "Writers",
  Novel: "Novel",
  "Original Music Composer": "Music",
  "Director of Photography": "Photography",
};

function groupCrew(crew: TmdbItem["crew"]): [string, TmdbItem["crew"]][] {
  const out = new Map<string, TmdbItem["crew"]>();
  for (const c of crew) {
    const k = JOB_LABEL[c.job] ?? c.job;
    const list = out.get(k) ?? [];
    if (!list.some((x) => x.id === c.id)) list.push(c);
    out.set(k, list);
  }
  return [...out];
}

function Cast({ movie }: { movie: TmdbItem }) {
  const nav = useNav();
  if (!movie.cast.length) return null;
  return (
    <section className="movie-section">
      <h2>{t("Cast")}</h2>
      <ScrollRow>
        {movie.cast.map((c) => (
          <button key={c.id} className="cast-btn" onClick={() => nav.go({ kind: "person", id: c.id, name: c.name })}>
            {c.profileUrl ? <img src={c.profileUrl} alt="" loading="lazy" /> : <div className="noposter">👤</div>}
            <span className="pt">{c.name}</span>
            <span className="muted small">{c.character}</span>
          </button>
        ))}
      </ScrollRow>
    </section>
  );
}

const KEYWORDS_SHOWN = 8;

/** Keyword tags: one row by default, "+N more" expands the rest. */
function Keywords({ keywords, tv }: { keywords: NamedRef[]; tv: boolean }) {
  const nav = useNav();
  const [all, setAll] = useState(false);
  const shown = all ? keywords : keywords.slice(0, KEYWORDS_SHOWN);
  const more = keywords.length - shown.length;
  return (
    <div className="chips small-chips hero-keywords">
      {shown.map((k) => (
        <button key={k.id} className="chip" disabled={tv} onClick={() => nav.go({ kind: "browse", keyword: k })}>{k.name}</button>
      ))}
      {more > 0 && <button className="chip chip-more" onClick={() => setAll(true)}>{t("+{n} more", { n: more })}</button>}
      {all && keywords.length > KEYWORDS_SHOWN && <button className="chip chip-more" onClick={() => setAll(false)}>{t("Show less")}</button>}
    </div>
  );
}

/** "Not this release": quiet link, asks once, then never picks that release again. */
function SkipRelease({ onSkip }: { onSkip: () => void }) {
  const [ask, setAsk] = useState(false);
  if (!ask)
    return (
      <button className="link small skip-release" title={t("Known bad (fake, broken, out of sync)? Never pick it again")} onClick={() => setAsk(true)}>
        {t("Not this release?")}
      </button>
    );
  return (
    <span className="skip-ask small">
      {t("Skip it and never pick it again?")}
      <button className="ghost xs" onClick={onSkip}>{t("Skip release")}</button>
      <button className="link small" onClick={() => setAsk(false)}>{t("Cancel")}</button>
    </span>
  );
}
