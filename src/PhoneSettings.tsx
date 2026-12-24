import { useEffect, useState } from "react";
import { api, PhoneStatus } from "./api";
import { t } from "./i18n";

/** Settings → Phone page. Applies at once (not with Save), so the QR code can be scanned right away. */
export default function PhoneSettings({ closeToTray }: { closeToTray: boolean }) {
  const [st, setSt] = useState<PhoneStatus | null>(null);
  const [which, setWhich] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.phoneStatus().then(setSt).catch((e) => setError(String(e)));
  }, []);
  async function change(enabled: boolean, resetKey = false) {
    setBusy(true);
    setError(null);
    try {
      setSt(await api.phoneSet(enabled, resetKey));
      setWhich(0);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const link = st?.links[Math.min(which, st.links.length - 1)];
  const host = (url: string) => new URL(url).hostname;
  return (
    <section>
      <h2>{t("Phone page")}</h2>
      <label className="check">
        <input type="checkbox" checked={!!st?.enabled} disabled={!st || busy} onChange={(e) => change(e.target.checked)} />
        {t("Search, download and control the player from a phone on your home network")}
      </label>
      {(error ?? st?.error) && <div className="error small">{error ?? st?.error}</div>}
      {st?.enabled && !st.error && !link && <p className="small error">{t("This PC isn't connected to a home network.")}</p>}
      {link && (
        <div className="phone-pair">
          <img src={`data:image/svg+xml;utf8,${encodeURIComponent(link.qr)}`} alt={t("QR code of the phone page")} />
          <div className="small">
            <p>{t("Scan it with the phone's camera, on the same Wi-Fi as this PC. Then add the page to the home screen to open it like an app.")}</p>
            <p className="muted">{t("If Windows asks, allow the launcher on private networks. If the page stops opening later, your router may have given this PC a new address: scan the code again.")}</p>
            <p className="muted">{t("Anyone with this code can use the page. Don't use it on Wi-Fi you share with strangers.")}</p>
            {!closeToTray && <p className="muted">{t("The phone page works only while the launcher runs. “Closing the window keeps the app running in the tray” helps.")}</p>}
            {st.links.length > 1 && (
              <label>
                {t("Doesn't open? Try another address of this PC")}
                <select value={which} onChange={(e) => setWhich(Number(e.target.value))}>
                  {st.links.map((l, i) => (
                    <option key={l.url} value={i}>{host(l.url)}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="inline">
              <button
                type="button"
                className="ghost sm"
                onClick={() =>
                  navigator.clipboard.writeText(link.url).then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 2000);
                  })
                }
              >
                {copied ? t("Copied") : t("Copy link")}
              </button>
              <button type="button" className="ghost sm" disabled={busy} title={t("Phones paired so far have to scan the new code")} onClick={() => change(true, true)}>
                {t("New code")}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
