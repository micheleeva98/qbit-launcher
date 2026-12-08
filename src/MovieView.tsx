import { useEffect, useMemo, useState } from "react";
import { api, formatSize, MovieHit, open, TmdbItem } from "./api";
import { LANGUAGE_NAMES } from "./parse";
import { AdvancedKey, Blocker, DEFAULT_ADVANCED, describe, Prefs, rankReleases, Ranked } from "./rank";
import { advancedLabel } from "./PrefsBar";
import { useReleaseSearch } from "./useReleaseSearch";
import { useDownloadsCtx } from "./useDownloads";
import { DownloadCard } from "./LibraryView";
import { useWatchlistCtx } from "./useWatchlist";
import TrailerModal from "./TrailerModal";
import ShowView from "./ShowView";

import { useNav } from "./nav";
import { PosterRow } from "./Posters";
import { useFeedbackCtx } from "./useFeedback";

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
  const [hits, setHits] = useState<MovieHit[] | null>(null);
  const [selected, setSelected] = useState<{ id: number; tv: boolean } | null>(null);
  const selectedId = selected && !selected.tv ? selected.id : null;
  const setSelectedId = (id: number | null, tv = false) => setSelected(id === null ? null : { id, tv });
  const [movie, setMovie] = useState<TmdbItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = target.kind === "query" ? target.q : "";
  useEffect(() => {
    setHits(null);
    setMovie(null);
    setSelectedId(null);
    setError(null);
    if (!hasTmdbKey) return;
    if (target.kind === "id") {
      setHits([]);
      setSelectedId(target.id);
      return;
    }
    const m = /^(.*?)\s+\(?((?:19|20)\d\d)\)?$/.exec(query.trim());
    const [q, year] = m ? [m[1], Number(m[2])] : [query.trim(), undefined];
    // Movies and TV shows; the more popular top hit wins, the rest go under "Not this one?".
    Promise.all([api.tmdbSearchMovies(q, year), api.tmdbSearchTv(q, year).catch(() => [] as MovieHit[])])
      .then(([movies, shows]) => {
        const tv = shows.map((s) => ({ ...s, media: "tv" }));
        const tvFirst = tv.length > 0 && (!movies.length || tv[0].popularity > movies[0].popularity * 1.2);
        const merged: MovieHit[] = [];
        const [a, b] = tvFirst ? [tv, movies] : [movies, tv];
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
          if (a[i]) merged.push(a[i]);
          if (b[i] && i < 3) merged.push(b[i]);
        }
        setHits(merged);
        if (merged.length) setSelectedId(merged[0].id, merged[0].media === "tv");
      })
      .catch((e) => setError(`TMDB search failed: ${e}`));
  }, [target, hasTmdbKey]);

  useEffect(() => {
    if (selectedId === null) return;
    setMovie(null);
    api.tmdbMovie(selectedId).then(setMovie).catch((e) => setError(`TMDB details failed: ${e}`));
  }, [selectedId]);

  if (!hasTmdbKey)
    return (
      <div className="notice">
        A TMDB API key is needed to find movies (free for personal use).{" "}
        <button className="link" onClick={onOpenSettings}>Add it in Settings</button>.
      </div>
    );
  if (error) return <div className="notice error">{error}</div>;
  if (hits === null) return <div className="notice muted">Looking up “{query}” on TMDB…</div>;
  if (!hits.length && target.kind === "query") return <div className="notice">TMDB has no movie or show called “{query}”. Check the spelling, or try the original title.</div>;

  return (
    <div className="movie-page">
      {hits.length > 1 && (
        <div className="candidates">
          <span className="muted small">Not this one?</span>
          {hits.slice(0, 9).map((h) => {
            const tv = h.media === "tv";
            const on = selected?.id === h.id && selected.tv === tv;
            return (
              <button key={`${h.media}-${h.id}`} className={`cand ${on ? "active" : ""}`} onClick={() => setSelectedId(h.id, tv)} title={h.title}>
                {h.posterUrl ? <img src={h.posterUrl} alt="" /> : <div className="noposter">?</div>}
                <span>
                  {tv && <span className="tv-tag">TV</span>}
                  {h.title}
                  {h.year ? ` (${h.year})` : ""}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {selected?.tv ? (
        <ShowView key={selected.id} id={selected.id} prefs={prefs} onPrefs={onPrefs} onStarted={onStarted} />
      ) : !movie ? (
        <div className="notice muted">Loading…</div>
      ) : (
        <>
          <Hero movie={movie} />
          <BestRelease key={movie.id} movie={movie} prefs={prefs} onPrefs={onPrefs} onStarted={onStarted} />
          <Cast movie={movie} />
          {movie.similar.length > 0 && (
            <section className="movie-section">
              <h2>Similar movies</h2>
              <PosterRow items={movie.similar} />
            </section>
          )}
        </>
      )}
    </div>
  );
}

export function Hero({ movie: t }: { movie: TmdbItem }) {
  const tv = t.mediaType === "tv";
  const wl = useWatchlistCtx();
  const onList = wl.has(t.id);
  const [trailer, setTrailer] = useState(false);
  const nav = useNav();
  const fb = useFeedbackCtx();
  const seen = fb.isSeen(t.id);
  const hit = { id: t.id, title: t.title, originalTitle: t.originalTitle, year: t.year, posterUrl: t.posterUrl, overview: "", popularity: 0, voteCount: t.voteCount };
  return (
    <div className="hero" style={t.backdropUrl ? { backgroundImage: `linear-gradient(90deg, #16181cf2 35%, #16181c99), url(${t.backdropUrl})` } : undefined}>
      {t.posterUrl && <img className="poster" src={t.posterUrl} alt="" />}
      <div className="hero-info">
        <h1>
          {t.title} {t.year && <span className="muted">({t.year})</span>}
        </h1>
        {t.originalTitle && t.originalTitle !== t.title && <div className="muted">{t.originalTitle}</div>}
        <div className="meta small">
          {t.certification && <span className="rating">{t.certification}</span>}
          {t.voteCount > 0 && <span>★ {t.voteAverage.toFixed(1)}</span>}
          {t.runtime && <span>{formatRuntime(t.runtime)}</span>}
          {t.genreRefs.map((g) => (
            <button key={g.id} className="chip" disabled={tv} onClick={() => nav.go({ kind: "browse", genre: g })}>{g.name}</button>
          ))}
        </div>
        {t.crew.length > 0 && (
          <div className="crew small">
            {groupCrew(t.crew).map(([job, people]) => (
              <span key={job}>
                <span className="muted">{job}: </span>
                {people.map((c, i) => (
                  <span key={c.id}>
                    {i > 0 && ", "}
                    <button className="link" onClick={() => nav.go({ kind: "person", id: c.id, name: c.name })}>{c.name}</button>
                  </span>
                ))}
              </span>
            ))}
          </div>
        )}
        <p className="overview">{t.overview || <span className="muted">No plot available.</span>}</p>
        <div className="links">
          {t.trailerKey && (
            <button className="secondary" onClick={() => setTrailer(true)}>▶ Trailer</button>
          )}
          {!tv && (<>
          <button className="secondary" onClick={() => (onList ? wl.remove(t.id) : wl.add(t))}>
            {onList ? "✓ On watchlist" : "+ Watchlist"}
          </button>
          <button className="secondary" title="Watched outside the app: no longer suggested, used for recommendations" onClick={() => (seen ? fb.unsee(t.id) : fb.markSeen(hit))}>
            {seen ? "✓ Seen" : "Already watched"}
          </button>
          <button className={`secondary ${fb.rating(t.id) === "liked" ? "on" : ""}`} title="Liked it / more like this" onClick={() => (fb.rating(t.id) === "liked" ? fb.clearRating(t.id) : fb.like(hit))}>👍</button>
          <button className={`secondary ${fb.rating(t.id) === "disliked" ? "on" : ""}`} title="Didn't like it / not interested" onClick={() => (fb.rating(t.id) === "disliked" ? fb.clearRating(t.id) : fb.dislike(hit))}>👎</button>
          </>)}
          <button className="link" onClick={() => open(t.tmdbUrl)}>TMDB</button>
          {t.imdbId && <button className="link" onClick={() => open(`https://www.imdb.com/title/${t.imdbId}/`)}>IMDb</button>}
          {!tv && <button className="link" onClick={() => open(`https://letterboxd.com/tmdb/${t.id}/`)}>Letterboxd</button>}
        </div>
        {t.collectionName && t.collectionId && (
          <div className="small muted">Part of {t.collectionName}</div>
        )}
        {t.keywords.length > 0 && (
          <div className="chips small-chips">
            {t.keywords.map((k) => (
              <button key={k.id} className="chip" disabled={tv} onClick={() => nav.go({ kind: "browse", keyword: k })}>{k.name}</button>
            ))}
          </div>
        )}
        {trailer && t.trailerKey && <TrailerModal videoKey={t.trailerKey} onClose={() => setTrailer(false)} />}
      </div>
    </div>
  );
}

export const BLOCKER_LABEL: Record<Blocker, (p: Prefs) => string> = {
  audioLanguage: (p) => `${LANGUAGE_NAMES[p.audioLanguage] ?? p.audioLanguage} audio`,
  resolution: (p) => `max ${p.resolution}`,
  maxSizeGb: (p) => `max ${p.maxSizeGb} GB`,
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
}: {
  movie: TmdbItem;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  onStarted: (hash: string) => void;
}) {
  const { freeSpace, items } = useDownloadsCtx();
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
    [search.results, movie, prefs],
  );
  const best = out.ranked[0];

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
  const status = search.running
    ? `Searching your plugins… ${unique} results so far`
    : `${unique} results, ${out.matchedCount} are this movie`;

  const nowPlaying = (have.length || pending) && (
    <section className="best now">
      <div className="best-head">
        <h2>{have.some((d) => !d.complete) || pending ? "Downloading" : "In your library"}</h2>
        <span className="muted small">Play starts VLC as soon as enough is downloaded.</span>
      </div>
      {pending && !have.length && <div className="muted">Starting the download…</div>}
      {have.map((d) => (
        <DownloadCard key={d.hash} d={d} highlight={false} compact />
      ))}
      {!another && (
        <button className="link small" onClick={() => setAnother(true)}>
          Download a different release…
        </button>
      )}
    </section>
  );
  if (!searching) return <>{nowPlaying}</>;

  return (
    <>
    {nowPlaying}
    <section className="best">
      <div className="best-head">
        <h2>{have.length ? "Other releases" : "Best release for you"}</h2>
        <span className="muted small">{status}</span>
      </div>

      {search.error && <div className="error">{search.error}</div>}
      {startError && <div className="error">Couldn't start the download: {startError}</div>}

      {best ? (
        <div className="best-card">
          <div className="best-main">
            <div className="best-desc">{describe(best) || "Unknown format"}</div>
            <div className="best-sub muted small">
              {formatSize(best.fileSize)}
              {best.mbps ? ` · ~${best.mbps.toFixed(1)} Mbps (est.)` : ""} · {best.nbSeeders} seeds
              {best.reasons.length ? ` · ${best.reasons.join(" · ")}` : ""}
            </div>
            <div className="release-name muted small" title={best.fileName}>{best.fileName}</div>
          </div>
          <button className="play-cta" disabled={!!starting} onClick={() => start(best)}>
            <span className="play-cta-icon">▶</span>
            <span>
              {starting === best.fileUrl ? "Starting…" : "Download & play"}
              <small>{formatSize(best.fileSize)} · starts early, plays while downloading</small>
            </span>
          </button>
        </div>
      ) : null}
      {best && freeSpace != null && best.fileSize > 0 && best.fileSize + 2e9 > freeSpace ? (
        <div className="warn">
          Not enough disk space: this release is {formatSize(best.fileSize)}, only {formatSize(freeSpace)} free on
          qBittorrent's download drive. Free some space or set a lower Max GB.
        </div>
      ) : null}
      {best ? null : search.running ? (
        <div className="muted">Waiting for results…</div>
      ) : out.matchedCount === 0 ? (
        <div className="notice-inline">
          No release of this movie was found by your plugins
          {unique ? ` (${unique} results were other titles, TV, CAM or had no seeds)` : ""}. Try
          other plugins in qBittorrent, or pick another version above.
        </div>
      ) : (
        <div className="notice-inline">
          {out.matchedCount} releases of this movie were found, but none match your preferences.
          {out.blockers.map((b) => (
            <button key={b.pref} className="secondary relax" onClick={() => onPrefs({ ...prefs, ...RELAX[b.pref] })}>
              Drop “{BLOCKER_LABEL[b.pref](prefs)}” → {b.wouldMatch} match{b.wouldMatch === 1 ? "" : "es"}
            </button>
          ))}
        </div>
      )}

      {prefs.subtitleLanguage !== "none" && best && !best.p.subtitles.includes(prefs.subtitleLanguage) && (
        <div className="muted small">
          Note: no release name mentions {LANGUAGE_NAMES[prefs.subtitleLanguage]} subtitles. They may still be inside the file; names
          often don't list them.
        </div>
      )}

      {out.ranked.length > 1 && (
        <button className="link small" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Hide other releases" : `Show other releases (${out.ranked.length - 1})`}
        </button>
      )}
      {showAll && (
        <table className="alt-table">
          <tbody>
            {out.ranked.slice(1).map((r, i) => (
              <tr key={`${r.fileUrl}-${i}`}>
                <td>
                  <div>{describe(r) || "Unknown format"}</div>
                  <div className="release-name muted small" title={r.fileName}>{r.fileName}</div>
                </td>
                <td className="num">{formatSize(r.fileSize)}</td>
                <td className="num">{r.nbSeeders} seeds</td>
                <td>
                  <button className="secondary" disabled={!!starting} onClick={() => start(r)}>
                    {starting === r.fileUrl ? "…" : "Download"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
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
      <h2>Cast</h2>
      <div className="row">
        {movie.cast.map((c) => (
          <button key={c.id} className="cast-btn" onClick={() => nav.go({ kind: "person", id: c.id, name: c.name })}>
            {c.profileUrl ? <img src={c.profileUrl} alt="" loading="lazy" /> : <div className="noposter">👤</div>}
            <span className="pt">{c.name}</span>
            <span className="muted small">{c.character}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
