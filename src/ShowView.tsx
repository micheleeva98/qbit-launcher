import { Icon } from "./Icon";
import { day, t, tn } from "./i18n";
import { formatDuration } from "./ready";
import { DownloadCard, LibCtx } from "./LibraryView";
import { ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { LANGUAGE_NAMES } from "./parse";
import { getShowLangs, setShowLangs, ShowLangs, withShowLangs } from "./showPrefs";
import { useFollowsCtx } from "./useFollows";
import { useBlocklistCtx } from "./useBlocklist";
import { api, Episode, epKey, formatSize, TmdbItem, today } from "./api";
import LoadError from "./LoadError";
import { BLOCKER_LABEL, Credits, Hero, RELAX } from "./MovieView";
import { describe, episodeQueries, Prefs, rankEpisodeReleases, Ranked } from "./rank";
import { libraryEpisodes, packWith, queueNextEpisode, tvMeta } from "./tv";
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
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setError(null);
    setAttempt((n) => n + 1);
  };
  const [season, setSeason] = useState<number | null>(null);
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  // which download panel is open: an episode number, "season", or none
  const [panel, setPanel] = useState<number | "season" | null>(null);
  const { items, refresh } = useDownloadsCtx();
  const fb = useFeedbackCtx();
  const [playErr, setPlayErr] = useState<string | null>(null);
  const [playInfo, setPlayInfo] = useState<string | null>(null);
  const [langs, setLangs] = useState<ShowLangs>({});
  const libCtx = useContext(LibCtx);
  useEffect(() => {
    setLangs({});
    let alive = true;
    getShowLangs(id).then((l) => alive && setLangs(l));
    return () => {
      alive = false;
    };
  }, [id]);
  const showPrefs = withShowLangs(prefs, langs);
  const saveLangs = (l: ShowLangs) => {
    setLangs(l);
    setShowLangs(id, l).catch(() => {});
  };

  useEffect(() => {
    // another show opened from this page: start clean (no old season or error)
    setShow(null);
    setError(null);
    setSeason(null);
    setEpisodes(null);
    let alive = true;
    api
      .tmdbTv(id)
      .then((s) => {
        if (!alive) return;
        setShow(s);
        const regular = s.seasons.filter((x) => x.number > 0);
        // start at the first season with unwatched episodes
        const watched = fb.watchedEpisodes(id);
        const firstOpen = regular.find((x) => watched.filter((k) => k.startsWith(epKey(x.number, 0).slice(0, 3))).length < x.episodeCount);
        setSeason((firstOpen ?? regular[0] ?? s.seasons[0])?.number ?? 1);
      })
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [id, attempt]);

  useEffect(() => {
    if (season === null) return;
    setEpisodes(null);
    setPanel(null);
    let alive = true;
    api
      .tmdbSeason(id, season)
      .then((e) => alive && setEpisodes(e))
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [id, season, attempt]);

  const lib = useMemo(() => libraryEpisodes(items, id), [items, id]);
  const watched = new Set(fb.watchedEpisodes(id));
  if (error) return <LoadError error={error} onRetry={retry} />;
  if (!show) return <div className="notice muted">{t("Loading…")}</div>;
  const ref = { id: show.id, title: show.title, posterUrl: show.posterUrl, year: show.year };
  const now = today();

  async function play(k: string) {
    const e = lib.get(k)!;
    setPlayErr(null);
    setPlayInfo(null);
    try {
      await api.playDownload(e.hash, e.fileIndex);
      fb.setEpisodes(ref, [k], true);
      refresh();
      // fetch the next episode in the background
      const d = items.find((x) => x.hash === e.hash);
      if (libCtx.autoNext && d?.meta) {
        const [se, ep] = k.slice(1).split("E").map(Number);
        const fileDone = (d.episodes ?? []).find((x) => x.index === e.fileIndex)?.progress === 1;
        queueNextEpisode(d.meta, se, ep, prefs, items, fileDone ? null : d.hash)
          .then((m) => m && setPlayInfo(m))
          .catch(() => {});
      }
    } catch (err) {
      setPlayErr(String(err));
    }
  }

  async function fromPack(k: string) {
    const d = packWith(items, id, k);
    if (!d) return;
    setPlayErr(null);
    try {
      await api.wantEpisode(d.hash, k);
      refresh();
    } catch (err) {
      setPlayErr(String(err));
    }
  }

  const seasonInfo = show.seasons.find((s) => s.number === season);
  const started = (hash: string) => {
    setPanel(null);
    // remember the languages used for this show, for every later episode
    if (!langs.audioLanguage && !langs.subtitleLanguage)
      saveLangs({ audioLanguage: prefs.audioLanguage, subtitleLanguage: prefs.subtitleLanguage });
    onStarted(hash);
  };
  // Season packs / episodes being fetched before qBittorrent knows the files.
  const active = items.filter((d) => d.meta?.media === "tv" && d.meta.tmdbId === id && !d.complete && !d.episodes?.length);
  const seasonKeys = (episodes ?? []).map((e) => epKey(e.season, e.episode));
  const allWatched = seasonKeys.length > 0 && seasonKeys.every((k) => watched.has(k));

  return (
    <>
      <Hero
        movie={show}
        cta={(actions) => <ShowBar show={show} langs={langs} prefs={prefs} onLangs={saveLangs} actions={actions} />}
      />
      {active.length > 0 && (
        <section className="best now">
          {active.map((d) => (
            <DownloadCard key={d.hash} d={d} highlight={false} compact />
          ))}
        </section>
      )}
      <section className="movie-section">
        <div className="season-tabs">
          {show.seasons.map((s) => (
            <button key={s.number} className={`chip ${s.number === season ? "on" : ""}`} onClick={() => setSeason(s.number)}>
              {s.number === 0 ? t("Specials") : t("Season {n}", { n: s.number })}
              <span className="chip-count">
                {seasonKeyCount(watched, s.number)}/{s.episodeCount}
              </span>
            </button>
          ))}
        </div>
        {seasonInfo && (
          <div className="season-head">
            <h2>{seasonInfo.number === 0 ? t("Specials") : seasonInfo.name || t("Season {n}", { n: seasonInfo.number })}</h2>
            <span className="muted small">
              {tn(seasonInfo.episodeCount, "{n} episode", "{n} episodes")}
              {seasonInfo.airDate ? ` · ${t("from {y}", { y: seasonInfo.airDate.slice(0, 4) })}` : ""}
            </span>
            <button className="ghost sm" onClick={() => fb.setEpisodes(ref, seasonKeys, !allWatched)}>
              {allWatched ? t("Mark season unwatched") : `✓ ${t("Mark season watched")}`}
            </button>
            <button className={panel === "season" ? "secondary season-dl" : "season-dl"} onClick={() => setPanel(panel === "season" ? null : "season")}>
              {panel === "season" ? t("Close") : `⬇ ${t("Download entire season")}`}
            </button>
          </div>
        )}
        {panel === "season" && season !== null && (
          <EpisodeRelease show={show} season={season} episode={null} count={seasonInfo?.episodeCount ?? 0} prefs={showPrefs} onPrefs={onPrefs} onStarted={started} />
        )}
        {playErr && <div className="error">{playErr}</div>}
        {playInfo && <div className="muted small">{playInfo}</div>}
        {episodes === null ? (
          <div className="muted small">{t("Loading episodes…")}</div>
        ) : (
          <div className="episodes">
            {episodes.map((e) => {
              // the next episode to get is highlighted, the others are quieter
              const nextUp = episodes.find((x) => {
                const xk = epKey(x.season, x.episode);
                return !watched.has(xk) && !lib.has(xk) && !!x.airDate && x.airDate <= now;
              });
              const cta = nextUp === e ? "play-cta small-cta" : "secondary";
              const k = epKey(e.season, e.episode);
              const have = lib.get(k);
              const seen = watched.has(k);
              const aired = !!e.airDate && e.airDate <= now;
              return (
                <div key={k} className={`ep ${seen ? "ep-seen" : ""}`}>
                  <div className="ep-row">
                    {e.stillUrl ? <img className="ep-still" src={e.stillUrl} alt="" loading="lazy" /> : <div className="ep-still noposter"><Icon name="tv" size={22} /></div>}
                    <div className="ep-info">
                      <div className="ep-title">
                        <span className="muted">{e.episode}.</span> {e.name}
                        {seen && <span className="ok small"> ✓ {t("watched")}</span>}
                      </div>
                      <div className="muted small">
                        {[e.airDate && day(e.airDate), e.runtime ? `${e.runtime} min` : null].filter(Boolean).join(" · ")}
                        {!aired && ` · ${t("not aired yet")}`}
                      </div>
                      {e.overview && <div className="ep-overview small">{e.overview}</div>}
                    </div>
                    <div className="ep-actions">
                      {have?.playable ? (
                        <button className="play-cta small-cta" onClick={() => play(k)}>▶ {t("Play")}</button>
                      ) : have ? (
                        <span className="ep-progress">
                          <span className="ep-status">
                            {have.etaSec != null
                              ? t("Buffering · ready in ~{t} (estimate)", { t: formatDuration(have.etaSec) })
                              : t("Downloading…")}
                          </span>
                          <span className="dock-bar"><span style={{ width: `${have.progress * 100}%` }} /></span>
                          <span className="muted small">{Math.round(have.progress * 100)}%</span>
                          <button className="secondary sm" onClick={() => play(k)}>{t("Play anyway")}</button>
                        </span>
                      ) : aired && packWith(items, id, k) ? (
                        <button className={cta} title={t("This episode is in a season pack you already have: only its file is downloaded")} onClick={() => fromPack(k)}>
                          ⬇ {t("Download & play")}
                        </button>
                      ) : aired ? (
                        <button className={panel === e.episode ? "secondary" : cta} onClick={() => setPanel(panel === e.episode ? null : e.episode)}>
                          {panel === e.episode ? t("Close") : `⬇ ${t("Download & play")}`}
                        </button>
                      ) : null}
                      <button className="ghost xs" onClick={() => fb.setEpisodes(ref, [k], !seen)}>
                        {seen ? t("Unwatch") : `✓ ${t("Mark watched")}`}
                      </button>
                    </div>
                  </div>
                  {panel === e.episode && (
                    <EpisodeRelease show={show} season={e.season} episode={e.episode} count={episodes.length} prefs={showPrefs} onPrefs={onPrefs} onStarted={started} />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      <Credits movie={show} />
    </>
  );
}

const LANGS = Object.entries(LANGUAGE_NAMES);

/** Follow (new episode alerts, optional auto-download) and this show's languages. */
function ShowBar({ show, langs, prefs, onLangs, actions }: { actions: ReactNode; show: TmdbItem; langs: ShowLangs; prefs: Prefs; onLangs: (l: ShowLangs) => void }) {
  const follows = useFollowsCtx();
  const f = follows.shows.find((x) => x.id === show.id);
  const name = (c: string) => t(LANGUAGE_NAMES[c] ?? c);
  return (
    <section className="show-bar">
      <div className="show-follow">
        {actions}
        {f ? (
          <>
            <button className="secondary on" title={t("Stop following: no more alerts for this show")} onClick={() => follows.unfollow(show.id)}>
              <Icon name="bell" size={15} /> {t("Following")}
            </button>
            <label className="check small">
              <input type="checkbox" checked={f.autoDownload} onChange={(e) => follows.setAuto(show.id, e.target.checked)} />
              {t("Download new episodes automatically")}
            </label>
          </>
        ) : (
          <button className="secondary" title={t("Get an alert in the app when a new episode airs")} onClick={() => follows.follow(show)}>
            <Icon name="bell" size={15} /> {t("Follow")}
          </button>
        )}
        {show.nextAir && (
          <span className="muted small">
            {t("Next: {e}", { e: epKey(show.nextAir.season, show.nextAir.episode) })}
            {show.nextAir.airDate ? ` · ${day(show.nextAir.airDate)}` : ""}
          </span>
        )}
      </div>
      <div className="show-langs small">
        <span className="muted">{t("For this show:")}</span>
        <label>
          {t("Audio")}
          <select value={langs.audioLanguage ?? ""} onChange={(e) => onLangs({ ...langs, audioLanguage: e.target.value || undefined })}>
            <option value="">{t("Default ({l})", { l: prefs.audioLanguage === "any" ? t("Any language") : name(prefs.audioLanguage) })}</option>
            <option value="any">{t("Any language")}</option>
            {LANGS.map(([c, n]) => (
              <option key={c} value={c}>{t(n)}</option>
            ))}
          </select>
        </label>
        <label>
          {t("Subtitles")}
          <select value={langs.subtitleLanguage ?? ""} onChange={(e) => onLangs({ ...langs, subtitleLanguage: e.target.value || undefined })}>
            <option value="">{t("Default ({l})", { l: prefs.subtitleLanguage === "none" ? t("None") : name(prefs.subtitleLanguage) })}</option>
            <option value="none">{t("None")}</option>
            {LANGS.map(([c, n]) => (
              <option key={c} value={c}>{t(n)}</option>
            ))}
          </select>
        </label>
      </div>
    </section>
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
  const blockVersion = useBlocklistCtx().version;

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
    [results, prefs, season, episode, blockVersion],
  );

  /** whole: the entire season pack; otherwise this episode (only its file, from a pack) */
  async function start(r: Ranked, whole: boolean, onlyThis = false) {
    setStarting(r.fileUrl);
    setError(null);
    try {
      onStarted(await api.startDownload(r.fileUrl, r.engineName ?? null, tvMeta(show, r, season, whole ? null : episode, prefs, onlyThis)));
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(null);
    }
  }

  const best = episode === null ? undefined : out.best[0];
  const pack = out.packs[0];
  const label = episode === null ? t("Season {n}", { n: season }) : epKey(season, episode);
  return (
    <div className="ep-release">
      <div className="muted small">
        {running
          ? t("Searching your plugins for {l}… {n} results", { l: label, n: results.length })
          : t("{n} results, {m} match {l}", { n: results.length, m: out.matchedCount, l: label })}
      </div>
      {error && <div className="error small">{error}</div>}
      {best && (
        <ReleaseRow
          r={best}
          label={t("Episode {n}", { n: episode ?? 0 })}
          episodes={best.pack ? count : 1}
          primary
          busy={starting === best.fileUrl}
          onStart={() => start(best, false, best.pack)}
        />
      )}
      {pack && (
        <ReleaseRow r={pack} label={t("Whole season {n}", { n: season })} primary={!best} busy={starting === pack.fileUrl} onStart={() => start(pack, true)} />
      )}
      {!running && !best && !pack && (
        <div className="notice-inline">
          {out.matchedCount
            ? t("{n} releases found, none match your preferences.", { n: out.matchedCount })
            : t("No release found by your plugins.")}
          {out.blockers.map((b) => (
            <button key={b.pref} className="secondary relax" onClick={() => onPrefs({ ...prefs, ...RELAX[b.pref] })}>
              {t("Drop “{p}”", { p: BLOCKER_LABEL[b.pref](prefs) })} → {b.wouldMatch}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ReleaseRow({ r, label, primary, busy, onStart, episodes = 1 }: { r: Ranked; label: string; primary: boolean; busy: boolean; onStart: () => void; episodes?: number }) {
  const size = episodes > 1 ? t("~{s} of a {p} pack", { s: formatSize(r.fileSize / episodes), p: formatSize(r.fileSize) }) : formatSize(r.fileSize);
  return (
    <div className={`best-card ${primary ? "" : "secondary-card"}`}>
      <div className="best-main">
        <div className="best-desc">
          {label}: {describe(r) || t("Unknown format")}
        </div>
        <div className="muted small">
          {size} · {tn(r.nbSeeders, "{n} seed", "{n} seeds")}{r.reasons.length ? ` · ${r.reasons.join(" · ")}` : ""}
        </div>
        <div className="release-name muted small" title={r.fileName}>{r.fileName}</div>
      </div>
      <button className={primary ? "play-cta" : "secondary"} disabled={busy} onClick={onStart}>
        {primary && <span className="play-cta-icon">▶</span>}
        <span>{busy ? t("Starting…") : primary ? t("Download & play") : t("Download season")}</span>
      </button>
    </div>
  );
}
