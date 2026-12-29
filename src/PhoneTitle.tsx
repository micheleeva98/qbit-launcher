import { useEffect, useMemo, useState } from "react";
import { api, epKey, Episode, TmdbItem, today, WatchItem } from "./api";
import { day, t } from "./i18n";
import { haveEpisode, libraryEpisodes } from "./tv";
import type { PhoneRequest } from "./usePhoneRequests";
import { TitleRef, usePhone } from "./PhoneApp";
import { statusText } from "./PhoneLibrary";
import { canPlay } from "./ready";
import { PIcon } from "./PhoneIcons";

export default function PhoneTitle({ x }: { x: TitleRef }) {
  const [item, setItem] = useState<TmdbItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    (x.tv ? api.tmdbTv(x.id) : api.tmdbMovie(x.id)).then((m) => on && setItem(m)).catch((e) => on && setError(String(e)));
    return () => {
      on = false;
    };
  }, [x.id, x.tv]);
  return (
    <div className="p-title">
      <button className="p-back" onClick={() => window.history.back()}><PIcon name="back" size={20} />{t("Back")}</button>
      {error && <p className="p-error">{error}</p>}
      {!item && !error && <p className="p-muted">{t("Loading…")}</p>}
      {item && (
        <>
          <div className="p-head">
            {item.backdropUrl && <img className="p-head-art" src={item.backdropUrl} alt="" />}
            {item.posterUrl && <img className="p-head-poster" src={item.posterUrl} alt="" />}
            <div>
              <h1>{item.title}</h1>
              <p className="p-muted">
                {[item.year, item.certification, item.runtime ? `${item.runtime} min` : null, item.voteAverage > 0 ? `★ ${item.voteAverage.toFixed(1)}` : null].filter(Boolean).join(" · ")}
              </p>
            </div>
          </div>
          {!x.tv && <MovieActions m={item} />}
          <Plot text={item.overview} />
          {x.tv && <Seasons show={item} />}
        </>
      )}
    </div>
  );
}

