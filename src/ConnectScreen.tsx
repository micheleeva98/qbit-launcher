import { FormEvent, useEffect, useState } from "react";
import { api, Connected } from "./api";
import { t } from "./i18n";

export default function ConnectScreen({ onConnected, reason = null }: { onConnected: (c: Connected) => void; /** why connecting by itself failed */ reason?: string | null }) {
  const [url, setUrl] = useState("http://localhost:8080");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [hasSaved, setHasSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(reason);

  useEffect(() => {
    api.loadSettings().then((s) => {
      setUrl(s.url);
      setUsername(s.username);
      setRemember(s.rememberPassword);
      setHasSaved(s.hasSavedPassword);
    });
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const pw = password === "" && hasSaved ? null : password;
      onConnected(await api.connect(url, username, pw, remember));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center">
      <form className="card connect" onSubmit={submit}>
        <h1>qBittorrent</h1>
        <label>
          {t("Web UI address")}
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:8080" />
        </label>
        <label>
          {t("Username")}
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder={t("empty if auth is bypassed")} />
        </label>
        <label>
          {t("Password")}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={hasSaved ? t("saved") : ""}
          />
        </label>
        <label className="row">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          {t("Remember password (Windows Credential Manager)")}
        </label>
        {error && <div className="error">{error}</div>}
        <button type="submit" disabled={busy}>
          {busy ? t("Connecting…") : t("Connect")}
        </button>
        <p className="muted small">
          {t("Enable it in qBittorrent: Tools → Options → Web UI. Searches use the plugins installed in qBittorrent.")}
        </p>
      </form>
    </div>
  );
}
