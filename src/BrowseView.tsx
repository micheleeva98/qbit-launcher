import { t } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { api, MovieHit, NamedRef } from "./api";
import { Category, useNav } from "./nav";
import { Poster, SuggestionActions } from "./Posters";
import { useFeedbackCtx } from "./useFeedback";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400_000));

/** Home's popularity rows; each opens as an endless page. */
export const CATEGORIES: Record<Category, { title: string; from: number; minVotes: number }> = {
  new: { title: "New on digital & Blu-ray", from: 90, minVotes: 20 },
  popular: { title: "Popular on digital & Blu-ray", from: 3 * 365, minVotes: 300 },
};

/** TMDB never serves past page 500. */
const MAX_PAGE = 500;
/** pages read in a row without one new film to show: stop, the rest is all seen */
const MAX_EMPTY_RUN = 8;

interface Loaded {
  items: MovieHit[];
  page: number;
  done: boolean;
}
// What each list had loaded, so Back lands on the same spot (and the page is long enough for it).
const cache = new Map<string, Loaded>();
const remember = (key: string, v: Loaded) => {
  cache.delete(key);
  cache.set(key, v);
  while (cache.size > 12) cache.delete(cache.keys().next().value!);
};

/**
 * Endless list: the next TMDB page loads as you near the bottom, until TMDB
 * runs out. Films you've seen or hid are skipped (and more pages read).
 */
function useEndless(key: string, fetchPage: (p: number) => Promise<{ results: MovieHit[]; totalPages?: number }>) {
  const fb = useFeedbackCtx();
  const [state, setState] = useState<Loaded>(() => cache.get(key) ?? { items: [], page: 0, done: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const emptyRun = useRef(0);
  const req = useRef(0);

  useEffect(() => {
    setState(cache.get(key) ?? { items: [], page: 0, done: false });
    setError(null);
    emptyRun.current = 0;
    req.current++;
    setLoading(false);
  }, [key]);

  const visible = state.items.filter((m) => !fb.hidden(m.id) || fb.justSeen(m.id));

  function loadNext() {
    if (loading || state.done || error) return;
    const my = ++req.current;
    const p = state.page + 1;
    setLoading(true);
    fetchPage(p)
      .then((r) => {
        if (my !== req.current) return;
        const known = new Set(state.items.map((m) => m.id));
        const fresh = r.results.filter((m) => !known.has(m.id));
        const shown = fresh.filter((m) => !fb.hidden(m.id)).length;
        emptyRun.current = shown ? 0 : emptyRun.current + 1;
        const last = r.totalPages ?? MAX_PAGE;
        const done = !r.results.length || p >= Math.min(last, MAX_PAGE) || emptyRun.current >= MAX_EMPTY_RUN;
        const next = { items: [...state.items, ...fresh], page: p, done };
        remember(key, next);
        setState(next);
      })
      .catch((e) => my === req.current && setError(String(e)))
      .finally(() => my === req.current && setLoading(false));
  }

  // Load while the end of the list is within ~1.5 screens. A new observer
  // after each page reports at once if the end is still in view.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || loading || state.done || error) return;
    const root = el.closest(".content");
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && loadNext(), { root, rootMargin: "0px 0px 1200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [loading, state, error, key]);

  return {
    visible,
    loading,
    error,
    done: state.done,
    retry: () => setError(null),
    sentinel,
  };
}

function Grid({ list }: { list: ReturnType<typeof useEndless> }) {
  return (
    <>
      {list.error && (
        <div className="error">
          {list.error} <button className="ghost xs" onClick={list.retry}>{t("Try again")}</button>
        </div>
      )}
      <div className="poster-grid">
        {list.visible.map((m) => (
          <Poster key={m.id} m={m}>
            <SuggestionActions m={m} />
          </Poster>
        ))}
      </div>
      {!list.loading && !list.error && list.done && list.visible.length === 0 && <div className="muted">{t("No movies found.")}</div>}
      <div ref={list.sentinel} className="endless-end muted small">
        {list.loading ? t("Loading…") : list.done && list.visible.length > 0 ? t("That's all.") : ""}
      </div>
    </>
  );
}

export default function BrowseView({ genre, keyword }: { genre?: NamedRef; keyword?: NamedRef }) {
  const nav = useNav();
  const [genres, setGenres] = useState<NamedRef[]>([]);
  useEffect(() => {
    api.tmdbGenres().then(setGenres).catch(() => {});
  }, []);
  const list = useEndless(`browse:${genre?.id ?? ""}:${keyword?.id ?? ""}`, (p) => api.tmdbBrowse(genre?.id ?? null, keyword?.id ?? null, p));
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
      <Grid list={list} />
    </div>
  );
}

/** "New / Popular on digital & Blu-ray" as a full page that keeps loading. */
export function CategoryView({ cat }: { cat: Category }) {
  const c = CATEGORIES[cat];
  const list = useEndless(`cat:${cat}`, (p) => {
    const today = iso(new Date());
    return api.tmdbDiscover(daysAgo(c.from), today, c.minVotes, p).then((results) => ({ results }));
  });
  return (
    <div className="discover">
      <h1 className="browse-title">{t(c.title)}</h1>
      <p className="muted small">{t("Most popular first. Only movies already out on digital or Blu-ray.")}</p>
      <Grid list={list} />
    </div>
  );
}
