import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { askTmdb, knownTitles } from "./findTitle";
import { day, t } from "./i18n";
import { Icon } from "./Icon";
import type { Target } from "./nav";
import { WatchedMark } from "./Posters";
import { type Found, foundKey, isTv, type Live, rankTitles } from "./titleRank";
import { useWatched } from "./useWatched";

const MAX = 7;
/** Wait for a pause in typing before asking TMDB. */
const PAUSE_MS = 150;

/** The search field in the top bar. Suggestions appear while you type: click one
 * (or arrows + Enter) to open it. Enter with none picked searches the text.
 * Famous titles show at once; TMDB's answers join them a moment later. */
export default function SearchBox({ hasTmdbKey, onOpen }: { hasTmdbKey: boolean; onOpen: (t: Target) => void }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  /** TMDB's last answer and the text it was for; null data = it failed (Enter shows the reason) */
  const [live, setLive] = useState<{ query: string; data: Live | null } | null>(null);
  // by key: the list can change under the highlight when TMDB answers
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const watched = useWatched();
  const query = text.trim();
  const active = open && hasTmdbKey && query.length >= 2;

  useEffect(() => {
    if (!active) return;
    let alive = true; // older answers never replace newer ones
    const id = window.setTimeout(() => {
      askTmdb(query).then(
        (data) => alive && setLive({ query, data }),
        () => alive && setLive({ query, data: null }),
      );
    }, PAUSE_MS);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [query, active]);

  const known = knownTitles();
  const answered = live?.query === query;
  const hits = useMemo(
    () => (active ? rankTitles(query, known, live?.data ?? undefined, !answered, MAX) : []),
    [query, active, known, live],
  );
  const picked = pickedKey === null ? -1 : hits.findIndex((f) => foundKey(f) === pickedKey);
  const setPicked = (i: number) => setPickedKey(i < 0 ? null : foundKey(hits[i]));

  useEffect(() => {
    list.current?.children[picked]?.scrollIntoView({ block: "nearest" });
  }, [picked]);

  const count = hits.length;
  // "Nothing found" only once TMDB has said so
  const shown = active && (count > 0 || (answered && live?.data !== null));

  function choose(f: Found) {
    setOpen(false);
    if (f.kind === "person") {
      setText(f.person.name);
      onOpen({ kind: "person", id: f.person.id, name: f.person.name });
    } else {
      setText(f.hit.title);
      onOpen({ kind: isTv(f.hit) ? "tv" : "id", id: f.hit.id });
    }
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
      setPicked(((picked + 1 + (e.key === "ArrowDown" ? 1 : count)) % (count + 1)) - 1);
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
          setPickedKey(null);
          setOpen(true);
        }}
        onClick={() => {
          setPickedKey(null);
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
          {hits.map((f, i) => (
            <div
              key={foundKey(f)}
              id={`suggestion-${i}`}
              role="option"
              aria-selected={i === picked}
              className={`sg ${i === picked ? "on" : ""}`}
              onMouseMove={() => i !== picked && setPicked(i)}
              onClick={() => choose(f)}
            >
              <Row f={f} watched={f.kind === "title" && !isTv(f.hit) && watched(f.hit.id)} />
            </div>
          ))}
        </div>
      )}
    </form>
  );
}

function Row({ f, watched }: { f: Found; watched: boolean }) {
  if (f.kind === "person")
    return (
      <>
        {f.person.profileUrl ? <img src={f.person.profileUrl} alt="" /> : <span className="sg-noposter"><Icon name="film" size={20} /></span>}
        <span className="sg-text">
          <span className="sg-title">{f.person.name}</span>
          <span className="sg-meta">{f.person.titles.map((h) => h.title).join(", ")}</span>
        </span>
      </>
    );
  const h = f.hit;
  const date = h.releaseDate ? day(h.releaseDate) : h.year;
  return (
    <>
      {h.posterUrl ? <img src={h.posterUrl.replace("/w342/", "/w154/")} alt="" /> : <span className="sg-noposter"><Icon name={isTv(h) ? "tv" : "film"} size={20} /></span>}
      <span className="sg-text">
        <span className="sg-title">{h.title}</span>
        {h.originalTitle && h.originalTitle !== h.title && <span className="sg-orig">{h.originalTitle}</span>}
        <span className="sg-meta">
          {[isTv(h) ? t("TV show") : t("Movie"), date, h.voteCount && h.voteAverage ? `★ ${h.voteAverage.toFixed(1)}` : null].filter(Boolean).join(" · ")}
        </span>
      </span>
      {watched && <WatchedMark />}
    </>
  );
}
