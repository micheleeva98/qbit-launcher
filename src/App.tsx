import { FormEvent, useEffect, useState } from "react";
import { api, Connected, Settings } from "./api";
import ConnectScreen from "./ConnectScreen";
import HomeView from "./HomeView";
import LibraryView from "./LibraryView";
import MovieView, { Target } from "./MovieView";
import PrefsBar from "./PrefsBar";
import { Prefs } from "./rank";
import SettingsScreen from "./SettingsScreen";
import SetupWizard from "./SetupWizard";
import { DownloadsContext, useDownloads } from "./useDownloads";
import { useWatchlist, WatchlistContext } from "./useWatchlist";
import WatchlistView from "./WatchlistView";
import "./App.css";

type View = "home" | "library" | "watchlist" | "settings";

export default function App() {
  const [conn, setConn] = useState<Connected | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>("home");
  const [booting, setBooting] = useState(true);
  const [wizard, setWizard] = useState(false);
  const [input, setInput] = useState("");
  const [target, setTarget] = useState<Target | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const downloads = useDownloads(!!conn, !!(settings?.osApiKey && settings?.osUsername));
  const watchlist = useWatchlist(!!conn, settings);

  // Auto-connect when a saved password exists (or auth is bypassed).
  // The backend starts qBittorrent itself if it isn't running.
  useEffect(() => {
    (async () => {
      try {
        const s = await api.loadSettings();
        setSettings(s);
        if (!s.setupDone && !s.tmdbKey) {
          setWizard(true);
          return;
        }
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
    setView("home");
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

  function openMovie(t: Target) {
    setTarget(t);
    setView("home");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (input.trim()) openMovie({ kind: "query", q: input.trim() });
  }

  if (booting) return <div className="center muted">Starting…</div>;
  if (wizard && settings)
    return (
      <SetupWizard
        initial={settings}
        onDone={(s, c) => {
          setSettings(s);
          setConn(c);
          setWizard(false);
        }}
      />
    );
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
  const found = watchlist.items.filter((w) => w.found).length;
  const tab = (v: View, label: React.ReactNode, title?: string) => (
    <button
      className={`tab ${view === v ? "on" : ""}`}
      title={title}
      onClick={() => {
        if (v === "home" && view === "home") setTarget(null);
        setView(v);
      }}
    >
      {label}
    </button>
  );

  return (
    <DownloadsContext.Provider value={downloads}>
      <WatchlistContext.Provider value={watchlist}>
        <div className="app">
          <header className="topbar">
            <div className="brand" onClick={() => { setTarget(null); setView("home"); }}>qBit Launcher</div>
            <form className="searchbar" onSubmit={submit}>
              <input autoFocus value={input} onChange={(e) => setInput(e.target.value)} placeholder="Search a movie… (e.g. Dune 2021)" />
              <button type="submit">Search</button>
            </form>
            <nav>
              {tab("home", "Home")}
              {tab(
                "library",
                <>
                  Library
                  {active > 0 && <span className={`count ${readyCount ? "ready" : ""}`}>{active}</span>}
                </>,
              )}
              {tab(
                "watchlist",
                <>
                  Watchlist
                  {found > 0 && <span className="count ready">{found}</span>}
                </>,
              )}
              {tab("settings", "⚙", "Settings")}
            </nav>
          </header>

          {view === "home" && target && <PrefsBar prefs={settings.prefs} onChange={savePrefs} />}

          <main className="content">
            <div style={{ display: view === "home" ? "block" : "none" }}>
              {target ? (
                <MovieView
                  target={target}
                  prefs={settings.prefs}
                  onPrefs={savePrefs}
                  hasTmdbKey={!!settings.tmdbKey}
                  onOpenSettings={() => setView("settings")}
                  onStarted={(hash) => {
                    setHighlight(hash);
                    downloads.refresh();
                    setView("library");
                  }}
                />
              ) : (
                <HomeView
                  hasTmdbKey={!!settings.tmdbKey}
                  onOpen={(id) => openMovie({ kind: "id", id })}
                  onOpenSettings={() => setView("settings")}
                />
              )}
            </div>
            {view === "library" && <LibraryView highlight={highlight} deleteAfterDays={settings.deleteAfterDays} />}
            {view === "watchlist" && <WatchlistView onOpen={(id) => openMovie({ kind: "id", id })} />}
            {view === "settings" && (
              <SettingsScreen
                settings={settings}
                connectedUrl={conn.url}
                qbtVersion={conn.version}
                onSaved={(s) => {
                  setSettings(s);
                  setView("home");
                }}
                onBack={() => setView("home")}
                onChangeConnection={disconnect}
                onRunSetup={() => setWizard(true)}
              />
            )}
          </main>
        </div>
      </WatchlistContext.Provider>
    </DownloadsContext.Provider>
  );
}
