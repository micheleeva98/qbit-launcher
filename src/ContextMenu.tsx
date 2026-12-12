import { createContext, MouseEvent as ReactMouseEvent, ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MovieHit, open as openUrl } from "./api";
import { t } from "./i18n";
import { useNav } from "./nav";
import { useFeedbackCtx } from "./useFeedback";
import { useWatchlistCtx } from "./useWatchlist";

export type MenuItem = { label: string; icon?: string; onClick: () => void; disabled?: boolean; danger?: boolean; title?: string } | "sep";

interface Menu {
  x: number;
  y: number;
  head?: string;
  items: MenuItem[];
}

type Show = (e: ReactMouseEvent | MouseEvent, items: MenuItem[], head?: string) => void;
const MenuContext = createContext<Show>(() => {});
export const useContextMenu = () => useContext(MenuContext);

/**
 * Right-click menus. Children call useContextMenu()(event, items). The
 * WebView's own menu (Reload, Print…) only shows in text fields and on
 * selected text, where Copy/Paste are useful.
 */
export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const show: Show = (e, items, head) => {
    e.preventDefault();
    e.stopPropagation();
    setPos(null);
    setMenu({ x: e.clientX, y: e.clientY, items, head });
  };

  useEffect(() => {
    const native = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      const editable = el?.closest("input, textarea, [contenteditable=true]");
      const selected = (window.getSelection()?.toString() ?? "").trim().length > 0;
      if (!editable && !selected) e.preventDefault();
    };
    window.addEventListener("contextmenu", native);
    return () => window.removeEventListener("contextmenu", native);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const out = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", out);
    document.addEventListener("keydown", esc);
    window.addEventListener("resize", close);
    // the wheel, not "scroll": pages also scroll themselves (restoring a position)
    document.addEventListener("wheel", close, { capture: true, passive: true });
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("mousedown", out);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("resize", close);
      document.removeEventListener("wheel", close, { capture: true });
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  // At the pointer, flipped left/up when it would leave the window.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const pad = 8;
    const left = menu.x + r.width > window.innerWidth - pad ? Math.max(pad, menu.x - r.width) : menu.x;
    const top = menu.y + r.height > window.innerHeight - pad ? Math.max(pad, menu.y - r.height) : menu.y;
    setPos({ left, top });
  }, [menu]);

  return (
    <MenuContext.Provider value={show}>
      {children}
      {menu && (
        <div ref={ref} className="more-menu ctx-menu" role="menu" style={pos ?? { visibility: "hidden", left: 0, top: 0 }} onContextMenu={(e) => e.preventDefault()}>
          {menu.head && <div className="more-head small muted"><span className="release-name">{menu.head}</span></div>}
          {menu.items.map((it, i) =>
            it === "sep" ? (
              <div key={i} className="more-sep" />
            ) : (
              <button
                key={i}
                role="menuitem"
                className={it.danger ? "danger-text" : undefined}
                disabled={it.disabled}
                title={it.title}
                onClick={() => {
                  setMenu(null);
                  it.onClick();
                }}
              >
                <span className="ctx-ic">{it.icon ?? ""}</span>
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </MenuContext.Provider>
  );
}

type MenuMovie = Pick<MovieHit, "id" | "title" | "year" | "posterUrl"> & Partial<MovieHit>;
const asHit = (m: MenuMovie): MovieHit => ({ originalTitle: "", overview: "", popularity: 0, voteCount: 0, ...m });

/**
 * Right-click actions for any movie or show card: open, watchlist, seen,
 * ratings, links. `extra` goes at the top (e.g. Play for a download).
 */
export function useMovieMenu() {
  const show = useContextMenu();
  const nav = useNav();
  const wl = useWatchlistCtx();
  const fb = useFeedbackCtx();
  return (e: ReactMouseEvent, m: MenuMovie, extra: MenuItem[] = []) => {
    const tv = m.media === "tv";
    const hit = asHit(m);
    const items: MenuItem[] = [...extra];
    if (extra.length) items.push("sep");
    items.push({ icon: "↗", label: tv ? t("Open show") : t("Open movie"), onClick: () => nav.go(tv ? { kind: "tv", id: m.id } : { kind: "id", id: m.id }) });
    if (!tv) {
      const onList = wl.has(m.id);
      const seen = fb.isSeen(m.id);
      const r = fb.rating(m.id);
      items.push(
        onList
          ? { icon: "☆", label: t("Remove from watchlist"), onClick: () => wl.remove(m.id) }
          : { icon: "★", label: t("Add to watchlist"), onClick: () => wl.add({ id: m.id, title: m.title, year: m.year, posterUrl: m.posterUrl }) },
        seen
          ? { icon: "↺", label: t("Not watched after all"), onClick: () => fb.unsee(m.id) }
          : { icon: "✓", label: t("Already watched"), title: t("Already watched: stop suggesting it, and use it for recommendations"), onClick: () => fb.markSeen(hit) },
        r === "liked"
          ? { icon: "👍", label: t("Remove “liked”"), onClick: () => fb.clearRating(m.id) }
          : { icon: "👍", label: t("Liked it / more like this"), onClick: () => fb.like(hit) },
        r === "disliked"
          ? { icon: "👎", label: t("Remove “not interested”"), onClick: () => fb.clearRating(m.id) }
          : { icon: "👎", label: t("Not interested / didn't like it"), onClick: () => fb.dislike(hit) },
      );
    }
    items.push(
      "sep",
      { icon: "🔗", label: t("Open on TMDB"), onClick: () => openUrl(`https://www.themoviedb.org/${tv ? "tv" : "movie"}/${m.id}`) },
    );
    if (!tv) items.push({ icon: "🔗", label: t("Open on Letterboxd"), onClick: () => openUrl(`https://letterboxd.com/tmdb/${m.id}/`) });
    items.push({
      icon: "📋",
      label: t("Copy title"),
      onClick: () => navigator.clipboard?.writeText(m.year ? `${m.title} (${m.year})` : m.title).catch(() => {}),
    });
    show(e, items, m.year ? `${m.title} (${m.year})` : m.title);
  };
}
