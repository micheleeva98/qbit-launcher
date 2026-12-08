import { FormEvent, useEffect, useState } from "react";
import { api, Connected, Settings } from "./api";
import ConnectScreen from "./ConnectScreen";
import HomeView from "./HomeView";
import LibraryView from "./LibraryView";
import BrowseView from "./BrowseView";
import MovieView from "./MovieView";
import { NavContext, Target } from "./nav";
import PersonView from "./PersonView";
import ShowView from "./ShowView";
import PrefsBar from "./PrefsBar";
import { Prefs } from "./rank";
import SettingsScreen from "./SettingsScreen";
import SetupWizard from "./SetupWizard";
import UpdateBanner from "./UpdateBanner";
import { DownloadsContext, useDownloads } from "./useDownloads";
import { useWatchlist, WatchlistContext } from "./useWatchlist";
import { FeedbackContext, useFeedback } from "./useFeedback";
import WatchlistView from "./WatchlistView";
import WatchedView from "./WatchedView";
import "./App.css";

type View = "home" | "library" | "watchlist" | "watched" | "settings";

export default function App() {
  const [conn, setConn] = useState<Connected | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>("home");
  const [booting, setBooting] = useState(true);
  const [wizard, setWizard] = useState(false);
  const [input, setInput] = useState("");
  // Home tab history: last entry is what's shown; empty = Home page.
  const [stack, setStack] = useState<Target[]>([]);
  const target = stack.length ? stack[stack.length - 1] : null;
  const setTarget = (t: Target | null) => setStack(t ? [t] : []);
  const [highlight, setHighlight] = useState<string | null>(null);
  const downloads = useDownloads(!!conn, !!(settings?.osApiKey && settings?.osUsername));
  const watchlist = useWatchlist(!!conn, settings);
  const feedback = useFeedback();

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

  function openMovie(t: Target, replace = false) {
    setStack((s) => (replace ? [t] : [...s, t].slice(-30)));
    setView("home");
    document.querySelector(".content")?.scrollTo(0, 0);
  }
  const nav = {
    go: (t: Target) => openMovie(t),
    back: () => setStack((s) => s.slice(0, -1)),
    canGoBack: stack.length > 0,
  };

  function submit(e: FormEvent) {
    e.preventDefault();
    if (input.trim()) openMovie({ kind: "query", q: input.trim() }, true);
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
    <NavContext.Provider value={nav}>
    <FeedbackContext.Provider value={feedback}>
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
              {tab("home", <><span className="tab-icon">⌂</span>Home</>)}
              {tab(
                "library",
                <>
                  <span className="tab-icon">▤</span>Library
                  {active > 0 && <span className={`count ${readyCount ? "ready" : ""}`}>{active}</span>}
                </>,
              )}
              {tab(
                "watchlist",
                <>
                  <span className="tab-icon">☆</span>Watchlist
                  {found > 0 && <span className="count ready">{found}</span>}
                </>,
              )}
              {tab("watched", <><span className="tab-icon">✓</span>Watched</>)}
              {tab("settings", "⚙", "Settings")}
            </nav>
          </header>
          <UpdateBanner />

          {view === "home" && target && (target.kind === "query" || target.kind === "id" || target.kind === "tv") && (
            <PrefsBar prefs={settings.prefs} onChange={savePrefs} />
          )}

          <main className="content">
            <div style={{ display: view === "home" ? "block" : "none" }}>
              {target && (
                <button className="link back" onClick={nav.back}>← Back</button>
              )}
              {target?.kind === "tv" ? (
                <ShowView
                  id={target.id}
                  prefs={settings.prefs}
                  onPrefs={savePrefs}
                  onStarted={(hash) => {
                    setHighlight(hash);
                    downloads.refresh();
                    setView("library");
                  }}
                />
              ) : target?.kind === "person" ? (
                <PersonView id={target.id} />
              ) : target?.kind === "browse" ? (
                <BrowseView genre={target.genre} keyword={target.keyword} />
              ) : target ? (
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
                <HomeView hasTmdbKey={!!settings.tmdbKey} onOpenSettings={() => setView("settings")} />
              )}
            </div>
            {view === "library" && (
              <LibraryView highlight={highlight} deleteAfterDays={settings.deleteAfterDays} autoNext={settings.autoNextEpisode} prefs={settings.prefs} />
            )}
            {view === "watched" && <WatchedView />}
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
    </FeedbackContext.Provider>
    </NavContext.Provider>
  );
}
