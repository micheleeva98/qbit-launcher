import { ReactNode } from "react";
import type { MovieHit } from "./api";
import { useNav } from "./nav";
import { useFeedbackCtx } from "./useFeedback";

/** One clickable poster: title, year and an optional extra line. */
/** "Already watched" / "Not interested" buttons for suggestion cards. After
 * "Seen" the card stays for a few seconds and asks whether you liked it. */
export function SuggestionActions({ m, like }: { m: MovieHit; like?: boolean }) {
  const fb = useFeedbackCtx();
  if (fb.justSeen(m.id))
    return (
      <div className="rate seen-prompt">
        <span className="small">Liked it?</span>
        <button className="link" title="Liked it" onClick={() => fb.like(m)}>👍</button>
        <button className="link" title="Didn't like it" onClick={() => fb.dislike(m)}>👎</button>
        <button className="link small" title="Undo Seen" onClick={() => fb.unsee(m.id)}>Undo</button>
      </div>
    );
  return (
    <div className="rate">
      <button className="link" title="Already watched: stop suggesting it, and use it for recommendations" onClick={() => fb.markSeen(m)}>✓ Seen</button>
      {like && <button className="link" title="More like this" onClick={() => fb.like(m)}>👍</button>}
      <button className="link" title="Not interested: hide it and steer away from similar movies" onClick={() => fb.dislike(m)}>
        {like ? "👎" : "✕"}
      </button>
    </div>
  );
}

export function Poster({ m, sub, children }: { m: MovieHit; sub?: string; children?: ReactNode }) {
  const nav = useNav();
  return (
    <div className="poster-cell">
      <button className="poster-btn" onClick={() => nav.go(m.media === "tv" ? { kind: "tv", id: m.id } : { kind: "id", id: m.id })} title={m.overview}>
        {m.posterUrl ? <img src={m.posterUrl} alt="" loading="lazy" /> : <div className="noposter">?</div>}
        <span className="pt">{m.title}</span>
        <span className="muted small">
          {m.year ?? ""}
          {sub ? ` · ${sub}` : ""}
        </span>
      </button>
      {children}
    </div>
  );
}

/** A row of suggestions; movies you marked seen / not interested are left out. */
export function PosterRow({ items, empty, actions = true }: { items: MovieHit[] | null; empty?: string; actions?: boolean }) {
  const fb = useFeedbackCtx();
  if (items === null) return <div className="muted small">Loading…</div>;
  const shown = items.filter((m) => !fb.hidden(m.id));
  if (!shown.length) return <div className="muted small">{empty ?? "Nothing here."}</div>;
  return (
    <div className="row">
      {shown.map((m) => (
        <Poster key={m.id} m={m}>
          {actions && <SuggestionActions m={m} />}
        </Poster>
      ))}
    </div>
  );
}
