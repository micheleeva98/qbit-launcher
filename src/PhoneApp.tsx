import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { setUiLang, t } from "./i18n";
import { NowPlaying, phoneApi, PhoneJob, PhoneState, Unreachable, WrongKey } from "./phoneApi";
import type { PhoneRequest } from "./usePhoneRequests";
import type { DownloadView } from "./useDownloads";
import { viewMaker } from "./views";
import { MiniPlayer, PhoneRemote } from "./PhoneRemote";
import PhoneLibrary from "./PhoneLibrary";
import PhoneSearch from "./PhoneSearch";
import PhoneTitle from "./PhoneTitle";
import { PIcon, PIconName } from "./PhoneIcons";

export interface TitleRef {
  id: number;
  tv: boolean;
}

interface PhoneCtx {
  items: DownloadView[];
  /** false while loading, or when qBittorrent isn't there (see the banner) */
  loaded: boolean;
  playing: NowPlaying | null;
  /** the remote's Advanced section */
  pc: Pick<PhoneState, "screens" | "playerScreen" | "sleepIn">;
  /** latest request per key */
  job: (key: string) => PhoneJob | undefined;
  request: (r: PhoneRequest) => void;
  /** run something, show its error, then refresh */
  run: (f: () => Promise<unknown>) => Promise<void>;
  /** start a file on the PC and show the remote */
  play: (hash: string, file?: number, fromStart?: boolean) => void;
  open: (x: TitleRef) => void;
  toast: (text: string, bad?: boolean) => void;
}

const Ctx = createContext<PhoneCtx>(null as unknown as PhoneCtx);
export const usePhone = () => useContext(Ctx);

type Tab = "remote" | "library" | "search";
type Problem = "unreachable" | "key" | null;

