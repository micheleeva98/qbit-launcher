import { t } from "./i18n";
import { Icon, IconButton } from "./Icon";
import ScrollRow from "./ScrollRow";
import { ReactNode } from "react";
import type { MovieHit } from "./api";
import { useNav } from "./nav";
import { useFeedbackCtx } from "./useFeedback";
import { useWatchlistCtx } from "./useWatchlist";
import { useWatched } from "./useWatched";
import { useMovieMenu } from "./ContextMenu";

/** One clickable poster: title, year and an optional extra line. */
/** "Already watched" / "Not interested" buttons for suggestion cards. After
 * "Seen" the card stays for a few seconds and asks whether you liked it. */
export function SuggestionActions({ m, like, keepSeen }: { m: MovieHit; like?: boolean; keepSeen?: boolean }) {
  const fb = useFeedbackCtx();
  // Lists that keep seen movies (a person's filmography): show the state and let you undo or rate it.
  if (keepSeen && fb.isSeen(m.id) && !fb.justSeen(m.id)) {
    const v = fb.rating(m.id);
    return (
      <div className="rate">
        <button className="ghost xs seen-btn on" title={t("Undo Seen")} onClick={() => fb.unsee(m.id)}><Icon name="check" size={13} /> {t("Seen")}</button>
        <span className="rate-group">
          <IconButton name="up" on={v === "liked"} title={t("Liked it")} onClick={() => (v === "liked" ? fb.clearRating(m.id) : fb.like(m))} />
          <IconButton name="down" on={v === "disliked"} title={t("Didn't like it")} onClick={() => (v === "disliked" ? fb.clearRating(m.id) : fb.dislike(m))} />
        </span>
      </div>
    );
  }
  if (fb.justSeen(m.id))
    return (
      <div className="rate seen-prompt">
        <span className="small">{t("Liked it?")}</span>
        <span className="rate-group">
          <IconButton name="up" title={t("Liked it")} onClick={() => fb.like(m)} />
          <IconButton name="down" title={t("Didn't like it")} onClick={() => fb.dislike(m)} />
        </span>
        <button className="link small" title={t("Undo Seen")} onClick={() => fb.unsee(m.id)}>{t("Undo")}</button>
      </div>
    );
  return (
    <div className="rate">
      <button className="ghost xs seen-btn" title={t("Already watched: stop suggesting it, and use it for recommendations")} onClick={() => fb.markSeen(m)}><Icon name="check" size={13} /> {t("Seen")}</button>
      <span className="rate-group">
        {like && <IconButton name="up" title={t("More like this")} onClick={() => fb.like(m)} />}
        <IconButton name={like ? "down" : "x"} title={t("Not interested: hide it and steer away from similar movies")} onClick={() => fb.dislike(m)} />
      </span>
    </div>
  );
}

export function Poster({ m, sub, children }: { m: MovieHit; sub?: string; children?: ReactNode }) {
  const nav = useNav();
  const menu = useMovieMenu();
  const onList = useWatchlistCtx().has(m.id) && m.media !== "tv";
  const watched = useWatched()(m.id) && m.media !== "tv";
  return (
    <div className="poster-cell" onContextMenu={(e) => menu(e, m)}>
      <button className="poster-btn" onClick={() => nav.go(m.media === "tv" ? { kind: "tv", id: m.id } : { kind: "id", id: m.id })} title={m.overview}>
        <span className={`poster-pic ${watched ? "watched" : ""}`}>
          {m.posterUrl ? <FadeImg src={m.posterUrl} /> : <div className="noposter"><span><Icon name="film" size={26} /></span></div>}
          {watched && <WatchedMark />}
        </span>
        <span className="pt" title={m.title}>{m.title}</span>
        <span className="pc-meta">
          {m.year ?? "—"}
          {m.media === "tv" && <span className="pc-badge">TV</span>}
          {onList && <span className="pc-badge pc-wl" title={t("On your watchlist")}>★ {t("Watchlist")}</span>}
        </span>
      </button>
      {sub && <div className="pc-why" title={sub}>{sub}</div>}
      {children && <div className="pc-actions">{children}</div>}
    </div>
  );
}

/** The tick on posters of movies you've already watched. */
export function WatchedMark() {
  return (
    <span className="watched-mark" role="img" aria-label={t("Already watched")} title={t("Already watched")}>
      <Icon name="check" size={14} />
    </span>
  );
}

/** A poster image that fades in once loaded instead of popping in. */
export function FadeImg({ src, className = "" }: { src: string; className?: string }) {
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      className={`fade-img ${className}`}
      onLoad={(e) => e.currentTarget.classList.add("loaded")}
      onError={(e) => e.currentTarget.classList.add("loaded")}
    />
  );
}

/** Grey placeholder cards while a row loads. */
export function SkeletonRow({ n = 8 }: { n?: number }) {
  return (
    <div className="row skeleton-row" aria-busy="true" aria-label={t("Loading…")}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="poster-cell skeleton">
          <div className="sk-poster" />
          <div className="sk-line" />
          <div className="sk-line short" />
        </div>
      ))}
    </div>
  );
}

/** A row of suggestions; movies you marked seen / not interested are left out. */
export function PosterRow({ items, empty, actions = true }: { items: MovieHit[] | null; empty?: string; actions?: boolean }) {
  const fb = useFeedbackCtx();
  if (items === null) return <SkeletonRow />;
  const shown = items.filter((m) => !fb.hidden(m.id));
  if (!shown.length) return <div className="muted small">{empty ?? t("Nothing here.")}</div>;
  return (
    <ScrollRow>
      {shown.map((m) => (
        <Poster key={m.id} m={m}>
          {actions && <SuggestionActions m={m} />}
        </Poster>
      ))}
    </ScrollRow>
  );
}
