import { FormEvent, useEffect, useState } from "react";
import { api, Connected, Settings } from "./api";
import ConnectScreen from "./ConnectScreen";
import DownloadsView from "./DownloadsView";
import MovieView from "./MovieView";
import PrefsBar from "./PrefsBar";
import { Prefs } from "./rank";
import SettingsScreen from "./SettingsScreen";
import { DownloadsContext, useDownloads } from "./useDownloads";
import "./App.css";

type View = "search" | "downloads" | "settings";

export default function App() {
  const [conn, setConn] = useState<Connected | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>("search");
  const [booting, setBooting] = useState(true);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string | null>(null);
  const downloads = useDownloads(!!conn);

  // Auto-connect when a saved password exists (or auth is bypassed).
  useEffect(() => {
    (async () => {
      try {
        const s = await api.loadSettings();
        setSettings(s);
        if (s.hasSavedPassword || s.username === "") {
          setConn(await api.connect(s.url, s.username, null, s.rememberPassword));
        }
      } catch {
        // fall through to the connect screen
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  async function disconnect() {
    await api.disconnect();
    setConn(null);
    setView("search");
  }

  async function savePrefs(prefs: Prefs) {
    if (!settings) return;
    const next = { ...settings, prefs };
    setSettings(next);
    try {
      setSettings(await api.saveSettings(next));
    } catch {
      // keep the in-memory change
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!input.trim()) return;
    setQuery(input.trim());
    setView("search");
  }

  if (booting) return <div className="center muted">Connecting…</div>;
  if (!conn || !settings)
    return (
      <ConnectScreen
        onConnected={async (c) => {
          setSettings(await api.loadSettings());
          setConn(c);
        }}
      />
    );

  const active = downloads.items.filter((d) => !d.complete).length;
  const readyCount = downloads.items.filter((d) => d.ready?.ready && !d.complete).length;

  return (
    <DownloadsContext.Provider value={downloads}>
      <div className="app">
        <header className="topbar">
          <div className="brand" onClick={() => setView("search")}>qBit Launcher</div>
          <form className="searchbar" onSubmit={submit}>
            <input autoFocus value={input} onChange={(e) => setInput(e.target.value)} placeholder="Search a movie… (e.g. Dune 2021)" />
            <button type="submit">Search</button>
          </form>
          <nav>
            <button className={`tab ${view === "search" ? "on" : ""}`} onClick={() => setView("search")}>Movie</button>
            <button className={`tab ${view === "downloads" ? "on" : ""}`} onClick={() => setView("downloads")}>
              Downloads
              {active > 0 && <span className={`count ${readyCount ? "ready" : ""}`}>{active}</span>}
            </button>
            <button className={`tab ${view === "settings" ? "on" : ""}`} onClick={() => setView("settings")} title="Settings">⚙</button>
          </nav>
        </header>

        {view !== "settings" && <PrefsBar prefs={settings.prefs} onChange={savePrefs} />}

        <main className="content">
          <div style={{ display: view === "search" ? "block" : "none" }}>
            {query ? (
              <MovieView
                query={query}
                prefs={settings.prefs}
                onPrefs={savePrefs}
                hasTmdbKey={!!settings.tmdbKey}
                onOpenSettings={() => setView("settings")}
                onStarted={(hash) => {
                  setHighlight(hash);
                  downloads.refresh();
                  setView("downloads");
                }}
              />
            ) : (
              <div className="home">
                <h1>What do you want to watch?</h1>
                <p className="muted">
                  Type a movie title above. Pick your audio language, subtitles and quality in the bar, and the launcher picks
                  the best release for you.
                </p>
                {!settings.tmdbKey && (
                  <p>
                    First, add your free TMDB key in <button className="link" onClick={() => setView("settings")}>Settings</button>.
                  </p>
                )}
              </div>
            )}
          </div>
          {view === "downloads" && <DownloadsView highlight={highlight} />}
          {view === "settings" && (
            <SettingsScreen
              settings={settings}
              connectedUrl={conn.url}
              qbtVersion={conn.version}
              onSaved={(s) => {
                setSettings(s);
                setView("search");
              }}
              onBack={() => setView("search")}
              onChangeConnection={disconnect}
            />
          )}
        </main>
      </div>
    </DownloadsContext.Provider>
  );
}
