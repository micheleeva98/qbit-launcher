import { t } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { api, MovieHit, NamedRef } from "./api";
import { useNav } from "./nav";
import { Poster, SuggestionActions } from "./Posters";
import { useFeedbackCtx } from "./useFeedback";

export default function BrowseView({ genre, keyword }: { genre?: NamedRef; keyword?: NamedRef }) {
  const nav = useNav();
  const [items, setItems] = useState<MovieHit[]>([]);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [genres, setGenres] = useState<NamedRef[]>([]);

  useEffect(() => {
    api.tmdbGenres().then(setGenres).catch(() => {});
  }, []);

  useEffect(() => {
    setItems([]);
    setPage(1);
    load(1, true);
  }, [genre?.id, keyword?.id]);

  // genre/keyword changed while a page was loading: that page is dropped
  const req = useRef(0);
  function load(p: number, reset = false) {
    const my = ++req.current;
    setLoading(true);
    setError(null);
    api
      .tmdbBrowse(genre?.id ?? null, keyword?.id ?? null, p)
      .then((r) => {
        if (my !== req.current) return;
        setItems((x) => {
          const merged = reset ? r.results : [...x, ...r.results];
          return merged.filter((m, i) => merged.findIndex((y) => y.id === m.id) === i);
        });
        setPages(r.totalPages);
        setPage(p);
      })
      .catch((e) => my === req.current && setError(String(e)))
      .finally(() => my === req.current && setLoading(false));
  }

  const fb = useFeedbackCtx();
  const visible = items.filter((m) => !fb.hidden(m.id) || fb.justSeen(m.id));
  // Seen films are hidden: keep reading pages (up to 10) until the grid has 20.
  useEffect(() => {
    if (!loading && !error && visible.length < 20 && page < pages && page < 10) load(page + 1);
  }, [loading, page, pages, visible.length]);
  const title = [genre?.name, keyword && `“${keyword.name}”`].filter(Boolean).join(" · ");
  return (
    <div className="discover">
      <h1 className="browse-title">{title || t("Browse")}</h1>
      <div className="chips">
        {genres.map((g) => (
          <button key={g.id} className={`chip ${g.id === genre?.id ? "on" : ""}`} onClick={() => nav.go({ kind: "browse", genre: g, keyword })}>
            {g.name}
          </button>
        ))}
        {keyword && (
          <button className="chip on" onClick={() => nav.go({ kind: "browse", genre })} title={t("Remove keyword")}>
            {keyword.name} ✕
          </button>
        )}
      </div>
      <p className="muted small">{t("Most popular first. Only movies already out on digital or Blu-ray.")}</p>
      {error && <div className="error">{error}</div>}
      <div className="poster-grid">
        {visible.map((m) => (
          <Poster key={m.id} m={m}>
            <SuggestionActions m={m} />
          </Poster>
        ))}
      </div>
      {!loading && !error && visible.length === 0 && <div className="muted">{t("No movies found.")}</div>}
      {page < pages && (
        <button className="secondary load-more" disabled={loading} onClick={() => load(page + 1)}>
          {loading ? t("Loading…") : t("Load more")}
        </button>
      )}
    </div>
  );
}
