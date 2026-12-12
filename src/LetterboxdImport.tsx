import { useRef, useState } from "react";
import { api, MovieHit } from "./api";
import { t, tn } from "./i18n";
import { knownMatches, LbFilm, parseExport, readPicked } from "./letterboxd";
import { useFeedbackCtx } from "./useFeedback";

const CHUNK = 40;

type Status =
  | { kind: "idle" }
  | { kind: "running"; done: number; total: number }
  | { kind: "done"; added: number; rated: number; matched: number; missed: LbFilm[]; cancelled: boolean }
  | { kind: "error"; message: string };

/** Settings → Letterboxd: import watched.csv / ratings.csv (or the whole export .zip). */
export default function LetterboxdImport() {
  const fb = useFeedbackCtx();
  const input = useRef<HTMLInputElement>(null);
  const stop = useRef(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [showMissed, setShowMissed] = useState(false);

  async function run(files: File[]) {
    setShowMissed(false);
    try {
      const picked = await readPicked(files);
      if (!picked.length) {
        setStatus({ kind: "error", message: t("No Letterboxd watched.csv or ratings.csv found in what you picked.") });
        return;
      }
      if (!fb.data) {
        setStatus({ kind: "error", message: t("Still loading your data, try again in a moment.") });
        return;
      }
      const films = parseExport(picked);
      const known = knownMatches(fb.data);
      const matched: { film: LbFilm; hit: MovieHit }[] = [];
      const missed: LbFilm[] = [];
      const todo: LbFilm[] = [];
      for (const f of films) {
        const hit = known.get(f.uri);
        if (hit) matched.push({ film: f, hit });
        else todo.push(f);
      }
      stop.current = false;
      setStatus({ kind: "running", done: matched.length, total: films.length });
      for (let i = 0; i < todo.length && !stop.current; i += CHUNK) {
        const part = todo.slice(i, i + CHUNK);
        const hits = await api.tmdbMatchFilms(part.map((f) => ({ title: f.title, year: f.year })));
        part.forEach((film, j) => (hits[j] ? matched.push({ film, hit: hits[j]! }) : missed.push(film)));
        setStatus({ kind: "running", done: matched.length + missed.length, total: films.length });
      }
      const r = fb.importLetterboxd(matched);
      setStatus({ kind: "done", added: r?.added ?? 0, rated: r?.rated ?? 0, matched: matched.length, missed, cancelled: stop.current });
    } catch (e) {
      setStatus({ kind: "error", message: String(e) });
    }
  }

  const running = status.kind === "running";
  return (
    <section>
      <h2>Letterboxd</h2>
      <p className="small muted">
        {t("Import what you watched and rated on Letterboxd: it fills the Watched list and tunes recommendations and Tonight. 4★ and up counts as 👍, 2★ and below as 👎. Importing again only adds what's new.")}
      </p>
      <p className="small muted">
        {t("On letterboxd.com: Settings → Data → Export your data. Pick the downloaded .zip, or watched.csv and ratings.csv from it.")}
      </p>
      <input
        ref={input}
        type="file"
        accept=".zip,.csv"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) run(files);
        }}
      />
      <div className="lb-actions">
        <button type="button" className="secondary" disabled={running} onClick={() => input.current?.click()}>
          {t("Import from Letterboxd…")}
        </button>
        {running && (
          <button type="button" className="ghost xs" onClick={() => (stop.current = true)}>
            {t("Stop")}
          </button>
        )}
      </div>
      {running && (
        <div className="small muted">
          {t("Matching films with TMDB: {done} of {total}…", { done: status.done, total: status.total })}
          <progress max={status.total} value={status.done} style={{ width: "100%" }} />
        </div>
      )}
      {status.kind === "error" && <div className="small warn-text">✗ {status.message}</div>}
      {status.kind === "done" && (
        <div className="small">
          {status.cancelled && <div className="muted">{t("Stopped: what was matched so far is saved.")}</div>}
          <div>
            ✓ {tn(status.matched, "{n} film matched", "{n} films matched")} · {tn(status.added, "{n} new in Watched", "{n} new in Watched")} ·{" "}
            {tn(status.rated, "{n} rating updated", "{n} ratings updated")}
          </div>
          {status.missed.length > 0 && (
            <div className="muted">
              {tn(status.missed.length, "{n} film not found on TMDB.", "{n} films not found on TMDB.")}{" "}
              <button type="button" className="ghost xs" onClick={() => setShowMissed((x) => !x)}>
                {showMissed ? t("Hide") : t("Show")}
              </button>
              {showMissed && (
                <ul className="lb-missed">
                  {status.missed.map((f) => (
                    <li key={f.uri}>
                      {f.title}
                      {f.year ? ` (${f.year})` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