export default function PhoneApp() {
  const [tab, setTab] = useState<Tab | null>(null);
  const [title, setTitle] = useState<TitleRef | null>(null);
  const [items, setItems] = useState<DownloadView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [playing, setPlaying] = useState<NowPlaying | null>(null);
  const [pc, setPc] = useState<PhoneCtx["pc"]>({ screens: [], playerScreen: "", sleepIn: null });
  const [jobs, setJobs] = useState<PhoneJob[]>([]);
  const [problem, setProblem] = useState<Problem>(null);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToast] = useState<{ text: string; bad: boolean; n: number } | null>(null);
  const toViews = useRef(viewMaker());
  /** requests already announced; the first poll's are old news */
  const told = useRef<Set<number> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const polling = useRef(false);

  const toast = useCallback((text: string, bad = false) => setToast((x) => ({ text, bad, n: (x?.n ?? 0) + 1 })), []);
  useEffect(() => {
    if (!toastMsg) return;
    const id = window.setTimeout(() => setToast(null), toastMsg.bad ? 7000 : 4000);
    return () => window.clearTimeout(id);
  }, [toastMsg]);

  const poll = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    try {
      const s = await phoneApi.state();
      setUiLang(s.language);
      setProblem(null);
      setError(s.error);
      if (s.downloads) {
        setItems(toViews.current(s.downloads.items));
        setLoaded(true);
      }
      setPlaying(s.playing);
      setPc({ screens: s.screens, playerScreen: s.playerScreen, sleepIn: s.sleepIn });
      setJobs(s.jobs);
      setTab((cur) => cur ?? (s.playing ? "remote" : "library"));
      const ended = s.jobs.filter((j) => j.state === "done" || j.state === "failed");
      const news = told.current ? ended.filter((j) => !told.current!.has(j.id)) : [];
      told.current = new Set(ended.map((j) => j.id));
      const last = news[news.length - 1];
      if (last) toast(last.text, last.state === "failed");
    } catch (e) {
      if (e instanceof WrongKey) setProblem("key");
      else if (e instanceof Unreachable) setProblem("unreachable");
      else setError(String(e));
    } finally {
      polling.current = false;
    }
  }, [toast]);

  // poll while the page is on screen; at once when it comes back
  useEffect(() => {
    let on = true;
    const loop = async () => {
      window.clearTimeout(timer.current);
      if (document.hidden) return;
      await poll();
      if (on) timer.current = window.setTimeout(loop, 1500);
    };
    loop();
    document.addEventListener("visibilitychange", loop);
    window.addEventListener("hashchange", loop);
    return () => {
      on = false;
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", loop);
      window.removeEventListener("hashchange", loop);
    };
  }, [poll]);

  // the phone's Back button closes a title page
  useEffect(() => {
    const back = () => setTitle((window.history.state as { title?: TitleRef } | null)?.title ?? null);
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const open = (x: TitleRef) => {
    window.history.pushState({ title: x }, "");
    setTitle(x);
    window.scrollTo(0, 0);
  };

  async function run(f: () => Promise<unknown>) {
    try {
      await f();
    } catch (e) {
      toast(e instanceof Unreachable ? t("Can't reach the launcher.") : e instanceof WrongKey ? t("This link no longer works.") : String(e), true);
    }
    await poll();
  }

  const ctx: PhoneCtx = {
    items,
    loaded,
    playing,
    pc,
    job: (key) => jobs.filter((j) => j.key === key).pop(),
    request: (r) => run(() => phoneApi.request(r)),
    run,
    play: (hash, file, fromStart = false) =>
      run(async () => {
        const r = await api.playDownload(hash, file, fromStart);
        if (r.player === "default") return toast(t("Opened on the PC in its default player. The remote needs VLC or mpv."));
        go("remote");
      }),
    open,
    toast,
  };

  function go(next: Tab) {
    if (title) {
      window.history.replaceState(null, "");
      setTitle(null);
    }
    setTab(next);
    window.scrollTo(0, 0);
  }

  if (problem === "key")
    return (
      <Notice icon="phone" title={t("This link no longer works.")}>
        {t("On the PC, open Settings → Phone page and scan the QR code.")}
      </Notice>
    );
  if (problem === "unreachable" && !loaded)
    return (
      <Notice icon="phone" title={t("Can't reach the launcher.")}>
        {t("Check that the PC is on, the launcher is running, and this phone is on the same Wi-Fi.")}
      </Notice>
    );

  const TABS: [Tab, PIconName, string][] = [
    ["remote", "remote", t("Remote")],
    ["library", "library", t("Library")],
    ["search", "search", t("Search")],
  ];
  return (
    <Ctx.Provider value={ctx}>
      {problem === "unreachable" && <div className="p-banner">{t("Can't reach the launcher.")} {t("Trying again…")}</div>}
      {!problem && error && <div className="p-banner">{error}</div>}
      <main className={playing && (tab !== "remote" || title) ? "with-mini" : ""}>
        {title ? (
          <PhoneTitle key={`${title.tv}:${title.id}`} x={title} />
        ) : tab === "remote" ? (
          <PhoneRemote />
        ) : tab === "library" ? (
          <PhoneLibrary />
        ) : null}
        {/* stays mounted: Back from a title returns to the same results */}
        <div hidden={!!title || tab !== "search"}>
          <PhoneSearch active={tab === "search" && !title} />
        </div>
      </main>
      <div className="p-bottom">
        {toastMsg && (
          <button key={toastMsg.n} className={`p-toast ${toastMsg.bad ? "bad" : ""}`} role="status" onClick={() => setToast(null)}>
            {toastMsg.text}
          </button>
        )}
        {(tab !== "remote" || title) && <MiniPlayer onOpen={() => go("remote")} />}
        <nav>
          {TABS.map(([k, icon, label]) => (
            <button key={k} className={tab === k && !title ? "on" : ""} aria-current={tab === k && !title} onClick={() => go(k)}>
              <PIcon name={icon} size={22} />
              {label}
            </button>
          ))}
        </nav>
      </div>
    </Ctx.Provider>
  );
}

function Notice({ icon, title, children }: { icon: PIconName; title: string; children: ReactNode }) {
  return (
    <div className="p-notice">
      <PIcon name={icon} size={40} />
      <h1>{title}</h1>
      <p>{children}</p>
    </div>
  );
}
