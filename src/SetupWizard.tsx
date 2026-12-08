import { FormEvent, useEffect, useState } from "react";
import { api, Connected, open, SetupStatus, Settings } from "./api";
import PrefsBar from "./PrefsBar";
import { setUiLang, systemLang, t, tn } from "./i18n";

type Check = "ok" | "bad" | "optional" | "pending";
const icon = (c: Check) => ({ ok: "✓", bad: "✗", optional: "–", pending: "…" })[c];

export default function SetupWizard({
  initial,
  onDone,
}: {
  initial: Settings;
  onDone: (s: Settings, c: Connected) => void;
}) {
  const [s, setS] = useState<Settings>(initial);
  const [sys, setSys] = useState<SetupStatus | null>(null);
  const [conn, setConn] = useState<Connected | null>(null);
  const [password, setPassword] = useState("");
  const [connErr, setConnErr] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [plugins, setPlugins] = useState<number | null>(null);
  const [tmdb, setTmdb] = useState<Check>(initial.tmdbKey ? "pending" : "bad");
  const [tmdbErr, setTmdbErr] = useState<string | null>(null);
  const [osPw, setOsPw] = useState("");
  const [os, setOs] = useState<Check>("optional");
  const [osErr, setOsErr] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((x) => ({ ...x, [k]: v }));

  const recheck = () => api.setupStatus().then(setSys);
  useEffect(() => {
    recheck();
    if (initial.tmdbKey) testTmdb();
  }, []);
  useEffect(() => {
    if (conn) api.listPlugins().then((p) => setPlugins(p.filter((x) => x.enabled).length)).catch(() => setPlugins(0));
  }, [conn]);

  async function connect(e: FormEvent) {
    e.preventDefault();
    setConnecting(true);
    setConnErr(null);
    try {
      setConn(await api.connect(s.url, s.username, password || null, true));
    } catch (err) {
      setConnErr(String(err));
    } finally {
      setConnecting(false);
    }
  }

  async function testTmdb() {
    setTmdb("pending");
    setTmdbErr(null);
    try {
      await api.tmdbCheck(s.tmdbKey, s.tmdbLanguage);
      setTmdb("ok");
    } catch (e) {
      setTmdb("bad");
      setTmdbErr(String(e));
    }
  }

  async function testOs() {
    setOs("pending");
    setOsErr(null);
    try {
      await api.opensubsCheck(s.osApiKey, s.osUsername, osPw);
      setOs("ok");
    } catch (e) {
      setOs("bad");
      setOsErr(String(e));
    }
  }

  async function finish() {
    if (!conn) return;
    setFinishing(true);
    try {
      const saved = await api.saveSettings({ ...s, setupDone: true });
      onDone(saved, conn);
    } finally {
      setFinishing(false);
    }
  }

  const qbt: Check = sys?.qbittorrentPath || conn ? "ok" : sys ? "bad" : "pending";
  const plug: Check = plugins === null ? "pending" : plugins > 0 ? "ok" : "bad";
  const vlc: Check = sys ? (sys.player ? "ok" : "bad") : "pending";

  return (
    <div className="settings-wrap" style={{ height: "100vh" }}>
      <div className="settings wizard">
        <div className="wizard-top">
          <h1>{t("Set up qBit Launcher")}</h1>
          <select
            value={s.uiLanguage}
            onChange={(e) => {
              set("uiLanguage", e.target.value);
              setUiLang(e.target.value);
            }}
          >
            <option value="">{systemLang() === "it" ? "Italiano (Windows)" : "English (Windows)"}</option>
            <option value="en">English</option>
            <option value="it">Italiano</option>
          </select>
        </div>
        <p className="muted">{t("A few checks so everything works on this PC. Each step tells you what to do if it fails.")}</p>

        <Step n={1} title={t("qBittorrent installed")} check={qbt}>
          {sys?.qbittorrentPath ? (
            <p className="small">{t("Found:")} {sys.qbittorrentPath}</p>
          ) : conn ? (
            <p className="small">{t("Running (found through the Web UI).")}</p>
          ) : (
            <p className="small">
              {t("Not found in the usual folders. Install it from")}{" "}
              <button className="link" onClick={() => open("https://www.qbittorrent.org/download")}>qbittorrent.org</button>, {t("then")}{" "}
              <button className="ghost xs" onClick={recheck}>{t("check again")}</button>. {t("(If it's installed elsewhere, step 2 is enough.)")}
            </p>
          )}
          {sys?.qbittorrentPath && !conn && (
            <button className="secondary" onClick={() => api.startQbittorrent().catch(() => {})}>{t("Start qBittorrent")}</button>
          )}
        </Step>

        <Step n={2} title={t("qBittorrent Web UI")} check={conn ? "ok" : connErr ? "bad" : "pending"}>
          <p className="small muted">
            {t("In qBittorrent: Tools → Options → Web UI → tick “Web User Interface”, set a username and password, OK.")}
          </p>
          {conn ? (
            <p className="small ok">{t("Connected to qBittorrent {v}.", { v: conn.version })}</p>
          ) : (
            <form className="inline-form" onSubmit={connect}>
              <input value={s.url} onChange={(e) => set("url", e.target.value)} placeholder="http://localhost:8080" />
              <input value={s.username} onChange={(e) => set("username", e.target.value)} placeholder={t("username")} />
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("password")} />
              <button type="submit" disabled={connecting}>{connecting ? t("Connecting…") : t("Connect")}</button>
            </form>
          )}
          {connErr && <p className="small error">{connErr}</p>}
        </Step>

        <Step n={3} title={t("Search plugins (need Python)")} check={conn ? plug : "pending"}>
          {!conn ? (
            <p className="small muted">{t("Connect in step 2 first.")}</p>
          ) : plugins ? (
            <p className="small">{tn(plugins, "{n} search plugin enabled.", "{n} search plugins enabled.")}</p>
          ) : (
            <p className="small">
              {t("No enabled search plugins. In qBittorrent: View → Search Engine, open the Search tab (it offers to install Python if missing), then Search plugins… → Install.")}{" "}
              {sys?.pythonPath ? t("Python found: {p}.", { p: sys.pythonPath }) : t("Python not found.")}{" "}
              <button className="ghost xs" onClick={() => api.listPlugins().then((p) => setPlugins(p.filter((x) => x.enabled).length))}>
                {t("Check again")}
              </button>
            </p>
          )}
        </Step>

        <Step n={4} title={t("VLC (plays in your language)")} check={vlc}>
          {sys?.player ? (
            <p className="small">{t("Found:")} {sys.player.path}</p>
          ) : (
            <p className="small">
              {t("Not found. Install from")}{" "}
              <button className="link" onClick={() => open("https://www.videolan.org/vlc/")}>videolan.org</button>, {t("then")}{" "}
              <button className="ghost xs" onClick={recheck}>{t("check again")}</button>.{" "}
              {t("Without it, movies open in the default player and may start in the wrong language.")}
            </p>
          )}
        </Step>

        <Step n={5} title={t("TMDB key (movie info)")} check={tmdb}>
          <p className="small muted">
            {t("Free: account at themoviedb.org →")}{" "}
            <button className="link" onClick={() => open("https://www.themoviedb.org/settings/api")}>{t("Settings → API")}</button>{" "}
            {t("→ Developer. Name “qBit Launcher”, any URL, Desktop Application.")}
          </p>
          <div className="inline">
            <input type="password" value={s.tmdbKey} onChange={(e) => set("tmdbKey", e.target.value)} placeholder={t("API key")} />
            <button type="button" className="secondary" disabled={!s.tmdbKey} onClick={testTmdb}>{t("Test")}</button>
          </div>
          {tmdbErr && <p className="small error">{tmdbErr}</p>}
        </Step>

        <Step n={6} title={t("OpenSubtitles (optional, for subtitles)")} check={os}>
          <p className="small muted">
            {t("Free account at")}{" "}
            <button className="link" onClick={() => open("https://www.opensubtitles.com/en/users/sign_up")}>opensubtitles.com</button>,{" "}
            {t("then in your profile →")}{" "}
            <button className="link" onClick={() => open("https://www.opensubtitles.com/en/consumers")}>API consumers</button>{" "}
            {t("→ create one to get an API key. Free accounts have a small daily download limit.")}
          </p>
          <div className="inline">
            <input type="password" value={s.osApiKey} onChange={(e) => set("osApiKey", e.target.value)} placeholder={t("API key")} />
            <input value={s.osUsername} onChange={(e) => set("osUsername", e.target.value)} placeholder={t("username")} />
            <input type="password" value={osPw} onChange={(e) => setOsPw(e.target.value)} placeholder={t("password")} />
            <button type="button" className="secondary" disabled={!s.osApiKey || !s.osUsername} onClick={testOs}>{t("Test")}</button>
          </div>
          {osErr && <p className="small error">{osErr}</p>}
        </Step>

        <Step n={7} title={t("Your preferences")} check="ok">
          <PrefsBar prefs={s.prefs} onChange={(p) => set("prefs", p)} />
        </Step>

        <div className="settings-actions">
          <button className="big" disabled={!conn || tmdb !== "ok" || finishing} onClick={finish}>
            {finishing ? t("Saving…") : t("Finish")}
          </button>
          {(!conn || tmdb !== "ok") && <span className="muted small">{t("Steps 2 and 5 are required.")}</span>}
        </div>
      </div>
    </div>
  );
}

function Step({ n, title, check, children }: { n: number; title: string; check: Check; children: React.ReactNode }) {
  return (
    <section className={`step step-${check}`}>
      <h2>
        <span className="step-icon">{icon(check)}</span> {n}. {title}
      </h2>
      {children}
    </section>
  );
}
