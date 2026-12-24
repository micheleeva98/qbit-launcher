import { Icon } from "./Icon";
import { useEffect, useRef, useState } from "react";
import { day, locale, t } from "./i18n";
import { useNav } from "./nav";
import { useFollowsCtx } from "./useFollows";

/** 🔔 in the top bar: new episodes of shows you follow. */
export default function AlertsButton({ onOpenShow }: { onOpenShow: () => void }) {
  const f = useFollowsCtx();
  const nav = useNav();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const toggle = () => {
    if (open && f.unread) f.markAllRead();
    setOpen(!open);
  };
  const go = (id: number) => {
    f.markAllRead();
    setOpen(false);
    onOpenShow();
    nav.go({ kind: "tv", id });
  };
  return (
    <div className="alerts" ref={ref}>
      <button className={`tab tab-ic ${open ? "on" : ""}`} title={t("New episodes of shows you follow")} onClick={toggle}>
        <Icon name="bell" size={18} />{f.unread > 0 && <span className="count ready">{f.unread}</span>}
      </button>
      {open && (
        <div className="alerts-panel">
          <div className="alerts-head">
            <b>{t("New episodes")}</b>
            <button className="ghost xs" disabled={f.checking} onClick={f.checkNow}>{f.checking ? t("Checking…") : t("Check now")}</button>
          </div>
          {f.alerts.length === 0 ? (
            <div className="muted small">
              {f.shows.length ? t("Nothing new yet. Shows are checked every 6 hours while the app is open.") : t("Follow a TV show (Follow on its page) to get alerts here when new episodes air.")}
            </div>
          ) : (
            f.alerts.map((a) => (
              <div key={a.id} className={`alert-row ${a.read ? "" : "unread"}`}>
                {a.posterUrl ? <img src={a.posterUrl} alt="" /> : <div className="noposter"><Icon name="tv" size={22} /></div>}
                <button className="link alert-main" onClick={() => go(a.showId)}>
                  <b>{a.title}</b> · {a.episode}
                  {a.name ? ` “${a.name}”` : ""}
                  <div className="muted small">
                    {a.airDate ? t("aired {d}", { d: day(a.airDate) }) : new Date(a.at).toLocaleDateString(locale())}
                    {a.note ? ` · ${a.note}` : ""}
                  </div>
                </button>
                <button className="ghost xs" title={t("Dismiss")} onClick={() => f.dismiss(a.id)}>✕</button>
              </div>
            ))
          )}
          {f.shows.length > 0 && (
            <>
              <div className="alerts-head"><b>{t("Shows you follow")}</b></div>
              {f.shows.map((s) => (
                <div key={s.id} className="alert-row">
                  <button className="link alert-main" onClick={() => go(s.id)}>
                    {s.title}
                    <div className="muted small">
                      {s.nextAir ? t("Next: {e}", { e: s.nextAir.key }) + (s.nextAir.airDate ? ` · ${day(s.nextAir.airDate)}` : "") : t("No date for the next episode")}
                    </div>
                  </button>
                  <label className="check small" title={t("Download new episodes automatically")}>
                    <input type="checkbox" checked={s.autoDownload} onChange={(e) => f.setAuto(s.id, e.target.checked)} />⬇
                  </label>
                  <button className="ghost xs" onClick={() => f.unfollow(s.id)}>{t("Unfollow")}</button>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
