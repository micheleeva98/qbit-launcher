import { useEffect, useState } from "react";
import { api, Connected } from "./api";
import ConnectScreen from "./ConnectScreen";
import SearchScreen from "./SearchScreen";
import "./App.css";

export default function App() {
  const [conn, setConn] = useState<Connected | null>(null);
  const [booting, setBooting] = useState(true);

  // Auto-connect when a saved password exists (or auth is bypassed).
  useEffect(() => {
    (async () => {
      try {
        const s = await api.loadSettings();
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

  if (booting) return <div className="center muted">Connecting…</div>;
  if (!conn) return <ConnectScreen onConnected={setConn} />;
  return (
    <SearchScreen
      conn={conn}
      onDisconnect={async () => {
        await api.disconnect();
        setConn(null);
      }}
    />
  );
}
