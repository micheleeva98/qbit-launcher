import { Icon } from "./Icon";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PageKeyContext, rowScroll } from "./scrollMemory";
import { ContextMenuProvider } from "./ContextMenu";
import { api, Connected, Settings } from "./api";
import ConnectScreen from "./ConnectScreen";
import HomeView from "./HomeView";
import LibraryView, { LibCtx } from "./LibraryView";
import DownloadDock from "./DownloadDock";
import BrowseView, { CategoryView } from "./BrowseView";
import MovieView from "./MovieView";
import { NavContext, Target } from "./nav";
import PersonView from "./PersonView";
import ShowView from "./ShowView";
import { PrefsAppliedContext, PrefsEditor, PrefsPill } from "./PrefsBar";
import { TonightPrecheck } from "./Tonight";
import { Prefs } from "./rank";
import { knownTitles, loadKnown } from "./findTitle";
import SearchBox from "./SearchBox";
import SettingsScreen from "./SettingsScreen";
import SetupWizard from "./SetupWizard";
import UpdateBanner from "./UpdateBanner";
import { listen } from "@tauri-apps/api/event";
import { DownloadsContext, notify, useDownloads } from "./useDownloads";
import { useWatchlist, WatchlistContext } from "./useWatchlist";
import { FeedbackContext, useFeedback } from "./useFeedback";
import WatchlistView from "./WatchlistView";
import WatchedView from "./WatchedView";
import { useTvMode } from "./tvmode";
import { setUiLang, t, tn } from "./i18n";
import { BlocklistContext, useBlocklist } from "./useBlocklist";
import { FollowsContext, useFollows } from "./useFollows";
import { RescueContext, useRescue } from "./rescue";
import AlertsButton from "./AlertsPanel";
import { usePhoneRequests } from "./usePhoneRequests";
import HealthView from "./HealthView";
import { useStored } from "./stored";
import Backdrop from "./Backdrop";
import { resolveTheme } from "./seasons";
import "./App.css";
import "./look.css";

type View = "home" | "library" | "watchlist" | "watched" | "settings" | "health";

