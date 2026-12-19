import { useState } from "react";
import ScrollRow from "./ScrollRow";
import { api, epKey, formatClock, PlayPosition } from "./api";
import { t } from "./i18n";
import { DownloadView, useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";
import { continueKey, dismissContinue, isDismissed, useDismissed } from "./dismissed";
import { IconButton } from "./Icon";

interface Entry {
  key: string;
  d: DownloadView;
  /** file index (TV episode); undefined = the movie */
  file?: number;
  /** "S01E03" for TV */
  ep?: string;
  pos: PlayPosition | null;
  at: number;
}

/** Where you stopped (VLC), and the next episode of a show you're watching. */
export function continueEntries(items: DownloadView[]): Entry[] {
  const out: Entry[] = [];
  for (const d of items) {
    const m = d.meta;
    if (!m) continue;
    const tv = m.media === "tv";
    for (const [name, pos] of Object.entries(m.positions ?? {})) {
      const e = tv ? d.episodes?.find((x) => x.name === name) : undefined;
      if (tv && !e) continue;
      if (!tv && d.mainFile?.name !== name) continue;
      out.push({ key: `${d.hash}:${name}`, d, file: e?.index, ep: e ? epKey(e.season, e.episode) : undefined, pos, at: pos.at });
    }
    // TV: next unwatched episode, once one was played and the next is playable
    if (tv && m.watchedEpisodes?.length && d.mainFile) {
      const e = d.episodes?.find((x) => x.index === d.mainFile!.index);
      const k = e && epKey(e.season, e.episode);
      const playable = d.mainFile.progress >= 1 || !!d.ready?.ready;
      if (e && k && playable && !m.watchedEpisodes.includes(k) && !m.positions?.[e.name])
        out.push({ key: `${d.hash}:next`, d, file: e.index, ep: k, pos: null, at: m.lastPlayedAt ?? m.watchedAt ?? 0 });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

export default function ContinueRow() {
  const { items, refresh } = useDownloadsCtx();
  const dismissed = useDismissed();
  const entries = continueEntries(items).filter((e) => !isDismissed(dismissed, keyOf(e), e.at * 1000)).slice(0, 12);
  if (!entries.length) return null;
  return (
    <section>
      <h2>{t("Continue watching")}</h2>
      <ScrollRow>
        {entries.map((e) => (
          <ContinueCard key={e.key} e={e} onPlayed={refresh} />
        ))}
      </ScrollRow>
    </section>
  );
}

const keyOf = (e: Entry) => continueKey(e.d.meta?.media, e.d.meta?.tmdbId, e.d.hash);

function ContinueCard({ e, onPlayed }: { e: Entry; onPlayed: () => void }) {
  const fb = useFeedbackCtx();
  const [err, setErr] = useState<string | null>(null);
  const m = e.d.meta!;
  const play = (fromStart: boolean) => async () => {
    setErr(null);
    try {
      await api.playDownload(e.d.hash, e.file, fromStart);
      if (m.media === "tv" && m.tmdbId && e.ep) fb.setEpisodes({ id: m.tmdbId, title: m.title, posterUrl: m.posterUrl, year: m.year }, [e.ep], true);
      onPlayed();
    } catch (x) {
      setErr(String(x));
    }
  };
  const pct = e.pos && e.pos.len > 0 ? (e.pos.sec / e.pos.len) * 100 : 0;
  const left = e.pos && e.pos.len > 0 ? Math.round((e.pos.len - e.pos.sec) / 60) : null;
  return (
    <div className="cw-card">
      <button className="cw-art" onClick={play(false)} title={e.pos ? t("Resume at {t}", { t: formatClock(e.pos.sec) }) : t("Play")}>
        {m.backdropUrl || m.posterUrl ? <img src={m.backdropUrl ?? m.posterUrl!} alt="" loading="lazy" /> : <div className="noposter">🎬</div>}
        <span className="tile-play"><span className="tile-play-btn">▶</span></span>
        {e.pos && <span className="cw-bar"><span style={{ width: `${pct}%` }} /></span>}
      </button>
      <span className="cw-dismiss">
        <IconButton name="x" title={m.media === "tv" ? t("Don't continue this show: remove it from this row until you play it again") : t("Don't continue this movie: remove it from this row until you play it again")} onClick={() => dismissContinue(keyOf(e))} />
      </span>
      <div className="cw-title" title={m.title}>
        {m.title}
        {e.ep && <span className="muted"> · {e.ep}</span>}
      </div>
      <div className="muted small">
        {e.pos ? (left != null ? t("{n} min left", { n: left }) : t("Stopped at {t}", { t: formatClock(e.pos.sec) })) : t("Next episode")}
        {e.pos && (
          <>
            {" · "}
            <button className="link small" onClick={play(true)}>{t("Start over")}</button>
          </>
        )}
      </div>
      {err && <div className="error small">{err}</div>}
    </div>
  );
}
