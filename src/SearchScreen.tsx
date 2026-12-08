import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, Connected, formatSize, SearchPlugin, SearchResult } from "./api";

type SortKey = "fileName" | "fileSize" | "nbSeeders" | "nbLeechers";
type AddState = "adding" | "added" | { error: string };

const POLL_MS = 1000;
const PAGE = 500;

export default function SearchScreen({ conn, onDisconnect }: { conn: Connected; onDisconnect: () => void }) {
  const [plugins, setPlugins] = useState<SearchPlugin[] | null>(null);
  const [plugin, setPlugin] = useState("enabled");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "nbSeeders", desc: true });
  const [adds, setAdds] = useState<Record<string, AddState>>({});
  const searchId = useRef<number | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    api.listPlugins().then(setPlugins).catch((e) => setError(String(e)));
    return () => {
      stopPolling();
      if (searchId.current !== null) api.searchDelete(searchId.current).catch(() => {});
    };
  }, []);

  const enabled = (plugins ?? []).filter((p) => p.enabled);

  // Categories offered by the selected plugin(s).
  const categories = useMemo(() => {
    const src = plugin === "enabled" ? enabled : enabled.filter((p) => p.name === plugin);
    const map = new Map<string, string>();
    src.forEach((p) => p.supportedCategories.forEach((c) => map.set(c.id, c.name)));
    map.set("all", "All categories");
    return [...map.entries()];
  }, [plugins, plugin]);

  function stopPolling() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }

  async function poll(id: number, offset: number) {
    try {
      const r = await api.searchResults(id, offset, PAGE);
      if (searchId.current !== id) return; // superseded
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
    setResults([]);
    setAdds({});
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

  async function add(r: SearchResult) {
    setAdds((a) => ({ ...a, [r.fileUrl]: "adding" }));
    try {
      await api.addTorrent(r.fileUrl, { downloader: r.engineName ?? undefined });
      setAdds((a) => ({ ...a, [r.fileUrl]: "added" }));
    } catch (e) {
      setAdds((a) => ({ ...a, [r.fileUrl]: { error: String(e) } }));
    }
  }

  const sorted = useMemo(() => {
    const out = [...results];
    out.sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      const c = typeof av === "string" ? av.localeCompare(bv as string) : (av as number) - (bv as number);
      return sort.desc ? -c : c;
    });
    return out;
  }, [results, sort]);

  function header(key: SortKey, label: string, cls = "") {
    const active = sort.key === key;
    return (
      <th
        className={`sortable ${cls}`}
        onClick={() => setSort({ key, desc: active ? !sort.desc : key !== "fileName" })}
      >
        {label} {active ? (sort.desc ? "▼" : "▲") : ""}
      </th>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <form className="searchbar" onSubmit={startSearch}>
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" />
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
          qBittorrent {conn.version} · <button className="link" onClick={onDisconnect}>Disconnect</button>
        </div>
      </header>

      {error && <div className="error banner">{error}</div>}
      {plugins !== null && !enabled.length && !error && (
        <div className="muted banner">No enabled search plugins found in qBittorrent.</div>
      )}

      <div className="status muted small">
        {running ? `Searching… ${results.length} results` : results.length ? `${results.length} results` : ""}
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              {header("fileName", "Name")}
              {header("fileSize", "Size", "num")}
              {header("nbSeeders", "Seeds", "num")}
              {header("nbLeechers", "Leech", "num")}
              <th>Source</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => {
              const st = adds[r.fileUrl];
              return (
                <tr key={`${r.fileUrl}-${i}`}>
                  <td className="name" title={r.fileName}>{r.fileName}</td>
                  <td className="num">{formatSize(r.fileSize)}</td>
                  <td className="num">{r.nbSeeders < 0 ? "?" : r.nbSeeders}</td>
                  <td className="num">{r.nbLeechers < 0 ? "?" : r.nbLeechers}</td>
                  <td className="muted small">{r.engineName ?? hostOf(r.siteUrl)}</td>
                  <td>
                    {st === "added" ? (
                      <span className="ok">Added</span>
                    ) : st && typeof st === "object" ? (
                      <span className="error-inline" title={st.error}>Failed · <button className="link" onClick={() => add(r)}>retry</button></span>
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
    </div>
  );
}

function hostOf(u: string) {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
}
