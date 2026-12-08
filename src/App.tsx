import { useEffect, useState } from "react";
import { api, Connected, Settings } from "./api";
import ConnectScreen from "./ConnectScreen";
import SearchScreen from "./SearchScreen";
import SettingsScreen from "./SettingsScreen";
import "./App.css";

export default function App() {
  const [conn, setConn] = useState<Connected | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<"search" | "settings">("search");
  const [booting, setBooting] = useState(true);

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

  return (
    <>
      {/* Search stays mounted under Settings so results survive a visit. */}
      <div style={{ display: view === "search" ? "contents" : "none" }}>
        <SearchScreen
          conn={conn}
          settings={settings}
          onDisconnect={disconnect}
          onOpenSettings={() => setView("settings")}
        />
      </div>
      {view === "settings" && (
        <SettingsScreen
          settings={settings}
          connectedUrl={conn.url}
          onSaved={(s) => {
            setSettings(s);
            setView("search");
          }}
          onBack={() => setView("search")}
          onChangeConnection={disconnect}
        />
      )}
    </>
  );
}
