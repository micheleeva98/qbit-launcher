import { useEffect, useMemo, useState } from "react";
import { api, Episode, epKey, formatSize, TmdbItem } from "./api";
import { BLOCKER_LABEL, Hero, RELAX } from "./MovieView";
import { describe, episodeQueries, Prefs, rankEpisodeReleases, Ranked } from "./rank";
import { libraryEpisodes, tvMeta } from "./tv";
import { useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";
import { searchReleases } from "./useReleaseSearch";
import { SearchResult } from "./api";

/** A TV show: seasons, episodes, what you've watched, and downloads per episode or season. */
export default function ShowView({
  id,
  prefs,
  onPrefs,
  onStarted,
}: {
  id: number;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  onStarted: (hash: string) => void;
}) {
  const [show, setShow] = useState<TmdbItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  // which download panel is open: an episode number, "season", or none
  const [panel, setPanel] = useState<number | "season" | null>(null);
  const { items, refresh } = useDownloadsCtx();
  const fb = useFeedbackCtx();
  const [playErr, setPlayErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .tmdbTv(id)
      .then((s) => {
        setShow(s);
        const regular = s.seasons.filter((x) => x.number > 0);
        // start at the first season with unwatched episodes
        const watched = fb.watchedEpisodes(id);
        const firstOpen = regular.find((x) => watched.filter((k) => k.startsWith(epKey(x.number, 0).slice(0, 3))).length < x.episodeCount);
        setSeason((firstOpen ?? regular[0] ?? s.seasons[0])?.number ?? 1);
      })
      .catch((e) => setError(String(e)));
  }, [id]);

  useEffect(() => {
    if (season === null) return;
    setEpisodes(null);
    setPanel(null);
    api.tmdbSeason(id, season).then(setEpisodes).catch((e) => setError(String(e)));
  }, [id, season]);

  const lib = useMemo(() => libraryEpisodes(items, id), [items, id]);
  const watched = new Set(fb.watchedEpisodes(id));
  if (error) return <div className="notice error">{error}</div>;
  if (!show) return <div className="notice muted">Loading…</div>;
  const ref = { id: show.id, title: show.title, posterUrl: show.posterUrl, year: show.year };
  const today = new Date().toISOString().slice(0, 10);

  async function play(k: string) {
    const e = lib.get(k)!;
    setPlayErr(null);
    try {
      await api.playDownload(e.hash, e.fileIndex);
      fb.setEpisodes(ref, [k], true);
      refresh();
    } catch (err) {
      setPlayErr(String(err));
    }
  }

  const seasonInfo = show.seasons.find((s) => s.number === season);
  const seasonKeys = (episodes ?? []).map((e) => epKey(e.season, e.episode));
  const allWatched = seasonKeys.length > 0 && seasonKeys.every((k) => watched.has(k));

  return (
    <>
      <Hero movie={show} />
      <section className="movie-section">
        <div className="season-tabs">
          {show.seasons.map((s) => (
            <button key={s.number} className={`chip ${s.number === season ? "on" : ""}`} onClick={() => setSeason(s.number)}>
              {s.number === 0 ? "Specials" : `Season ${s.number}`}
              <span className="chip-count">
                {seasonKeyCount(watched, s.number)}/{s.episodeCount}
              </span>
            </button>
          ))}
        </div>
        {seasonInfo && (
          <div className="season-head">
            <h2>{seasonInfo.number === 0 ? "Specials" : seasonInfo.name || `Season ${seasonInfo.number}`}</h2>
            <span className="muted small">
              {seasonInfo.episodeCount} episodes{seasonInfo.airDate ? ` · from ${seasonInfo.airDate.slice(0, 4)}` : ""}
            </span>
            <button className="link small" onClick={() => fb.setEpisodes(ref, seasonKeys, !allWatched)}>
              {allWatched ? "Mark season unwatched" : "Mark season watched"}
            </button>
            <button className="secondary" onClick={() => setPanel(panel === "season" ? null : "season")}>
              ⬇ Whole season
            </button>
          </div>
        )}
        {panel === "season" && season !== null && (
          <EpisodeRelease show={show} season={season} episode={null} count={seasonInfo?.episodeCount ?? 0} prefs={prefs} onPrefs={onPrefs} onStarted={onStarted} />
        )}
        {playErr && <div className="error">{playErr}</div>}
        {episodes === null ? (
          <div className="muted small">Loading episodes…</div>
        ) : (
          <div className="episodes">
            {episodes.map((e) => {
              const k = epKey(e.season, e.episode);
              const have = lib.get(k);
              const seen = watched.has(k);
              const aired = !!e.airDate && e.airDate <= today;
              return (
                <div key={k} className={`ep ${seen ? "ep-seen" : ""}`}>
                  <div className="ep-row">
                    {e.stillUrl ? <img className="ep-still" src={e.stillUrl} alt="" loading="lazy" /> : <div className="ep-still noposter">📺</div>}
                    <div className="ep-info">
                      <div className="ep-title">
                        <span className="muted">{e.episode}.</span> {e.name}
                        {seen && <span className="ok small"> ✓ watched</span>}
                      </div>
                      <div className="muted small">
                        {[e.airDate, e.runtime ? `${e.runtime} min` : null].filter(Boolean).join(" · ")}
                        {!aired && " · not aired yet"}
                      </div>
                      {e.overview && <div className="ep-overview small">{e.overview}</div>}
                    </div>
                    <div className="ep-actions">
                      {have?.playable ? (
                        <button className="play-cta small-cta" onClick={() => play(k)}>▶ Play</button>
                      ) : have ? (
                        <span className="muted small">Downloading {Math.round(have.progress * 100)}%</span>
                      ) : aired ? (
                        <button className="secondary" onClick={() => setPanel(panel === e.episode ? null : e.episode)}>
                          {panel === e.episode ? "Close" : "⬇ Find"}
                        </button>
                      ) : null}
                      <button className="link small" onClick={() => fb.setEpisodes(ref, [k], !seen)}>
                        {seen ? "Unwatch" : "Mark watched"}
                      </button>
                    </div>
                  </div>
                  {panel === e.episode && (
                    <EpisodeRelease show={show} season={e.season} episode={e.episode} count={episodes.length} prefs={prefs} onPrefs={onPrefs} onStarted={onStarted} />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

function seasonKeyCount(watched: Set<string>, season: number) {
  const prefix = `S${String(season).padStart(2, "0")}E`;
  return [...watched].filter((k) => k.startsWith(prefix)).length;
}

/** Best single-episode release and best season pack for an episode (or the season). */
function EpisodeRelease({
  show,
  season,
  episode,
  count,
  prefs,
  onPrefs,
  onStarted,
}: {
  show: TmdbItem;
  season: number;
  episode: number | null;
  count: number;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  onStarted: (hash: string) => void;
}) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [running, setRunning] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setResults([]);
    setRunning(true);
    const h = searchReleases(episodeQueries(show, season, episode), (b) => alive && setResults((r) => [...r, ...b]));
    h.done.then(() => alive && setRunning(false)).catch((e) => alive && (setRunning(false), setError(String(e))));
    return () => {
      alive = false;
      h.cancel();
    };
  }, [show.id, season, episode]);

  const out = useMemo(
    () =>
      rankEpisodeReleases(
        results,
        { title: show.title, originalTitle: show.originalTitle, altTitles: show.altTitles, year: show.year, runtime: show.runtime },
        season,
        episode,
        prefs,
        count,
      ),
    [results, prefs, season, episode],
  );

  async function start(r: Ranked, pack: boolean) {
    setStarting(r.fileUrl);
    setError(null);
    try {
      onStarted(await api.startDownload(r.fileUrl, r.engineName ?? null, tvMeta(show, r, season, pack ? null : episode, prefs)));
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(null);
    }
  }

  const single = out.singles[0];
  const pack = out.packs[0];
  const label = episode === null ? `Season ${season}` : epKey(season, episode);
  return (
    <div className="ep-release">
      <div className="muted small">
        {running ? `Searching your plugins for ${label}… ${results.length} results` : `${results.length} results, ${out.matchedCount} match ${label}`}
      </div>
      {error && <div className="error small">{error}</div>}
      {single && (
        <ReleaseRow r={single} label={`Episode ${episode}`} primary busy={starting === single.fileUrl} onStart={() => start(single, false)} />
      )}
      {pack && (
        <ReleaseRow r={pack} label={`Whole season ${season}`} primary={!single} busy={starting === pack.fileUrl} onStart={() => start(pack, true)} />
      )}
      {!running && !single && !pack && (
        <div className="notice-inline">
          {out.matchedCount ? `${out.matchedCount} releases found, none match your preferences.` : "No release found by your plugins."}
          {out.blockers.map((b) => (
            <button key={b.pref} className="secondary relax" onClick={() => onPrefs({ ...prefs, ...RELAX[b.pref] })}>
              Drop “{BLOCKER_LABEL[b.pref](prefs)}” → {b.wouldMatch}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ReleaseRow({ r, label, primary, busy, onStart }: { r: Ranked; label: string; primary: boolean; busy: boolean; onStart: () => void }) {
  return (
    <div className={`best-card ${primary ? "" : "secondary-card"}`}>
      <div className="best-main">
        <div className="best-desc">
          {label}: {describe(r) || "Unknown format"}
        </div>
        <div className="muted small">
          {formatSize(r.fileSize)} · {r.nbSeeders} seeds{r.reasons.length ? ` · ${r.reasons.join(" · ")}` : ""}
        </div>
        <div className="release-name muted small" title={r.fileName}>{r.fileName}</div>
      </div>
      <button className={primary ? "play-cta" : "secondary"} disabled={busy} onClick={onStart}>
        {primary && <span className="play-cta-icon">▶</span>}
        <span>{busy ? "Starting…" : primary ? "Download & play" : "Download season"}</span>
      </button>
    </div>
  );
}
