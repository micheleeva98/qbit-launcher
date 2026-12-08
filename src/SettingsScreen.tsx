import { useEffect, useState } from "react";
import { api, open, Player, Settings } from "./api";

const TMDB_LANGS = ["it-IT", "en-US", "en-GB", "fr-FR", "es-ES", "de-DE", "pt-BR", "ja-JP"];

export default function SettingsScreen({
  settings,
  connectedUrl,
  qbtVersion,
  onSaved,
  onBack,
  onChangeConnection,
}: {
  settings: Settings;
  connectedUrl: string;
  qbtVersion: string;
  onSaved: (s: Settings) => void;
  onBack: () => void;
  onChangeConnection: () => void;
}) {
  const [s, setS] = useState<Settings>(settings);
  const [tmdbStatus, setTmdbStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [player, setPlayer] = useState<Player | null | undefined>(undefined);
  useEffect(() => {
    api.detectPlayer().then(setPlayer).catch(() => setPlayer(null));
  }, []);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((x) => ({ ...x, [k]: v }));

  async function testTmdb() {
    setTmdbStatus("Testing…");
    try {
      await api.tmdbCheck(s.tmdbKey, s.tmdbLanguage);
      setTmdbStatus("✓ Key works");
    } catch (e) {
      setTmdbStatus(`✗ ${e}`);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      onSaved(await api.saveSettings(s));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }


  return (
    <div className="settings-wrap">
      <div className="settings">
        <div className="settings-top">
          <h1>Settings</h1>
          <button className="link" onClick={onBack}>← Back</button>
        </div>

        <section>
          <h2>qBittorrent</h2>
          <p className="small">
            Connected to qBittorrent {qbtVersion} at <b>{connectedUrl}</b> as <b>{s.username || "(no login)"}</b>.{" "}
            <button className="link" onClick={onChangeConnection}>Change connection…</button>
          </p>
        </section>

        <section>
          <h2>TMDB (posters, plot, trailers)</h2>
          <label>
            API key (v3 key or v4 read access token)
            <div className="inline">
              <input type="password" value={s.tmdbKey} onChange={(e) => set("tmdbKey", e.target.value)} />
              <button type="button" onClick={testTmdb} disabled={!s.tmdbKey}>Test</button>
            </div>
          </label>
          {tmdbStatus && <div className="small">{tmdbStatus}</div>}
          <p className="small muted">
            Free: create an account, then{" "}
            <button className="link" onClick={() => open("https://www.themoviedb.org/settings/api")}>themoviedb.org/settings/api</button>.
          </p>
          <label>
            Language for titles and plots
            <select value={s.tmdbLanguage} onChange={(e) => set("tmdbLanguage", e.target.value)}>
              {[...new Set([s.tmdbLanguage, ...TMDB_LANGS])].map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
            </select>
          </label>
        </section>

        <section>
          <h2>Player</h2>
          {player === undefined ? (
            <p className="small muted">Looking for VLC…</p>
          ) : player ? (
            <p className="small">
              Using <b>{player.kind === "vlc" ? "VLC" : "mpv"}</b> ({player.path}). Play starts it with your audio and subtitle language.
            </p>
          ) : (
            <p className="small">
              VLC not found. Play will use the Windows default player, which can't be told which audio language to use.{" "}
              <button className="link" onClick={() => open("https://www.videolan.org/vlc/")}>Get VLC</button>
            </p>
          )}
        </section>

        <section>
          <h2>Downloads</h2>
          <label>
            Save folder (empty = qBittorrent default)
            <input value={s.savePath} onChange={(e) => set("savePath", e.target.value)} placeholder="D:\Movies" />
          </label>
          <label>
            Category (empty = none; must exist or qBittorrent creates it)
            <input value={s.category} onChange={(e) => set("category", e.target.value)} />
          </label>
        </section>

        {error && <div className="error">{error}</div>}
        <div className="settings-actions">
          <button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
          <button className="secondary" onClick={onBack}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