export default function App() {
  const [conn, setConn] = useState<Connected | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>("home");
  const [booting, setBooting] = useState(true);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [wizard, setWizard] = useState(false);
  // Home tab history: last entry is what's shown; empty = Home page.
  const [stack, setStack] = useState<Target[]>([]);
  const target = stack.length ? stack[stack.length - 1] : null;
  const setTarget = (t: Target | null) => setStack(t ? [t] : []);
  // Scroll position per page (each Home history step, each tab): Back and
  // tab switches return exactly where you were.
  const scrollKey = view === "home" ? `home:${stack.length}` : view;
  const scrollPos = useRef(new Map<string, number>());
  const shownKey = useRef(scrollKey);
  // the bar is see-through at the top of a page and solid once content slides under it
  const [scrolled, setScrolled] = useState(false);
  useLayoutEffect(() => {
    const el = document.querySelector<HTMLElement>(".content");
    if (!el) return;
    const want = scrollPos.current.get(scrollKey) ?? 0;
    shownKey.current = scrollKey;
    setScrolled(want > 40);
    // The page may still be loading or re-rendering: keep the position for
    // ~1.5 s (until you scroll yourself), so it lands once the page is tall enough.
    let frames = 0;
    let raf = 0;
    const apply = () => {
      if (Math.abs(el.scrollTop - want) > 2) el.scrollTop = want;
      if (frames++ < 90) raf = requestAnimationFrame(apply);
    };
    apply();
    const onScroll = () => {
      if (shownKey.current === scrollKey) scrollPos.current.set(scrollKey, el.scrollTop);
      setScrolled(el.scrollTop > 40);
    };
    // stop fighting the user once they scroll themselves
    const stop = () => cancelAnimationFrame(raf);
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", stop, { passive: true });
    el.addEventListener("keydown", stop);
    el.addEventListener("mousedown", stop);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", stop);
      el.removeEventListener("keydown", stop);
      el.removeEventListener("mousedown", stop);
    };
  }, [scrollKey, booting, !!conn]);
  const detailPage = view === "home" && !!target && (target.kind === "query" || target.kind === "id" || target.kind === "tv");
  const [prefsOpen, setPrefsOpen] = useStored("prefsOpen", false);
  // The panel sits at the top of the page: opened from further down, scroll up to it.
  // Already open but scrolled out of sight, the button brings it back instead of closing it.
  const togglePrefs = () => {
    const page = document.querySelector<HTMLElement>(".content");
    const away = !!page && page.scrollTop > 80;
    if (away) page.scrollTo({ top: 0, behavior: "smooth" });
    setPrefsOpen(away || !prefsOpen);
  };
  const [highlight, setHighlight] = useState<string | null>(null);
  // Apply presses in the preferences panel (pages say what the change did)
  const [applied, setApplied] = useState(0);
  const downloads = useDownloads(!!conn, !!(settings?.osApiKey && settings?.osUsername));
  const watchlist = useWatchlist(!!conn, settings);
  const feedback = useFeedback();
  const blocklist = useBlocklist();
  const follows = useFollows(!!conn, settings, downloads.items);
  const rescue = useRescue(
    downloads.items,
    conn ? (settings?.rescueAfterMin ?? 0) : 0,
    settings?.prefs ?? null,
    blocklist,
    downloads.connection !== "disconnected" && !downloads.error,
  );
  usePhoneRequests({ connected: !!conn, settings, items: downloads.items, refresh: downloads.refresh, watchlist, feedback });
  // The list of famous titles for the search box: from disk now, brought up to
  // date a little later so it doesn't hold up Home.
  const tmdbKey = settings?.tmdbKey;
  const tmdbLanguage = settings?.tmdbLanguage;
  useEffect(() => {
    if (!conn || !tmdbKey) return;
    let id: number | undefined;
    const refresh = () => {
      loadKnown(true).catch(() => {}); // only fetches a missing or week-old list
      id = window.setTimeout(refresh, 3600_000);
    };
    let alive = true;
    loadKnown(false)
      .catch(() => {})
      .then(() => {
        if (alive) id = window.setTimeout(refresh, knownTitles().length ? 10_000 : 0);
      });
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [!!conn, tmdbKey, tmdbLanguage]);
  const [mini, setMini] = useState(false);
  const [previewLang, setPreviewLang] = useState<string | null>(null);
  // a language previewed in Settings and not saved ends when you leave Settings (any tab)
  const [previewTheme, setPreviewTheme] = useState<string | null>(null);
  useEffect(() => {
    if (view !== "settings") {
      setPreviewLang(null);
      setPreviewTheme(null);
    }
  }, [view]);
  // "auto" follows the date: re-check every hour (the app can run for days in the tray)
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    const id = window.setInterval(() => setDay(new Date().toDateString()), 3600_000);
    return () => window.clearInterval(id);
  }, []);
  const bgTheme = settings ? resolveTheme(previewTheme ?? settings.backgroundTheme, new Date(day)) : null;
  const [tvMode, setTvMode] = useState(() => localStorage.getItem("tvMode") === "1");
  const toggleTv = () =>
    setTvMode((v) => {
      localStorage.setItem("tvMode", v ? "0" : "1");
      return !v;
    });
  useTvMode(tvMode, () => {
    if (view !== "home") setView("home");
    else setStack((s) => s.slice(0, -1));
  });
  // Background events: cleanup deleted something; window closed to the tray.
  useEffect(() => {
    // Cleanup that ran before this window was listening (e.g. right at start) is waiting in the backend.
    const showDeleted = () =>
      api
        .takeAutoDeleted()
        .then((titles) => {
          if (titles.length) notify(tn(titles.length, "Deleted {n} watched download", "Deleted {n} watched downloads"), titles.join(", "));
        })
        .catch(() => {});
    showDeleted();
    const offs = [
      listen("auto-deleted", showDeleted),
      listen("mini-closed", () => setMini(false)),
      listen("closed-to-tray", () => {
        if (localStorage.getItem("trayHint") === "1") return;
        localStorage.setItem("trayHint", "1");
        notify(t("qBit Launcher is still running"), t("It keeps working in the tray. Right-click the tray icon → Quit to close it (or change this in Settings)."));
      }),
    ];
    return () => offs.forEach((p) => p.then((f) => f()));
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        toggleTv();
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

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
      } catch (e) {
        // the connect screen says why
        setConnectError(String(e));
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  async function disconnect() {
    await api.disconnect();
    setConnectError(null);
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
    setStack((s) => {
      const next = replace ? [t] : [...s, t].slice(-30);
      // a page you open starts at the top; one you go back to restores its spot
      scrollPos.current.delete(`home:${next.length}`);
      rowScroll.forgetPage(`home:${next.length}`);
      return next;
    });
    setView("home");
  }
  // pages left with Back, for the mouse's Forward button (a new page clears it)
  const [ahead, setAhead] = useState<Target[]>([]);
  const nav = {
    go: (t: Target) => {
      setAhead([]);
      openMovie(t);
    },
    back: () => {
      if (target) setAhead((a) => [...a, target]);
      setStack((s) => s.slice(0, -1));
    },
    canGoBack: stack.length > 0,
  };
  const navRef = useRef({ nav, view, ahead });
  navRef.current = { nav, view, ahead };
  // Mouse side buttons: Back (button 3) works like ← Back, Forward (4) undoes it.
  useEffect(() => {
    const isSide = (e: MouseEvent) => e.button === 3 || e.button === 4;
    // stop the WebView's own history navigation
    const block = (e: MouseEvent) => isSide(e) && e.preventDefault();
    const up = (e: MouseEvent) => {
      if (!isSide(e)) return;
      e.preventDefault();
      const { nav, view, ahead } = navRef.current;
      if (e.button === 3) {
        if (view !== "home") setView("home");
        else if (nav.canGoBack) nav.back();
      } else if (ahead.length) {
        const next = ahead[ahead.length - 1];
        setAhead(ahead.slice(0, -1));
        openMovie(next);
      }
    };
    window.addEventListener("mousedown", block);
    window.addEventListener("mouseup", up);
    window.addEventListener("auxclick", block);
    return () => {
      window.removeEventListener("mousedown", block);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("auxclick", block);
    };
  }, []);

  // UI language: module-level, set before children render.
  if (settings) setUiLang(previewLang ?? settings.uiLanguage ?? "");
  if (booting) return <div className="center muted">{t("Starting…")}</div>;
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
        reason={connectError}
        onConnected={async (c) => {
          setSettings(await api.loadSettings());
          setConn(c);
        }}
      />
    );

  const active = downloads.items.filter((d) => !d.complete).length;
  const readyCount = downloads.items.filter((d) => d.ready?.ready && !d.complete).length;
  const found = watchlist.items.filter((w) => w.found).length;
  const tab = (v: View, label: React.ReactNode, title?: string, cls = "") => (
    <button
      className={`tab ${cls} ${view === v ? "on" : ""}`}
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
    <BlocklistContext.Provider value={blocklist}>
    <FollowsContext.Provider value={follows}>
    <RescueContext.Provider value={rescue}>
    <FeedbackContext.Provider value={feedback}>
    <DownloadsContext.Provider value={downloads}>
      <WatchlistContext.Provider value={watchlist}>
      <LibCtx.Provider value={{ autoNext: settings.autoNextEpisode, prefs: settings.prefs }}>
      <ContextMenuProvider>
        <div className="app">
          <Backdrop theme={bgTheme} animate={settings.animateBackdrop !== false} />
          <TonightPrecheck />
          <header className={`topbar ${scrolled ? "solid" : ""}`}>
            <div className="brand" onClick={() => { setTarget(null); setView("home"); }}><span>qBit Launcher</span></div>
            <nav>
              {tab("home", t("Home"))}
              {tab(
                "library",
                <>
                  {t("Library")}
                  {active > 0 && <span className={`count ${readyCount ? "ready" : ""}`}>{active}</span>}
                </>,
                t("Library"),
              )}
              {tab(
                "watchlist",
                <>
                  {t("Watchlist")}
                  {found > 0 && <span className="count ready">{found}</span>}
                </>,
                t("Watchlist"),
              )}
              {tab("watched", t("Watched"))}
            </nav>
            <SearchBox
              hasTmdbKey={!!settings.tmdbKey}
              onOpen={(t) => {
                setAhead([]);
                openMovie(t, true);
              }}
            />
            {detailPage && <PrefsPill prefs={settings.prefs} open={prefsOpen} onToggle={togglePrefs} />}
            <div className="top-tools">
              <AlertsButton onOpenShow={() => setView("home")} />
              {tab("settings", <Icon name="settings" size={18} />, t("Settings"), "tab-ic")}
            </div>
          </header>
          <UpdateBanner />
          {downloads.connection === "disconnected" && (
            <div className="offline-banner">{t("qBittorrent has no internet connection: downloads wait until it's back.")}</div>
          )}
          {tvMode && <div className="tv-hint">{t("TV mode · arrows move · Enter selects · Esc goes back · F11 exits")}</div>}

          <main className="content">
            <div className={`home-pane ${target?.kind === "id" || target?.kind === "tv" ? "has-back-overlay" : ""}`} style={{ display: view === "home" ? "block" : "none" }}>
              {detailPage && prefsOpen && (
                <PrefsEditor
                  prefs={settings.prefs}
                  onApply={(p) => {
                    setApplied((n) => n + 1);
                    savePrefs(p);
                  }}
                />
              )}
              <PrefsAppliedContext.Provider value={applied}>
              <PageKeyContext.Provider value={`home:${stack.length}`}>
              <Fragment key={`${stack.length}:${JSON.stringify(target)}`}>
              {target && (
                <button className="ghost sm back" onClick={nav.back}><Icon name="back" size={16} /> {t("Back")}</button>
              )}
              {target?.kind === "tv" ? (
                <ShowView
                  id={target.id}
                  prefs={settings.prefs}
                  onPrefs={savePrefs}
                  onStarted={(hash) => {
                    setHighlight(hash);
                    downloads.refresh();
                  }}
                />
              ) : target?.kind === "person" ? (
                <PersonView id={target.id} />
              ) : target?.kind === "browse" ? (
                <BrowseView genre={target.genre} keyword={target.keyword} />
              ) : target?.kind === "category" ? (
                <CategoryView cat={target.cat} />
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
                  }}
                />
              ) : (
                <HomeView hasTmdbKey={!!settings.tmdbKey} onOpenSettings={() => setView("settings")} />
              )}
              </Fragment>
              </PageKeyContext.Provider>
              </PrefsAppliedContext.Provider>
            </div>
            <PageKeyContext.Provider value={view}>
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
                onBack={() => {
                  setPreviewLang(null);
                  setPreviewTheme(null);
                  setView("home");
                }}
                onChangeConnection={disconnect}
                onRunSetup={() => setWizard(true)}
                onPreviewLang={setPreviewLang}
                onPreviewTheme={setPreviewTheme}
                onHealth={() => setView("health")}
              />
            )}
            {view === "health" && <HealthView onBack={() => setView("settings")} />}
            </PageKeyContext.Provider>
          </main>
          <DownloadDock
            onOpenLibrary={() => setView("library")}
            showItems={view !== "library" && view !== "settings" && view !== "health"}
            mini={mini}
            onToggleMini={() => api.toggleMini().then(setMini).catch(() => {})}
            tvMode={tvMode}
            onToggleTv={toggleTv}
            settings={settings}
            onSaveSettings={async (s) => {
              setSettings(s);
              try {
                setSettings(await api.saveSettings(s));
              } catch {
                // keep the in-memory change
              }
            }}
          />
        </div>
      </ContextMenuProvider>
      </LibCtx.Provider>
      </WatchlistContext.Provider>
    </DownloadsContext.Provider>
    </FeedbackContext.Provider>
    </RescueContext.Provider>
    </FollowsContext.Provider>
    </BlocklistContext.Provider>
    </NavContext.Provider>
  );
}
