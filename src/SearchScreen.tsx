import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, Connected, formatSize, SearchPlugin, SearchResult, Settings, TmdbItem } from "./api";
import { applyFilters, emptyFilters, Filters, Row } from "./filters";
import FilterSidebar from "./FilterSidebar";
import TitleStrip, { Group } from "./TitleStrip";
import DetailPanel from "./DetailPanel";
import { LANGUAGE_NAMES, parseRelease, titleKey } from "./parse";

type SortKey = "fileName" | "fileSize" | "nbSeeders" | "nbLeechers" | "res";
type AddState = "adding" | "added" | { error: string };
type TmdbState = { item?: TmdbItem | null; loading: boolean; error?: string };

const POLL_MS = 1000;
const PAGE = 500;
const MAX_GROUPS = 15;
const TMDB_CONCURRENCY = 3;
const RES_RANK: Record<string, number> = { "2160p": 4, "1080p": 3, "720p": 2, SD: 1 };

export default function SearchScreen({
  conn,
  settings,
  onDisconnect,
  onOpenSettings,
}: {
  conn: Connected;
  settings: Settings;
  onDisconnect: () => void;
  onOpenSettings: () => void;
}) {
  const [plugins, setPlugins] = useState<SearchPlugin[] | null>(null);
  const [plugin, setPlugin] = useState("enabled");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "nbSeeders", desc: true });
  const [adds, setAdds] = useState<Record<string, AddState>>({});
  const [filters, setFilters] = useState<Filters>(() => emptyFilters(settings.preferredLanguages, settings.hideCam));
  const [selected, setSelected] = useState<string | null>(null);
  const [tmdb, setTmdb] = useState<Record<string, TmdbState>>({});
  const searchId = useRef<number | null>(null);
  const timer = useRef<number | null>(null);
  const tmdbQueue = useRef<string[]>([]);
  const tmdbActive = useRef(0);
  const tmdbEpoch = useRef(0);

  useEffect(() => {
    api.listPlugins().then(setPlugins).catch((e) => setError(String(e)));
    return () => {
      stopPolling();
      if (searchId.current !== null) api.searchDelete(searchId.current).catch(() => {});
    };
  }, []);

  // Settings changed: re-apply default filters.
  const prefKey = settings.preferredLanguages.join(",") + settings.hideCam;
  const firstPref = useRef(true);
  useEffect(() => {
    if (firstPref.current) {
      firstPref.current = false;
      return;
    }
    setFilters((f) => ({ ...f, languages: new Set(settings.preferredLanguages), hideCam: settings.hideCam }));
  }, [prefKey]);

  const enabled = (plugins ?? []).filter((p) => p.enabled);

  const categories = useMemo(() => {
    const src = plugin === "enabled" ? enabled : enabled.filter((p) => p.name === plugin);
    const map = new Map<string, string>();
    src.forEach((p) => p.supportedCategories.forEach((c) => map.set(c.id, c.name)));
    map.set("all", "All categories");
    return [...map.entries()];
  }, [plugins, plugin]);

  // ---- parsing + grouping -------------------------------------------------
  const rows: Row[] = useMemo(
    () =>
      results.map((r) => {
        const p = parseRelease(r.fileName);
        return { ...r, p, key: titleKey(p) };
      }),
    [results],
  );

  const rawGroups = useMemo(() => {
    const m = new Map<string, { title: string; year?: number; isTv: boolean; count: number; seeds: number; years: Map<number, number> }>();
    for (const r of rows) {
      let g = m.get(r.key);
      if (!g) {
        g = { title: r.p.title, isTv: r.p.season !== undefined, count: 0, seeds: 0, years: new Map() };
        m.set(r.key, g);
      }
      g.count++;
      g.seeds += Math.max(0, r.nbSeeders);
      if (r.p.year) g.years.set(r.p.year, (g.years.get(r.p.year) ?? 0) + 1);
    }
    return [...m.entries()]
      .map(([key, g]) => ({
        key,
        ...g,
        year: [...g.years.entries()].sort((a, b) => b[1] - a[1])[0]?.[0],
      }))
      .filter((g) => g.title.length > 1)
      .sort((a, b) => b.seeds - a.seeds || b.count - a.count)
      .slice(0, MAX_GROUPS);
  }, [rows]);

  // Queue TMDB lookups for new groups.
  useEffect(() => {
    if (!settings.tmdbKey) return;
    const fresh = rawGroups.filter((g) => !tmdb[g.key] && !tmdbQueue.current.includes(g.key));
    if (!fresh.length) return;
    tmdbQueue.current.push(...fresh.map((g) => g.key));
    setTmdb((t) => {
      const n = { ...t };
      fresh.forEach((g) => (n[g.key] = { loading: true }));
      return n;
    });
    pumpTmdb();
  }, [rawGroups, settings.tmdbKey]);

  function pumpTmdb() {
    const epoch = tmdbEpoch.current;
    while (tmdbActive.current < TMDB_CONCURRENCY && tmdbQueue.current.length) {
      const key = tmdbQueue.current.shift()!;
      const g = rawGroupsRef.current.find((x) => x.key === key);
      if (!g) continue;
      tmdbActive.current++;
      api
        .tmdbLookup(g.title, g.year, g.isTv)
        .then((item) => epoch === tmdbEpoch.current && setTmdb((t) => ({ ...t, [key]: { item, loading: false } })))
        .catch((e) => epoch === tmdbEpoch.current && setTmdb((t) => ({ ...t, [key]: { item: null, loading: false, error: String(e) } })))
        .finally(() => {
          tmdbActive.current--;
          if (epoch === tmdbEpoch.current) pumpTmdb();
        });
    }
  }
  const rawGroupsRef = useRef(rawGroups);
  rawGroupsRef.current = rawGroups;

  // Merge groups that TMDB says are the same title.
  const groups: Group[] = useMemo(() => {
    const out: Group[] = [];
    const byId = new Map<string, Group>();
    for (const g of rawGroups) {
      const st = tmdb[g.key];
      const id = st?.item ? `${st.item.mediaType}:${st.item.id}` : null;
      const existing = id ? byId.get(id) : undefined;
      if (existing) {
        existing.keys.push(g.key);
        existing.count += g.count;
        existing.seeds += g.seeds;
        continue;
      }
      const ng: Group = {
        keys: [g.key],
        title: g.title,
        year: g.year,
        isTv: g.isTv,
        count: g.count,
        seeds: g.seeds,
        tmdb: st?.item,
        loading: !!st?.loading,
      };
      out.push(ng);
      if (id) byId.set(id, ng);
    }
    return out;
  }, [rawGroups, tmdb]);

  const selectedGroup = groups.find((g) => g.keys[0] === selected) ?? null;
  const runtimeByKey = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of groups) if (g.tmdb?.runtime && g.tmdb.mediaType === "movie") g.keys.forEach((k) => m.set(k, g.tmdb!.runtime!));
    return m;
  }, [groups]);

  function selectGroup(g: Group | null) {
    setSelected(g ? g.keys[0] : null);
    setFilters((f) => ({ ...f, titles: new Set(g ? g.keys : []) }));
  }

  // Keep the title filter in sync when merged groups gain keys.
  useEffect(() => {
    if (selectedGroup && selectedGroup.keys.length !== filters.titles.size) {
      setFilters((f) => ({ ...f, titles: new Set(selectedGroup.keys) }));
    }
  }, [selectedGroup?.keys.length]);

  // ---- search lifecycle ---------------------------------------------------
  function stopPolling() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }

  async function poll(id: number, offset: number) {
    try {
      const r = await api.searchResults(id, offset, PAGE);
      if (searchId.current !== id) return;
      if (r.results.length) setResults((prev) => [...prev, ...r.results]);
      const next = offset + r.results.length;
      if (r.status === "Stopped" && next >= r.total) {
        setRunning(false);
        return;
      }
      timer.current = window.setTimeout(() => poll(id, next), r.results.length === PAGE ? 0 : POLL_MS);
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  }

  async function startSearch(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    stopPolling();
    if (searchId.current !== null) {
      const old = searchId.current;
      api.searchStop(old).then(() => api.searchDelete(old)).catch(() => {});
    }
    tmdbEpoch.current++;
    tmdbQueue.current = [];
    tmdbActive.current = 0;
    setTmdb({});
    setResults([]);
    setAdds({});
    setSelected(null);
    setFilters((f) => ({ ...f, titles: new Set(), text: "" }));
    setError(null);
    setRunning(true);
    try {
      const id = await api.searchStart(query.trim(), plugin, category);
      searchId.current = id;
      poll(id, 0);
    } catch (err) {
      setError(String(err));
      setRunning(false);
    }
  }

  async function stopSearch() {
    stopPolling();
    setRunning(false);
    if (searchId.current !== null) await api.searchStop(searchId.current).catch(() => {});
  }

  async function add(r: Row) {
    setAdds((a) => ({ ...a, [r.fileUrl]: "adding" }));
    try {
      await api.addTorrent(r.fileUrl, r.engineName ?? null);
      setAdds((a) => ({ ...a, [r.fileUrl]: "added" }));
    } catch (e) {
      setAdds((a) => ({ ...a, [r.fileUrl]: { error: String(e) } }));
    }
  }

  // ---- table --------------------------------------------------------------
  const visible = useMemo(() => {
    const out = applyFilters(rows, filters);
    const val = (r: Row) => (sort.key === "res" ? RES_RANK[r.p.resolution ?? ""] ?? 0 : r[sort.key]);
    out.sort((a, b) => {
      const av = val(a);
      const bv = val(b);
      const c = typeof av === "string" ? av.localeCompare(bv as string) : (av as number) - (bv as number);
      return sort.desc ? -c : c;
    });
    return out;
  }, [rows, filters, sort]);

  function header(key: SortKey, label: string, cls = "") {
    const active = sort.key === key;
    return (
      <th className={`sortable ${cls}`} onClick={() => setSort({ key, desc: active ? !sort.desc : key !== "fileName" })}>
        {label}
        {active ? (sort.desc ? " ▼" : " ▲") : ""}
      </th>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <form className="searchbar" onSubmit={startSearch}>
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search movies, shows…" />
          <select value={plugin} onChange={(e) => { setPlugin(e.target.value); setCategory("all"); }}>
            <option value="enabled">All enabled plugins ({enabled.length})</option>
            {enabled.map((p) => (
              <option key={p.name} value={p.name}>{p.fullName}</option>
            ))}
          </select>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
          {running ? (
            <button type="button" onClick={stopSearch}>Stop</button>
          ) : (
            <button type="submit" disabled={!enabled.length}>Search</button>
          )}
        </form>
        <div className="conn muted small">
          qBittorrent {conn.version} · <button className="link" onClick={onOpenSettings}>Settings</button> ·{" "}
          <button className="link" onClick={onDisconnect}>Disconnect</button>
        </div>
      </header>

      {error && <div className="error banner">{error}</div>}
      {plugins !== null && !enabled.length && !error && (
        <div className="muted banner">No enabled search plugins in qBittorrent (View → Search Engine → Search plugins).</div>
      )}
      {!settings.tmdbKey && results.length > 0 && (
        <div className="muted banner small">
          Add a TMDB API key in <button className="link" onClick={onOpenSettings}>Settings</button> for posters, plots and trailers.
        </div>
      )}

      <div className="body">
        <FilterSidebar rows={rows} filters={filters} onChange={setFilters} />
        <main className="center-col">
          <TitleStrip groups={groups} selected={selected} onSelect={selectGroup} />
          <div className="status muted small">
            {running ? "Searching… " : ""}
            {results.length ? `${visible.length} of ${results.length} results` : running ? "" : "Type a title and press Search."}
          </div>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  {header("fileName", "Name")}
                  {header("res", "Res")}
                  {header("fileSize", "Size", "num")}
                  <th className="num" title="Estimated average bitrate: size ÷ TMDB runtime (movies only)">Mbps*</th>
                  {header("nbSeeders", "Seeds", "num")}
                  {header("nbLeechers", "Leech", "num")}
                  <th>Plugin</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r, i) => {
                  const st = adds[r.fileUrl];
                  const runtime = runtimeByKey.get(r.key);
                  const mbps = runtime && r.fileSize > 0 ? (r.fileSize * 8) / (runtime * 60) / 1e6 : null;
                  return (
                    <tr key={`${r.fileUrl}-${i}`}>
                      <td className="name">
                        <div className="fname" title={r.fileName}>{r.fileName}</div>
                        <Badges r={r} />
                      </td>
                      <td>{r.p.resolution ?? <span className="muted">?</span>}</td>
                      <td className="num">{formatSize(r.fileSize)}</td>
                      <td className="num muted">{mbps ? mbps.toFixed(1) : ""}</td>
                      <td className="num">{r.nbSeeders < 0 ? "?" : r.nbSeeders}</td>
                      <td className="num">{r.nbLeechers < 0 ? "?" : r.nbLeechers}</td>
                      <td className="muted small ellip">{r.engineName ?? hostOf(r.siteUrl)}</td>
                      <td>
                        {st === "added" ? (
                          <span className="ok">Added</span>
                        ) : st && typeof st === "object" ? (
                          <span className="error-inline" title={st.error}>
                            Failed · <button className="link" onClick={() => add(r)}>retry</button>
                          </span>
                        ) : (
                          <button disabled={st === "adding"} onClick={() => add(r)}>
                            {st === "adding" ? "…" : "Download"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </main>
        {selectedGroup && <DetailPanel group={selectedGroup} onClose={() => selectGroup(null)} />}
      </div>
    </div>
  );
}

function Badges({ r }: { r: Row }) {
  const p = r.p;
  const b: { t: string; c?: string }[] = [];
  if (p.season !== undefined)
    b.push({ t: p.episode !== undefined ? `S${pad(p.season)}E${pad(p.episode)}${p.episodeEnd ? `-${pad(p.episodeEnd)}` : ""}` : `S${pad(p.season)}${p.isPack ? " pack" : ""}` });
  if (p.source) b.push({ t: p.source, c: p.source === "CAM" ? "bad" : undefined });
  if (p.codec) b.push({ t: p.codec });
  if (p.tenBit) b.push({ t: "10bit" });
  p.hdr.forEach((h) => b.push({ t: h, c: "hdr" }));
  p.audio.forEach((a) => b.push({ t: a }));
  p.languages.forEach((l) => b.push({ t: l.toUpperCase(), c: "lang", }));
  if (p.multi && !p.languages.length) b.push({ t: "MULTI", c: "lang" });
  if (p.subtitles.length) b.push({ t: `SUB ${p.subtitles.map((s) => s.toUpperCase()).join("/")}`, c: "sub" });
  if (!b.length) return null;
  return (
    <div className="badges">
      {b.map((x, i) => (
        <span key={i} className={`badge ${x.c ?? ""}`} title={x.c === "lang" ? LANGUAGE_NAMES[x.t.toLowerCase()] : undefined}>
          {x.t}
        </span>
      ))}
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

function hostOf(u: string) {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
}
