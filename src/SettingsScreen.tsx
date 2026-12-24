import { useEffect, useState } from "react";
import { api, open, Player, Settings } from "./api";
import { systemLang, t } from "./i18n";
import { useBlocklistCtx } from "./useBlocklist";
import PhoneSettings from "./PhoneSettings";
import LetterboxdImport from "./LetterboxdImport";
import { THEMES, themeForDate } from "./seasons";

const BLOCK_REASON: Record<string, string> = {
  fake: "Fake or wrong movie",
  quality: "Bad video or audio quality",
  sync: "Audio out of sync",
  stalled: "No seeds",
  other: "Other problem",
};

const TMDB_LANGS = ["it-IT", "en-US", "en-GB", "fr-FR", "es-ES", "de-DE", "pt-BR", "ja-JP"];

export default function SettingsScreen({
  settings,
  connectedUrl,
  qbtVersion,
  onSaved,
  onBack,
  onChangeConnection,
  onRunSetup,
  onPreviewLang,
  onPreviewTheme,
  onHealth,
}: {
  settings: Settings;
  connectedUrl: string;
  qbtVersion: string;
  onSaved: (s: Settings) => void;
  onBack: () => void;
  onChangeConnection: () => void;
  onRunSetup: () => void;
  /** show the UI in this language until saved/cancelled (null = stop previewing) */
  onPreviewLang: (l: string | null) => void;
  /** show this background theme until saved/cancelled (null = stop previewing) */
  onPreviewTheme: (theme: string | null) => void;
  onHealth: () => void;
}) {
  const blocklist = useBlocklistCtx();
  const [s, setS] = useState<Settings>(settings);
  const [tmdbStatus, setTmdbStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [player, setPlayer] = useState<Player | null | undefined>(undefined);
  const [portable, setPortable] = useState(false);
  useEffect(() => {
    api.detectPlayer().then(setPlayer).catch(() => setPlayer(null));
    api.isPortable().then(setPortable).catch(() => {});
  }, []);
  const [osPw, setOsPw] = useState("");
  const [osStatus, setOsStatus] = useState<string | null>(null);
  useEffect(() => {
    if (settings.osUsername)
      api.opensubsHasPassword(settings.osUsername).then((has) => has && setOsStatus(t("Password saved in Windows Credential Manager.")));
  }, []);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((x) => ({ ...x, [k]: v }));

  async function testTmdb() {
    setTmdbStatus(t("Testing…"));
    try {
      await api.tmdbCheck(s.tmdbKey, s.tmdbLanguage);
      setTmdbStatus(`✓ ${t("Key works")}`);
    } catch (e) {
      setTmdbStatus(`✗ ${e}`);
    }
  }

  async function testOs() {
    setOsStatus(t("Testing…"));
    try {
      await api.opensubsCheck(s.osApiKey, s.osUsername, osPw);
      setOsStatus(`✓ ${t("Logged in, password saved")}`);
    } catch (e) {
      setOsStatus(`✗ ${e}`);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveSettings({
        ...s,
        // changed elsewhere (footer, movie pages) while this screen was open
        prefs: settings.prefs,
        maxDownloadKbs: settings.maxDownloadKbs,
        maxUploadKbs: settings.maxUploadKbs,
      });
      onPreviewLang(null);
      onPreviewTheme(null);
      onSaved(saved);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  function setTheme(v: string) {
    set("backgroundTheme", v);
    onPreviewTheme(v); // preview right away
  }
  const bgMode = s.backgroundTheme === "off" ? "off" : s.backgroundTheme === "auto" || !s.backgroundTheme ? "auto" : "pick";
  const autoTheme = THEMES.find((x) => x.key === themeForDate())!;

  function setLanguage(l: string) {
    set("uiLanguage", l);
    onPreviewLang(l); // preview right away
  }

  return (
    <div className="settings-wrap">
      <div className="settings">
        <div className="settings-top">
          <h1>{t("Settings")}</h1>
          <button className="ghost sm" onClick={onHealth}>🩺 {t("Health check")}</button>
          <button className="ghost sm" onClick={onBack}>← {t("Back")}</button>
        </div>

        <section>
          <h2>{t("Language")}</h2>
          <label>
            {t("App language")}
            <select value={s.uiLanguage} onChange={(e) => setLanguage(e.target.value)}>
              <option value="">{t("Same as Windows ({l})", { l: systemLang() === "it" ? "Italiano" : "English" })}</option>
              <option value="en">English</option>
              <option value="it">Italiano</option>
            </select>
          </label>
          <label>
            {t("Language for movie titles and plots (TMDB)")}
            <select value={s.tmdbLanguage} onChange={(e) => set("tmdbLanguage", e.target.value)}>
              {[...new Set([s.tmdbLanguage, ...TMDB_LANGS])].map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
            </select>
          </label>
        </section>

        <section>
          <h2>{t("Appearance")}</h2>
          <label>
            {t("Seasonal background (subtle, behind the app)")}
            <select
              value={bgMode}
              onChange={(e) => setTheme(e.target.value === "pick" ? (THEMES.some((x) => x.key === s.backgroundTheme) ? s.backgroundTheme : autoTheme.key) : e.target.value)}
            >
              <option value="auto">{t("Automatic (changes with the date: now {theme})", { theme: t(autoTheme.label) })}</option>
              <option value="pick">{t("Always the same theme")}</option>
              <option value="off">{t("Off")}</option>
            </select>
          </label>
          {bgMode === "pick" && (
            <label>
              {t("Theme")}
              <select value={s.backgroundTheme} onChange={(e) => setTheme(e.target.value)}>
                {THEMES.map((x) => (
                  <option key={x.key} value={x.key}>{t(x.label)}</option>
                ))}
              </select>
            </label>
          )}
          {bgMode !== "off" && (
            <label className="check">
              <input type="checkbox" checked={s.animateBackdrop !== false} onChange={(e) => set("animateBackdrop", e.target.checked)} />
              {t("Animate the background (even when Windows animations are off)")}
            </label>
          )}
        </section>

        <section>
          <h2>qBittorrent</h2>
          <p className="small">
            {t("Connected to qBittorrent {v} at {url} as {user}.", { v: qbtVersion, url: connectedUrl, user: s.username || t("(no login)") })}{" "}
            <button className="ghost sm" onClick={onChangeConnection}>{t("Change connection…")}</button>
          </p>
        </section>

        <section>
          <h2>{t("TMDB (posters, plot, trailers)")}</h2>
          <label>
            {t("API key (v3 key or v4 read access token)")}
            <div className="inline">
              <input type="password" value={s.tmdbKey} onChange={(e) => set("tmdbKey", e.target.value)} />
              <button type="button" onClick={testTmdb} disabled={!s.tmdbKey}>{t("Test")}</button>
            </div>
          </label>
          {tmdbStatus && <div className="small">{tmdbStatus}</div>}
          <p className="small muted">
            {t("Free: create an account, then")}{" "}
            <button className="link" onClick={() => open("https://www.themoviedb.org/settings/api")}>themoviedb.org/settings/api</button>.
          </p>
        </section>

        <section>
          <h2>{t("Player")}</h2>
          {player === undefined ? (
            <p className="small muted">{t("Looking for VLC…")}</p>
          ) : player ? (
            <p className="small">
              {t("Using {p} ({path}). Play starts it with your audio and subtitle language.", {
                p: player.kind === "vlc" ? "VLC" : "mpv",
                path: player.path,
              })}
            </p>
          ) : (
            <p className="small">
              {t("VLC not found. Play will use the Windows default player, which can't be told which audio language to use.")}{" "}
              <button className="ghost sm" onClick={() => open("https://www.videolan.org/vlc/")}>{t("Get VLC")}</button>
            </p>
          )}
        </section>

        <section>
          <h2>{t("OpenSubtitles (optional, automatic subtitles)")}</h2>
          <p className="small muted">
            {t("Needs a free account at")}{" "}
            <button className="link" onClick={() => open("https://www.opensubtitles.com/en/users/sign_up")}>opensubtitles.com</button>{" "}
            {t("and an API key from")}{" "}
            <button className="link" onClick={() => open("https://www.opensubtitles.com/en/consumers")}>API consumers</button>.{" "}
            {t("Free accounts have a small daily download limit; one movie uses one download.")}
          </p>
          <label>
            {t("API key")}
            <input type="password" value={s.osApiKey} onChange={(e) => set("osApiKey", e.target.value)} />
          </label>
          <div className="inline">
            <input value={s.osUsername} onChange={(e) => set("osUsername", e.target.value)} placeholder={t("username")} />
            <input type="password" value={osPw} onChange={(e) => setOsPw(e.target.value)} placeholder={t("password (leave empty to keep)")} />
            <button type="button" onClick={testOs} disabled={!s.osApiKey || !s.osUsername}>{t("Test")}</button>
          </div>
          {osStatus && <div className="small">{osStatus}</div>}
        </section>

        <section>
          <h2>{t("Housekeeping")}</h2>
          <label className="check">
            <input type="checkbox" checked={s.stopSeeding} onChange={(e) => set("stopSeeding", e.target.checked)} />
            {t("Stop seeding when a movie finishes downloading")}
          </label>
          <label>
            {t("Delete movies and shows this many days after you last watch them, once fully watched (0 = never; “Keep” overrides)")}
            <input
              type="number"
              min={0}
              value={s.deleteAfterDays}
              onChange={(e) => set("deleteAfterDays", Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <label>
            {t("When less than this many GB are free, delete watched downloads early, oldest first (0 = off; “Keep” overrides)")}
            <input
              type="number"
              min={0}
              value={s.cleanupMinFreeGb}
              onChange={(e) => set("cleanupMinFreeGb", Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <label>
            {t("Replace a download stuck with no seeds for this many minutes with the next-best release (0 = off)")}
            <input
              type="number"
              min={0}
              value={s.rescueAfterMin}
              onChange={(e) => set("rescueAfterMin", Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={s.autoNextEpisode} onChange={(e) => set("autoNextEpisode", e.target.checked)} />
            {t("TV: when you play an episode, download the next one (after the current one finishes)")}
          </label>
          <label className="check">
            <input type="checkbox" checked={s.autoStartQbt} onChange={(e) => set("autoStartQbt", e.target.checked)} />
            {t("Start qBittorrent automatically if it isn't running")}
          </label>
          <label className="check">
            <input type="checkbox" checked={s.closeToTray} onChange={(e) => set("closeToTray", e.target.checked)} />
            {t("Closing the window keeps the app running in the tray (cleanup, new episodes and the episode queue keep working)")}
          </label>
          <label className="check">
            <input type="checkbox" checked={s.startWithWindows} onChange={(e) => set("startWithWindows", e.target.checked)} />
            {t("Start with Windows (in the tray)")}
          </label>
          <p className="small">
            <button className="ghost sm" onClick={onRunSetup}>{t("Run setup again…")}</button>
          </p>
          {portable && <p className="small muted">{t("Portable mode: settings and data are kept in the “data” folder next to the app.")}</p>}
        </section>

        <PhoneSettings closeToTray={s.closeToTray} />

        <LetterboxdImport />

        <section>
          <h2>{t("Blocked releases")}</h2>
          {blocklist.items.length === 0 ? (
            <p className="small muted">{t("None. Use ⋮ → “Bad release” on a download to block a fake or broken release.")}</p>
          ) : (
            [...blocklist.items].sort((a, b) => b.at - a.at).map((b) => (
              <div key={b.name} className="rating-row small">
                <span className="release-name" title={b.name}>{b.name}</span>
                <span className="muted">{b.title} · {t(BLOCK_REASON[b.reason] ?? b.reason)}</span>
                <button type="button" className="ghost xs" onClick={() => blocklist.unblock(b.name)}>{t("Unblock")}</button>
              </div>
            ))
          )}
        </section>

        <section>
          <h2>{t("Downloads")}</h2>
          <label>
            {t("Save folder (empty = qBittorrent default)")}
            <input value={s.savePath} onChange={(e) => set("savePath", e.target.value)} placeholder="D:\Movies" />
          </label>
          <label>
            {t("Category (empty = none; must exist or qBittorrent creates it)")}
            <input value={s.category} onChange={(e) => set("category", e.target.value)} />
          </label>
        </section>

        <div className="settings-actions sticky">
          {error && <div className="error small">{error}</div>}
          <button onClick={save} disabled={saving}>{saving ? t("Saving…") : t("Save")}</button>
          <button
            className="secondary"
            onClick={() => {
              onPreviewLang(null);
              onPreviewTheme(null);
              onBack();
            }}
          >
            {t("Cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
