import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import { MovieHit } from "./api";
import { suggestTitles } from "./findTitle";
import { day, t } from "./i18n";
import { Icon } from "./Icon";
import type { Target } from "./nav";
import { WatchedMark } from "./Posters";
import { useWatched } from "./useWatched";

const MAX = 7;
/** Wait for a pause in typing before asking TMDB. */
const PAUSE_MS = 200;

/** The search field in the top bar. Suggestions appear while you type: click one
 * (or arrows + Enter) to open it. Enter with none picked searches the text. */
export default function SearchBox({ hasTmdbKey, onOpen }: { hasTmdbKey: boolean; onOpen: (t: Target) => void }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  // null = no answer yet (or TMDB failed: Enter shows the reason)
  const [hits, setHits] = useState<MovieHit[] | null>(null);
  const [picked, setPicked] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const watched = useWatched();
  const query = text.trim();

  useEffect(() => {
    if (query.length < 2) setHits(null);
    if (!open || !hasTmdbKey || query.length < 2) return;
    let alive = true; // older answers never replace newer ones
    const show = (h: MovieHit[] | null) => {
      if (!alive) return;
      setHits(h);
      setPicked(-1);
    };
    const id = window.setTimeout(() => {
      suggestTitles(query).then((h) => show(h.slice(0, MAX)), () => show(null));
    }, PAUSE_MS);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [query, open, hasTmdbKey]);

  useEffect(() => {
    list.current?.children[picked]?.scrollIntoView({ block: "nearest" });
  }, [picked]);

  const shown = open && query.length >= 2 && hits !== null;
  const count = shown ? hits.length : 0;

  function choose(h: MovieHit) {
    setText(h.title);
    setOpen(false);
    onOpen({ kind: h.media === "tv" ? "tv" : "id", id: h.id });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!query) return;
    setOpen(false);
    onOpen({ kind: "query", q: query });
  }
  function onKeyDown(e: KeyboardEvent) {
    if (!shown) return;
    if (count && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      // -1 is the text field itself
      setPicked((p) => ((p + 1 + (e.key === "ArrowDown" ? 1 : count)) % (count + 1)) - 1);
    } else if (e.key === "Escape") {
      setOpen(false);
    } else if (e.key === "Enter" && picked >= 0 && hits[picked]) {
      choose(hits[picked]);
    } else return;
    e.preventDefault();
    e.stopPropagation(); // TV mode moves the focus with the same keys
  }

  return (
    <form className="searchbar" onSubmit={submit}>
      <Icon name="search" size={17} />
      <input
        autoFocus
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls="search-suggestions"
        aria-activedescendant={shown && picked >= 0 ? `suggestion-${picked}` : undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setPicked(-1);
          setOpen(true);
        }}
        onClick={() => {
          setPicked(-1);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder={t("Search a movie or TV show… (e.g. Dune 2021)")}
      />
      <button type="submit" className="sr-only" tabIndex={-1}>{t("Search")}</button>
      {shown && (
        // mousedown would take the focus from the field and close the list before the click
        <div className="suggestions" id="search-suggestions" role="listbox" ref={list} onMouseDown={(e) => e.preventDefault()}>
          {!hits.length && <div className="sg-none">{t("Nothing found.")}</div>}
          {hits.map((h, i) => {
            const tv = h.media === "tv";
            const date = h.releaseDate ? day(h.releaseDate) : h.year;
            return (
              <div
                key={`${h.media}-${h.id}`}
                id={`suggestion-${i}`}
                role="option"
                aria-selected={i === picked}
                className={`sg ${i === picked ? "on" : ""}`}
                onMouseMove={() => i !== picked && setPicked(i)}
                onClick={() => choose(h)}
              >
                {h.posterUrl ? <img src={h.posterUrl.replace("/w342/", "/w154/")} alt="" /> : <span className="sg-noposter"><Icon name={tv ? "tv" : "film"} size={20} /></span>}
                <span className="sg-text">
                  <span className="sg-title">{h.title}</span>
                  {h.originalTitle && h.originalTitle !== h.title && <span className="sg-orig">{h.originalTitle}</span>}
                  <span className="sg-meta">
                    {[tv ? t("TV show") : t("Movie"), date, h.voteCount && h.voteAverage ? `★ ${h.voteAverage.toFixed(1)}` : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {!tv && watched(h.id) && <WatchedMark />}
              </div>
            );
          })}
        </div>
      )}
    </form>
  );
}
