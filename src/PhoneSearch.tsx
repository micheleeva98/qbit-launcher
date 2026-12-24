import { FormEvent, useEffect, useRef, useState } from "react";
import { api, MovieHit, WatchItem } from "./api";
import { mergeHits, searchTitle } from "./findTitle";
import { t } from "./i18n";
import { usePhone } from "./PhoneApp";

export default function PhoneSearch({ active }: { active: boolean }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MovieHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [watchlist, setWatchlist] = useState<WatchItem[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const run = useRef(0);
  useEffect(() => {
    if (active) api.getWatchlist().then((w) => setWatchlist(Array.isArray(w) ? w : [])).catch(() => {});
  }, [active]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const text = q.trim();
    if (!text) return setHits(null);
    input.current?.blur(); // puts the keyboard away
    const n = ++run.current;
    setBusy(true);
    setError(null);
    try {
      const [movies, shows] = await Promise.all([searchTitle(text, api.tmdbSearchMovies), searchTitle(text, api.tmdbSearchTv).catch(() => [] as MovieHit[])]);
      if (n === run.current) setHits(mergeHits(movies, shows));
    } catch (x) {
      if (n === run.current) setError(t("TMDB search failed: {e}", { e: String(x) }));
    } finally {
      if (n === run.current) setBusy(false);
    }
  }

  return (
    <>
      <h1>{t("Search")}</h1>
      <form className="p-search" onSubmit={submit}>
        <input
          ref={input}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            if (!e.target.value) setHits(null);
          }}
          placeholder={t("Movie or TV show")}
          aria-label={t("Movie or TV show")}
        />
        <button className="p-cta" type="submit" disabled={busy}>{t("Search")}</button>
      </form>
      {error && <p className="p-error">{error}</p>}
      {busy && <p className="p-muted">{t("Searching…")}</p>}
      {!busy && hits && !hits.length && <p className="p-muted">{t("Nothing found.")}</p>}
      {hits && hits.length > 0 ? (
        <Grid items={hits.map((h) => ({ id: h.id, tv: h.media === "tv", title: h.title, year: h.year, posterUrl: h.posterUrl }))} />
      ) : (
        !hits &&
        watchlist.length > 0 && (
          <section>
            <h2>{t("Watchlist")}</h2>
            <Grid items={[...watchlist].sort((a, b) => b.addedAt - a.addedAt).map((w) => ({ id: w.tmdbId, tv: false, title: w.title, year: w.year, posterUrl: w.posterUrl }))} />
          </section>
        )
      )}
    </>
  );
}

function Grid({ items }: { items: { id: number; tv: boolean; title: string; year: number | null; posterUrl: string | null }[] }) {
  const p = usePhone();
  return (
    <div className="p-grid">
      {items.map((x) => (
        <button key={`${x.tv}:${x.id}`} onClick={() => p.open({ id: x.id, tv: x.tv })}>
          {x.posterUrl ? <img src={x.posterUrl} alt="" loading="lazy" /> : <span className="p-noposter">🎬</span>}
          <b>{x.title}</b>
          <small>{[x.year, x.tv ? t("TV show") : null].filter(Boolean).join(" · ")}</small>
        </button>
      ))}
    </div>
  );
}