function Plot({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  return text ? <p className={`p-plot ${all ? "" : "cut"}`} onClick={() => setAll(!all)}>{text}</p> : null;
}

/** Asks the PC to download something; shows how it's going. */
function Ask({ r, label, className = "p-cta" }: { r: PhoneRequest; label: string; className?: string }) {
  const p = usePhone();
  const j = p.job(r.key);
  const busy = j?.state === "sent" || j?.state === "working";
  return (
    <button className={className} disabled={busy} onClick={() => p.request(r)}>
      {busy ? t("Finding a release…") : label}
    </button>
  );
}

function MovieActions({ m }: { m: TmdbItem }) {
  const p = usePhone();
  const d = p.items.find((i) => i.meta?.tmdbId === m.id && i.meta.media !== "tv");
  const key = `movie:${m.id}`;
  const job = p.job(key);
  const [saved, setSaved] = useState<boolean | null>(null);
  useEffect(() => {
    api.getWatchlist().then((w: WatchItem[]) => setSaved(Array.isArray(w) && w.some((i) => i.tmdbId === m.id))).catch(() => {});
  }, [m.id]);
  const ready = d && (d.complete || d.ready?.ready);
  return (
    <>
      <div className="p-row">
        {d ? (
          <button className="p-cta" disabled={!canPlay(d)} onClick={() => p.play(d.hash)}>
            <PIcon name="play" size={18} />{ready ? t("Play on PC") : canPlay(d) ? t("Play anyway") : statusText(d)}
          </button>
        ) : (
          <Ask r={{ key, kind: "movie", id: m.id }} label={t("Download")} />
        )}
        <button
          className="p-ghost"
          disabled={saved === null}
          onClick={() => {
            setSaved(!saved);
            p.request({ key: `watch:${m.id}`, kind: "watchlist", id: m.id, on: !saved });
          }}
        >
          {saved ? t("✓ Watchlist") : t("+ Watchlist")}
        </button>
      </div>
      {!d && job?.state === "failed" && <p className="p-error">{job.text}</p>}
      {!d && !job && <p className="p-muted small">{t("The PC picks the release with your preferences. You can close this page meanwhile.")}</p>}
    </>
  );
}

function Seasons({ show }: { show: TmdbItem }) {
  const p = usePhone();
  const seasons = show.seasons.filter((s) => s.number > 0);
  const [watched, setWatched] = useState<Set<string> | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [eps, setEps] = useState<Episode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .getFeedback()
      .then((f) => new Set((f as { tv?: { id: number; episodes: string[] }[] } | null)?.tv?.find((s) => s.id === show.id)?.episodes ?? []))
      .catch(() => new Set<string>())
      .then((w) => {
        setWatched(w);
        // start at the first season with something left to watch
        const open = seasons.find((s) => [...w].filter((k) => k.startsWith(epKey(s.number, 0).slice(0, 3))).length < s.episodeCount);
        setSeason((cur) => cur ?? (open ?? seasons[0])?.number ?? null);
      });
  }, [show.id, p.playing?.name]);
  useEffect(() => {
    if (season === null) return;
    let on = true;
    setEps(null);
    setError(null);
    api.tmdbSeason(show.id, season).then((e) => on && setEps(e)).catch((e) => on && setError(String(e)));
    return () => {
      on = false;
    };
  }, [show.id, season]);
  const lib = useMemo(() => libraryEpisodes(p.items, show.id), [p.items, show.id]);
  if (season === null) return null;
  const now = today();
  const aired = (e: Episode) => !!e.airDate && e.airDate <= now;
  const anyMissing = eps?.some((e) => aired(e) && !haveEpisode(p.items, show.id, e.season, e.episode));
  return (
    <section>
      <div className="p-chips">
        {seasons.map((s) => (
          <button key={s.number} className={s.number === season ? "on" : ""} onClick={() => setSeason(s.number)}>{t("Season {n}", { n: s.number })}</button>
        ))}
      </div>
      {anyMissing && <Ask className="p-ghost wide" r={{ key: `tv:${show.id}:${season}`, kind: "season", id: show.id, season }} label={t("Download entire season")} />}
      {error && <p className="p-error">{error}</p>}
      {!eps && !error && <p className="p-muted">{t("Loading…")}</p>}
      {eps?.map((e) => {
        const k = epKey(e.season, e.episode);
        const f = lib.get(k);
        const stopped = f && p.items.find((d) => d.hash === f.hash && d.paused && d.mainFile?.index === f.fileIndex);
        return (
          <div key={k} className="p-line p-ep">
            <span className="p-line-main">
              <span>
                <b>{e.episode}. {e.name}</b>
                <small>
                  {watched?.has(k) && <span className="ok">✓ {t("watched")} · </span>}
                  {aired(e) ? day(e.airDate!) : e.airDate ? t("airs {d}", { d: day(e.airDate) }) : t("not aired yet")}
                  {f && f.progress < 1 && ` · ${Math.round(f.progress * 100)}%`}
                </small>
              </span>
            </span>
            {f && (f.playable || (stopped && canPlay(stopped))) ? (
              <button className="p-icon go" aria-label={t("Play on PC")} onClick={() => p.play(f.hash, f.fileIndex)}><PIcon name="play" size={20} /></button>
            ) : f || haveEpisode(p.items, show.id, e.season, e.episode) ? (
              <small className="p-muted">{stopped ? t("Paused") : t("Downloading…")}</small>
            ) : (
              aired(e) && <Ask className="p-ghost" r={{ key: `tv:${show.id}:${e.season}:${e.episode}`, kind: "episode", id: show.id, season: e.season, episode: e.episode }} label={t("Download")} />
            )}
          </div>
        );
      })}
    </section>
  );
}
